'use strict';

// 金额只存整数分。服务端按北京时间决定日期，浏览器不可回填交易时间。
const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const channelNames = { wechat: '微信', sms: '短信' };
const MESSAGE = '陶仙居到店提醒：想吃面时，欢迎来店。可在会员卡随时退订。';
const rule = Object.freeze({ threshold: 2500, discount: 500, unit: 100 });
const pad = n => String(n).padStart(2, '0');
const localTime = (ms=Date.now()) => new Date(ms + 8*3600e3).toISOString().slice(0,19).replace('T',' ');
const dayOf = time => time.slice(0,10);
const shiftDay = (day,n) => new Date(Date.parse(day+'T00:00:00Z')+n*86400e3).toISOString().slice(0,10);
function validDay(s) {
  return typeof s === 'string' && /^(19|20|21)\d\d-\d\d-\d\d$/.test(s)
    && Number.isFinite(Date.parse(s+'T00:00:00Z')) && shiftDay(s,0)===s;
}
class BusinessError extends Error {
  constructor(code, message, status=400) { super(message); this.code=code; this.status=status; }
}
function requireThat(value, code, message, status) {
  if (!value) throw new BusinessError(code, message, status);
}
function toCents(input) {
  const s=String(input ?? '').trim();
  requireThat(/^\d{1,5}(\.\d{1,2})?$/.test(s), 'AMOUNT', '请输入 0.01 至 99999.99 元，最多两位小数。');
  const [whole, cents=''] = s.split('.');
  const n=Number(whole)*100+Number(cents.padEnd(2,'0'));
  requireThat(n>0, 'AMOUNT','消费金额须大于零。');
  return n;
}
function titleCode(s, label) {
  requireThat(typeof s==='string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(s.trim()),
    'BAD_ID', label+'须为 1 至 40 位字母、数字、短横线或下划线，首位用字母或数字。');
  return s.trim().toUpperCase();
}
function monthNumber(input) {
  const m=Number(input);
  requireThat(Number.isInteger(m) && m>=1 && m<=12,'MONTH','生日月份须为 1 至 12。');
  return m;
}
function couponState(c, day) {
  if (c.usedBy) return 'used';
  if (c.validTo < day) return 'expired';
  if (c.validFrom > day) return 'future';
  return 'ready';
}
const schema = [
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS members (id TEXT PRIMARY KEY, name TEXT NOT NULL, birthday INTEGER NOT NULL CHECK(birthday BETWEEN 1 AND 12), joined TEXT, points INTEGER NOT NULL DEFAULT 0 CHECK(points >= 0), channel TEXT NOT NULL DEFAULT "" CHECK(channel IN ("","wechat","sms")), revision INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS consents (event INTEGER PRIMARY KEY, memberId TEXT REFERENCES members(id), channel TEXT NOT NULL, action TEXT NOT NULL, revision INTEGER NOT NULL, time TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS coupons (code TEXT PRIMARY KEY, memberId TEXT NOT NULL REFERENCES members(id), validFrom TEXT NOT NULL, validTo TEXT NOT NULL, usedBy TEXT UNIQUE, UNIQUE(memberId,validFrom))',
  'CREATE TABLE IF NOT EXISTS orders (orderId TEXT PRIMARY KEY, memberId TEXT NOT NULL REFERENCES members(id), time TEXT NOT NULL, gross INTEGER NOT NULL CHECK(gross>0), discount INTEGER NOT NULL, paid INTEGER NOT NULL CHECK(paid>0), points INTEGER NOT NULL, coupon TEXT REFERENCES coupons(code), status TEXT NOT NULL CHECK(status IN ("paid","refunded","cancelled")), closedAt TEXT)',
  'CREATE TABLE IF NOT EXISTS ledger (entry INTEGER PRIMARY KEY, memberId TEXT NOT NULL REFERENCES members(id), orderId TEXT NOT NULL REFERENCES orders(orderId), type TEXT NOT NULL, time TEXT NOT NULL, delta INTEGER NOT NULL, prior INTEGER NOT NULL, balance INTEGER NOT NULL, UNIQUE(orderId,type))',
  'CREATE TABLE IF NOT EXISTS messages (job INTEGER PRIMARY KEY, memberId TEXT NOT NULL REFERENCES members(id), channel TEXT NOT NULL, revision INTEGER NOT NULL, state TEXT NOT NULL, reason TEXT NOT NULL, createdAt TEXT NOT NULL, processedAt TEXT, content TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS by_day ON orders(time,memberId)',
  'CREATE INDEX IF NOT EXISTS by_member ON orders(memberId,time)',
  'CREATE INDEX IF NOT EXISTS by_queue ON messages(memberId,state)'
].map(sql=>sql.replaceAll('"',"'")).join(';\n')+';';

class Book {
  constructor(file, isDemo, clock=Date.now) {
    this.clock=clock;
    this.isDemo=isDemo;
    this.db=new DatabaseSync(file);
    this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    this.db.exec(schema);
    this.transaction(()=>{
      if (!this.one('SELECT value FROM meta WHERE key=?','initialised')) this.seed();
    });
  }
  close() { this.db.close(); }
  now() { return localTime(this.clock()); }
  one(sql,...p){ return this.db.prepare(sql).get(...p); }
  all(sql,...p){ return this.db.prepare(sql).all(...p); }
  run(sql,...p){ return this.db.prepare(sql).run(...p); }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result=fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  find(id) {
    const m=this.one('SELECT * FROM members WHERE id=?',titleCode(id,'顾客编号'));
    requireThat(m,'UNKNOWN_MEMBER','未找到该顾客，请刷新身份列表。',404);
    return m;
  }
  member(id) {
    const m=this.find(id);
    requireThat(m.joined,'NOT_MEMBER','请先由顾客自愿加入会员。',409);
    return m;
  }
  // 每个生日月一张。生日月已过时预发下一年的券。
  issue(m,today) {
    const year=Number(today.slice(0,4))+(m.birthday<Number(today.slice(5,7))?1:0);
    const start=year+'-'+pad(m.birthday)+'-01';
    const end=new Date(Date.UTC(year,m.birthday,0)).toISOString().slice(0,10);
    const code='B'+year+'-'+m.id;
    if(!this.one('SELECT code FROM coupons WHERE code=?',code)) {
      this.run('INSERT INTO coupons(code,memberId,validFrom,validTo) VALUES(?,?,?,?)',code,m.id,start,end);
    }
    return code;
  }
  seed() {
    const now=this.now(), day=dayOf(now), month=Number(day.slice(5,7));
    this.run('INSERT INTO meta(key,value) VALUES(?,?)','initialised',now);
    this.run('INSERT INTO meta(key,value) VALUES(?,?)','generation',randomUUID());
    this.run('INSERT INTO members(id,name,birthday) VALUES(?,?,?)','G001',this.isDemo?'小满':'小禾',month);
    if(!this.isDemo) return;
    const names=['青禾','阿舟','橙子','可乐','小雨','初夏','阿岚','小满月','冬青','栗子','小桥'];
    const lastMonth=month===1?12:month-1;
    const joinDate=shiftDay(day,-65)+' 09:00:00';
    names.forEach((name,i)=>{
      const id='M'+String(i+1).padStart(3,'0');
      const birth=i===10?lastMonth:month;
      this.run('INSERT INTO members(id,name,birthday,joined) VALUES(?,?,?,?)',id,name,birth,joinDate);
      const m=this.find(id);
      if(i===10) this.issue(m,shiftDay(day.slice(0,8)+'01',-1));
      this.issue(m,day);
      if(i===10) return;
      const orders=i<4?2:1;
      for(let j=0;j<orders;j++){
        this.purchase({memberId:id,orderId:'S'+pad(i+1)+'-'+(j+1),amount:18+2*i+4*j},
          shiftDay(day,j?(-6+i):(-22+i))+' 12:15:00');
      }
    });
    for (const [idx,action] of [[5,'cancelled'],[6,'refunded']]){
      const id='M0'+pad(idx), orderId='X'+pad(idx);
      this.purchase({memberId:id,orderId,amount:28},shiftDay(day,-2)+' 11:05:00');
      this.reverse({memberId:id,orderId},action,shiftDay(day,-2)+' 11:12:00');
    }
  }
  guest(p,t){
    const name=typeof p.name==='string'?p.name.trim():'';
    requireThat(/^[\p{L}\p{N}· _-]{1,14}$/u.test(name) && !/\d{7}/.test(name),
      'NAME','请用 1 至 14 个字的虚构称呼，不填联系方式。');
    const id='U'+randomUUID().slice(0,8).toUpperCase();
    this.run('INSERT INTO members(id,name,birthday) VALUES(?,?,?)',id,name,monthNumber(p.birthday??t.slice(5,7)));
    return {memberId:id,message:'已切换至新顾客。入会与提醒由本人选择。'};
  }
  join(p,t) {
    const m=this.find(p.memberId);
    requireThat(!m.joined,'ALREADY_JOINED','已是会员，无需重复入会。',409);
    m.birthday=monthNumber(p.birthday??m.birthday);
    this.run('UPDATE members SET joined=?,birthday=? WHERE id=?',t,m.birthday,m.id);
    const coupon=this.issue(m,dayOf(t));
    return {memberId:m.id,coupon,message:'入会成功，生日券已发放。到店提醒仍关闭。'};
  }
  consent(p,t,subscribe) {
    const m=this.member(p.memberId);
    const channel=subscribe?p.channel:'';
    if(subscribe) {
      requireThat(p.consent===true && ['wechat','sms'].includes(channel),'CONSENT_REQUIRED','须由顾客明确同意对应的模拟渠道。');
      requireThat(!m.channel,'ALREADY_SUBSCRIBED','已有提醒渠道，改订前请先退订。',409);
    } else {
      requireThat(m.channel,'NOT_SUBSCRIBED','当前没有已订阅的渠道。',409);
    }
    const revision=m.revision+1;
    this.run('UPDATE members SET channel=?,revision=? WHERE id=?',channel,revision,m.id);
    this.run('INSERT INTO consents(memberId,channel,action,revision,time) VALUES(?,?,?,?,?)',
      m.id,channel||m.channel,subscribe?'subscribe':'unsubscribe',revision,t);
    const blocked=subscribe?0:this.run('UPDATE messages SET state=?,reason=?,processedAt=? WHERE memberId=? AND state=?',
      'blocked','排队后已退订，未发送',t,m.id,'queued').changes;
    return {channel,blocked,revision,message:subscribe?'已同意'+channelNames[channel]+'模拟提醒。':
      '已退订，立即生效。'+(blocked?'已拦截 '+blocked+' 条待发提醒。':'')};
  }
  logPoints(m,orderId,type,delta,t){
    const balance=m.points+delta;
    this.run('INSERT INTO ledger(memberId,orderId,type,time,delta,prior,balance) VALUES(?,?,?,?,?,?,?)',m.id,orderId,type,t,delta,m.points,balance);
    this.run('UPDATE members SET points=? WHERE id=?',balance,m.id);
    return balance;
  }
  purchase(p,t) {
    const m=this.member(p.memberId), orderId=titleCode(p.orderId,'订单号');
    requireThat(!this.one('SELECT orderId FROM orders WHERE orderId=?',orderId),
      'DUPLICATE_ORDER','订单 '+orderId+' 已记账，重复提交已拦截。',409);
    const gross=toCents(p.amount);
    const coupon=p.coupon===undefined||p.coupon===null||p.coupon===''?null:titleCode(p.coupon,'券号');
    if(coupon) {
      const c=this.one('SELECT * FROM coupons WHERE code=?',coupon);
      requireThat(c,'NO_COUPON','未找到该券，请核对券号。',404);
      requireThat(c.memberId===m.id,'WRONG_OWNER','该生日券属于其他会员，未核销。',409);
      const state=couponState(c,dayOf(t));
      requireThat(state!=='used','COUPON_USED','该券已由订单 '+c.usedBy+' 核销，不能重复使用。',409);
      requireThat(state!=='expired','COUPON_EXPIRED','生日券已过期，不能使用。',409);
      requireThat(state!=='future','COUPON_FUTURE','尚未到生日月，不能提前使用。',409);
      requireThat(gross>=rule.threshold,'BELOW_THRESHOLD','本单未满 25 元，不能使用生日券。',409);
      this.run('UPDATE coupons SET usedBy=? WHERE code=?',orderId,coupon);
    }
    const discount=coupon?rule.discount:0, paid=gross-discount, points=Math.floor(paid/rule.unit);
    this.run('INSERT INTO orders(orderId,memberId,time,gross,discount,paid,points,coupon,status) VALUES(?,?,?,?,?,?,?,?,?)',
      orderId,m.id,t,gross,discount,paid,points,coupon,'paid');
    const balance=this.logPoints(m,orderId,'paid',points,t);
    return {orderId,paid,discount,points,balance,prior:m.points,coupon,message:
      '已记账'+(coupon?'并核销生日券':'')+'，实付 '+(paid/100).toFixed(2)+' 元，积分 +'+points+'。'};
  }
  reverse(p,status,t) {
    const m=this.member(p.memberId), orderId=titleCode(p.orderId,'订单号');
    const order=this.one('SELECT * FROM orders WHERE orderId=? AND memberId=?',orderId,m.id);
    requireThat(order,'NO_ORDER','此会员没有该订单。',404);
    requireThat(order.status==='paid','CLOSED_ORDER','订单已退款或取消，不能再次冲回。',409);
    this.run('UPDATE orders SET status=?,closedAt=? WHERE orderId=?',status,t,orderId);
    if(order.coupon) this.run('UPDATE coupons SET usedBy=NULL WHERE code=? AND usedBy=?',order.coupon,orderId);
    const balance=this.logPoints(m,orderId,status,-order.points,t);
    return {orderId,status,balance,prior:m.points,points:-order.points,message:
      (status==='refunded'?'全额退款':'取消订单')+'成功，冲回 '+order.points+' 积分。'+(order.coupon?'原券已退回，有效期不变。':'')};
  }
  notify(p,t,queue) {
    const m=this.member(p.memberId), channel=p.channel;
    requireThat(['wechat','sms'].includes(channel),'CHANNEL','仅支持模拟微信或短信。');
    const allowed=m.channel===channel;
    const state=allowed?(queue?'queued':'sent'):'blocked';
    const reason=!allowed?(m.channel?'未授权该渠道，未发送':'未订阅或已退订，未发送'):
      (queue?'等待执行，发送前复核授权':'授权有效，仅本地模拟');
    const job=this.run('INSERT INTO messages(memberId,channel,revision,state,reason,createdAt,processedAt,content) VALUES(?,?,?,?,?,?,?,?)',
      m.id,channel,m.revision,state,reason,t,state==='queued'?null:t,MESSAGE).lastInsertRowid;
    return {state,reason,job,message:state==='blocked'?'已拦截：'+reason:state==='queued'?'已加入待发队列。':'已模拟发送，仅记录在本地。'};
  }
  dispatch(p,t) {
    const m=this.member(p.memberId);
    requireThat(Number.isSafeInteger(p.job)&&p.job>0,'JOB','请指定待执行的提醒编号。');
    const job=this.one('SELECT * FROM messages WHERE job=? AND memberId=?',p.job,m.id);
    requireThat(job,'UNKNOWN_JOB','未找到这条提醒。',404);
    if(job.state==='blocked')return {state:'blocked',reason:job.reason,job:p.job,message:'已拦截：'+job.reason};
    requireThat(job.state==='queued','ALREADY_SENT','此提醒已经执行，不会再次发送。',409);
    const allowed=m.channel===job.channel && m.revision===job.revision;
    const state=allowed?'sent':'blocked';
    const reason=allowed?'执行前复核通过，仅本地模拟':'执行前复核授权已失效，未发送';
    this.run('UPDATE messages SET state=?,reason=?,processedAt=? WHERE job=?',state,reason,t,p.job);
    return {state,reason,job:p.job,message:allowed?'已复核并模拟发送。':'已拦截：'+reason};
  }
  mutate(action,p) {
    return this.transaction(()=>{
      const t=this.now();
      if (p.generation!==undefined) requireThat(p.generation===this.one('SELECT value FROM meta WHERE key=?','generation').value,
        'STALE','该演示账本已重置，请刷新后再试。',409);
      switch(action) {
        case 'guest':return this.guest(p,t);
        case 'join':return this.join(p,t);
        case 'subscribe':return this.consent(p,t,true);
        case 'unsubscribe':return this.consent(p,t,false);
        case 'purchase':return this.purchase(p,t);
        case 'refund':return this.reverse(p,'refunded',t);
        case 'cancel':return this.reverse(p,'cancelled',t);
        case 'send':return this.notify(p,t,false);
        case 'queue':return this.notify(p,t,true);
        case 'dispatch':return this.dispatch(p,t);
        case 'reset':{
          requireThat(this.isDemo&&p.confirm===true,'RESET_BLOCKED','只能在确认后重置演示账本。',403);
          for (const table of ['messages','ledger','orders','coupons','consents','members','meta'])this.db.exec('DELETE FROM '+table);
          this.seed();
          return {memberId:'G001',message:'演示账本已还原，练习账本未改动。'};
        }
        default:throw new BusinessError('UNKNOWN_ACTION','未知操作。',404);
      }
    });
  }
  report(from,to) {
    requireThat(validDay(from)&&validDay(to)&&from<=to,'DATE','请选择有效的起止日期，结束日不可早于开始日。');
    const orders=this.all('SELECT o.*, m.name FROM orders o JOIN members m ON o.memberId=m.id WHERE o.time>=? AND o.time<=? ORDER BY o.time DESC, o.orderId',from+' 00:00:00',to+' 23:59:59');
    const group=new Map(), excluded=[];
    let grossPaid=0, count=0;
    for (const order of orders) {
      if(order.status!=='paid') { excluded.push(order); continue; }
      const k=order.memberId;
      if(!group.has(k))group.set(k,{memberId:k,name:order.name,orders:[],paid:0});
      const item=group.get(k);
      item.orders.push(order); item.paid+=order.paid;
      grossPaid+=order.paid; count++;
    }
    const details=[...group.values()].sort((a,b)=>b.orders.length-a.orders.length||a.memberId.localeCompare(b.memberId));
    const denominator=details.length,numerator=details.filter(m=>m.orders.length>=2).length;
    return {from,to,denominator,numerator,rate:denominator?Number((100*numerator/denominator).toFixed(2)):null,
      effectiveCount:count,grossPaid,details,excluded};
  }
  // 顾客视角只取所选虚构身份的权益。列表、消息队列与报表仅由店主视角另取。
  profile({memberId='G001'}={}) {
    const today=dayOf(this.now());
    const m=this.find(memberId);
    if(m.joined) this.issue(m,today);
    return {
      space:this.isDemo?'demo':'own',today,rule,member:m,
      generation:this.one('SELECT value FROM meta WHERE key=?','generation').value,
      coupons:this.all('SELECT * FROM coupons WHERE memberId=? ORDER BY validFrom DESC',m.id).map(c=>({...c,state:couponState(c,today)})),
      orders:this.all('SELECT * FROM orders WHERE memberId=? ORDER BY rowid DESC',m.id),
      ledger:this.all('SELECT * FROM ledger WHERE memberId=? ORDER BY entry DESC',m.id),
      consents:this.all('SELECT * FROM consents WHERE memberId=? ORDER BY event DESC',m.id)
    };
  }
  state({memberId='G001',from,to}={}) {
    const profile=this.profile({memberId});
    const {today,member:m}=profile;
    return {
      ...profile,content:MESSAGE,
      members:this.all('SELECT id,name,joined,birthday FROM members ORDER BY rowid'),
      messages:this.all('SELECT * FROM messages WHERE memberId=? ORDER BY job DESC',m.id),
      report:this.report(from??shiftDay(today,-29),to??today)
    };
  }
}
function openBooks(dir,clock) {
  fs.mkdirSync(dir,{recursive:true});
  return {demo:new Book(path.join(dir,'demo.sqlite'),true,clock),own:new Book(path.join(dir,'practice.sqlite'),false,clock)};
}
module.exports={ Book, openBooks, BusinessError, localTime, shiftDay, toCents };
