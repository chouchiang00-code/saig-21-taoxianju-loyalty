'use strict';

// 金额只存整数分。服务端按北京时间决定日期，浏览器不可回填交易时间。
const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const {menu,tastes,fishMenu} = require('./menu');
const stock=require('./roe');
const channelNames = { wechat: '微信', sms: '短信' };
const supportedChannels = Object.keys(channelNames);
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
const displayKey=value=>value.normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
const reservedLabels=new Set([...Object.getOwnPropertyNames(Object.prototype),'prototype','__proto__','null','undefined'].map(displayKey));
function displayText(value,field,limit,kind='label') {
  requireThat(typeof value==='string','TEXT',field+'须为文字。');
  const text=value.trim(),norm=text.normalize('NFKC');
  const chars=[...text].length;
  requireThat(chars<=limit&&(kind==='note'||chars>0),'TEXT',field+'应为'+(kind==='note'?'0':'1')+' 至 '+limit+' 字。');
  requireThat(!/[\p{C}<>]/u.test(norm)&&!/^\s*[=+@-]/u.test(norm)&&!/\d{7}/u.test(norm),
    'TEXT',field+'请使用简短的纯文字，不要填写联系方式或标记。');
  if(kind!=='note'){
    requireThat(/^[\p{L}\p{M}\p{N} ·、().:_+&\/-]+$/u.test(norm)&&/[\p{L}\p{N}]/u.test(norm),
      'TEXT',field+'请使用中英文、数字或常用分隔符。');
    requireThat(!reservedLabels.has(displayKey(text))&&!/^item-[0-9a-f]{32}$/i.test(norm),'RESERVED',field+'使用了保留名称，请换一个名字。');
  }
  return text;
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
  'CREATE TABLE IF NOT EXISTS deliveries (requestId TEXT PRIMARY KEY, job INTEGER UNIQUE NOT NULL REFERENCES messages(job), mode TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS priceList (dish TEXT PRIMARY KEY, price INTEGER NOT NULL CHECK(price > 0), updated TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS menuItems (name TEXT PRIMARY KEY,label TEXT NOT NULL,unit TEXT NOT NULL,note TEXT NOT NULL,enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),menuRevision INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS supplyPresets (id INTEGER PRIMARY KEY AUTOINCREMENT,label TEXT NOT NULL,note TEXT NOT NULL,status TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS by_day ON orders(time,memberId)',
  'CREATE INDEX IF NOT EXISTS by_member ON orders(memberId,time)',
  'CREATE INDEX IF NOT EXISTS by_consent ON consents(memberId,channel,event)',
  'CREATE INDEX IF NOT EXISTS by_queue ON messages(memberId,state)'
].map(sql=>sql.replaceAll('"',"'")).join(';\n')+';';

class Book {
  constructor(file, isDemo, clock=Date.now, mini=false) {
    this.clock=clock;
    this.isDemo=isDemo;
    this.mini=mini;
    this.db=new DatabaseSync(file);
    this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    this.db.exec(schema);
    this.transaction(()=>{
      this.roe=stock.install(this,requireThat);
      // v2 只允许会员订单。历史记录保留原金额与积分，未知菜品、口味不推断。
      const fields=new Set(this.all('PRAGMA table_info(orders)').map(f=>f.name));
      if(!fields.has('guest')) this.db.exec('ALTER TABLE orders ADD COLUMN guest INTEGER NOT NULL DEFAULT 0 CHECK(guest IN (0,1))');
      if(!fields.has('dish')) this.db.exec("ALTER TABLE orders ADD COLUMN dish TEXT NOT NULL DEFAULT ''");
      if(!fields.has('taste')) this.db.exec("ALTER TABLE orders ADD COLUMN taste TEXT NOT NULL DEFAULT ''");
      if(!fields.has('label')) this.db.exec("ALTER TABLE orders ADD COLUMN label TEXT NOT NULL DEFAULT '';UPDATE orders SET label=dish WHERE dish<>''");
      if(!fields.has('unit')) this.db.exec("ALTER TABLE orders ADD COLUMN unit TEXT NOT NULL DEFAULT '';UPDATE orders SET unit='份' WHERE dish<>''");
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
    // v2 已记录逐次授权，沿用每个渠道的最后一次决定。兼容字段 channel 为首个有效渠道。
    m.channels=[];
    if(m.channel) {
      const last=this.all('SELECT channel,action,revision FROM consents WHERE event IN (SELECT MAX(event) FROM consents WHERE memberId=? GROUP BY channel)',m.id);
      const active=supportedChannels.filter(id=>last.some(c=>c.channel===id&&c.action==='subscribe'));
      if(active.includes(m.channel)&&Math.max(...last.map(c=>c.revision))===m.revision) m.channels=active;
    }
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
    if(this.mini==='fish'){this.roe.seed(now);return;}
    if(this.mini) {
      // 样例只给出四笔模拟消费，走相同的记账、积分和报表路径。
      for(const [id,name] of [['M001','南星'],['M002','禾苗'],['M003','晓月']]){
        this.run('INSERT INTO members(id,name,birthday) VALUES(?,?,?)',id,name,month);
        this.join({memberId:id},now);
      }
      for(const [memberId,orderId,dish] of [['M001','A-101',0],['M002','B-201',1],['M003','C-301',2],['M001','A-102',3]]){
        this.purchase({memberId,orderId,dish:menu[dish].name,amount:menu[dish].price/100},now);
      }
      return;
    }
    const names=['青禾','阿舟','橙子','可乐','小雨','初夏','阿岚','小满月','冬青','栗子','小桥'];
    // 仅全新演示账本使用这些虚构消费，覆盖固定偏好、尝新及不同到店时段。
    const dishes=[[0,0],[2,2],[3,5],[2,0],[0],[1],[2],[4],[0],[2]];
    const flavors=[[2,2],[3,4],[1,1],[0,2],[2],[0],[3],[1],[2],[2]];
    const times=['12:15','18:40','11:55','17:30','12:05','08:20','19:05','11:10','13:10','18:05'];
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
      for(let j=0;j<dishes[i].length;j++){
        const dish=menu[dishes[i][j]];
        this.purchase({memberId:id,orderId:'S'+pad(i+1)+'-'+(j+1),amount: dish.price/100,
          dish:dish.name,taste:tastes[flavors[i][j]]},
          shiftDay(day,j?(-6+i):(-22+i))+' '+times[i]+':00');
      }
    });
    for (const [idx,action] of [[5,'cancelled'],[6,'refunded']]){
      const id='M0'+pad(idx), orderId='X'+pad(idx);
      this.purchase({memberId:id,orderId,amount:menu[3].price/100,dish:menu[3].name,taste:tastes[4]},shiftDay(day,-2)+' 11:05:00');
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
    const {channels=[]}=p;
    requireThat(Array.isArray(channels)&&channels.length<=supportedChannels.length&&
      new Set(channels).size===channels.length&&channels.every(c=>supportedChannels.includes(c)),
      'CHANNEL','请分别选择微信或短信提醒。');
    requireThat(!channels.length||p.consent===true,'CONSENT_REQUIRED','请确认所选的模拟提醒渠道。');
    m.birthday=monthNumber(p.birthday??m.birthday);
    this.run('UPDATE members SET joined=?,birthday=? WHERE id=?',t,m.birthday,m.id);
    const coupon=this.issue(m,dayOf(t));
    for(const channel of channels) this.consent({memberId:m.id,channel,consent:true},t,true);
    const note=channels.length?'已同意'+channels.map(c=>channelNames[c]).join('、')+'模拟提醒。':'到店提醒仍关闭。';
    return {memberId:m.id,coupon,channels,message:'入会成功，生日券已发放。'+note};
  }
  consent(p,t,subscribe) {
    const m=this.member(p.memberId);
    // 页面上每次决定绑定当时看到的授权状态。重复或迟到的请求不能推翻更新的决定。
    if(p.expectedRevision!==undefined) requireThat(p.expectedRevision===m.revision,
      'STALE','授权记录已更新，未更改提醒偏好。请核对最新状态。',409);
    const changes=(!subscribe&&p.channel===undefined)?m.channels:[p.channel];
    if(subscribe) {
      requireThat(p.consent===true && supportedChannels.includes(p.channel),'CONSENT_REQUIRED','须由顾客明确同意对应的模拟渠道。');
      requireThat(!m.channels.includes(p.channel),'ALREADY_SUBSCRIBED','此渠道已订阅，无需重复授权。',409);
    } else {
      requireThat(changes.length&&changes.every(c=>m.channels.includes(c)),'NOT_SUBSCRIBED','未订阅该渠道。',409);
    }
    const channels=supportedChannels.filter(c=>changes.includes(c)?subscribe:m.channels.includes(c));
    let revision=m.revision,blocked=0;
    for(const channel of changes){
      this.run('INSERT INTO consents(memberId,channel,action,revision,time) VALUES(?,?,?,?,?)',
        m.id,channel,subscribe?'subscribe':'unsubscribe',++revision,t);
      if(!subscribe) blocked+=this.run('UPDATE messages SET state=?,reason=?,processedAt=? WHERE memberId=? AND channel=? AND state=?',
        'blocked','排队后已退订，未发送',t,m.id,channel,'queued').changes;
    }
    const channel=channels[0]||'';
    this.run('UPDATE members SET channel=?,revision=? WHERE id=?',channel,revision,m.id);
    const labels=changes.map(c=>channelNames[c]).join('、');
    return {channel,channels,blocked,revision,message:subscribe?'已同意'+labels+'模拟提醒。':
      '已退订'+labels+'提醒，立即生效。'+(blocked?'已拦截 '+blocked+' 条待发提醒。':'')};
  }
  logPoints(m,orderId,type,delta,t){
    const balance=m.points+delta;
    this.run('INSERT INTO ledger(memberId,orderId,type,time,delta,prior,balance) VALUES(?,?,?,?,?,?,?)',m.id,orderId,type,t,delta,m.points,balance);
    this.run('UPDATE members SET points=? WHERE id=?',balance,m.id);
    return balance;
  }
  newOrderId(value) {
    const orderId=titleCode(value,'订单号');
    requireThat(!this.bus||!/^T(?:X?17|18)-/.test(orderId),'ORDER','T17 和 T18 前缀保留给联动单据。');
    requireThat(!this.one('SELECT orderId FROM orders WHERE orderId=?',orderId),
      'DUPLICATE_ORDER','订单 '+orderId+' 已记账，重复提交已拦截。',409);
    return orderId;
  }
  menuNow() {
    const prices=new Map(this.all('SELECT dish,price FROM priceList').map(row=>[row.dish,row.price]));
    const items=new Map((this.bus?[]:this.mini==='fish'?fishMenu:menu).map(({name,price})=>[name,{
      name,price:prices.get(name)??price,label:name,unit:'份',note:'',enabled:true,menuRevision:0
    }]));
    for(const row of this.all('SELECT * FROM menuItems ORDER BY rowid')){
      items.set(row.name,{...row,price:prices.get(row.name)??items.get(row.name)?.price,enabled:Boolean(row.enabled)});
    }
    return [...items.values()];
  }
  menuItem(name,menuRevision,allowDisabled=false){
    const item=this.menuNow().find(d=>d.name===name);
    requireThat(item,'DISH','餐品不在菜单中。');
    requireThat(allowDisabled||item.enabled,'DISABLED','该餐品已停用，可取消已有预订或退订。',409);
    requireThat(menuRevision===undefined||menuRevision===item.menuRevision,'STALE','餐品信息已更新，请核对名称、单位和价格。',409);
    return item;
  }
  saveItem(item){
    const {name,label,unit,note,enabled,menuRevision}=item;
    this.run('INSERT INTO menuItems(name,label,unit,note,enabled,menuRevision) VALUES(?,?,?,?,?,?) ON CONFLICT(name) DO UPDATE SET label=excluded.label,unit=excluded.unit,note=excluded.note,enabled=excluded.enabled,menuRevision=excluded.menuRevision',
      name,label,unit,note,Number(enabled),menuRevision);
  }
  menuSave(p,t){
    const create=p.name===undefined||p.name==='';
    const old=create?null:this.menuItem(p.name,undefined,true);
    requireThat(p.expectedRevision===(old?.menuRevision??0),'STALE','菜单已变化，请刷新后核对。',409);
    const list=this.menuNow();
    requireThat(!create||list.length<40,'LIMIT','本账本最多保存 40 道菜，包含已停用餐品。');
    const label=displayText(p.label,'菜名',24);
    const unit=displayText(p.unit===undefined?(old?.unit??'份'):p.unit,'单位',6);
    const note=displayText(p.note===undefined?(old?.note??''):p.note,'说明',60,'note');
    const key=displayKey(label);
    requireThat(!list.some(item=>item.name!==old?.name&&[item.label,item.name].some(x=>displayKey(x)===key)),
      'DUPLICATE_LABEL','已有同名餐品或原菜单标识，请换一个菜名。',409);
    requireThat(typeof p.amount==='string'||typeof p.amount==='number','AMOUNT','请填写餐品价格。');
    const price=toCents(p.amount);
    if(old&&old.label===label&&old.unit===unit&&old.note===note&&old.price===price)
      return {item:old,message:'餐品未变。'};
    const name=old?.name??('ITEM-'+randomUUID().replaceAll('-',''));
    const item={name,label,unit,note,enabled:old?.enabled??true,price,menuRevision:(old?.menuRevision??0)+1};
    this.saveItem(item);
    this.run('INSERT INTO priceList(dish,price,updated) VALUES(?,?,?) ON CONFLICT(dish) DO UPDATE SET price=excluded.price,updated=excluded.updated',name,price,t);
    if(create)this.roe.setAvailability(name,true,t);
    return {item,message:create?'已新增'+label+'，当前待售。':'已保存'+label+'，已成交的小票保留原记录。'};
  }
  menuEnable(p,t){
    const item=this.menuItem(p.name,undefined,true);
    requireThat(typeof p.enabled==='boolean','ENABLED','请选择停用或恢复餐品。');
    requireThat(item.menuRevision===p.expectedRevision,'STALE','菜单已变化，请刷新后核对。',409);
    if(item.enabled===p.enabled)return {item,blocked:0,message:'餐品启用状态未变。'};
    item.enabled=p.enabled;item.menuRevision++;
    this.saveItem(item);
    const blocked=this.roe.setAvailability(item.name,item.enabled,t);
    return {item,blocked,message:item.enabled?'已恢复'+item.label+'，请确认供应后再开售。':
      '已停用'+item.label+'，拦截 '+blocked+' 条待发提醒。可继续取消预订和退订。'};
  }
  presets(){
    return this.all('SELECT id,label,note,status FROM supplyPresets ORDER BY id');
  }
  presetSave(p){
    const label=displayText(p.label,'状态名称',16);
    const note=displayText(p.note===undefined?'':p.note,'状态说明',60,'note');
    const {status}=p;
    requireThat(['waiting','preorder','open','sold','agency'].includes(status),'STATUS','请选择有效的基础规则。');
    const list=this.presets();
    requireThat(list.length<20,'LIMIT','本账本可保存 20 个自定义状态。');
    requireThat(![...Object.values(stock.statusNames),'已停用','已下架',...list.map(r=>r.label)].some(x=>displayKey(x)===displayKey(label)),
      'DUPLICATE_LABEL','该状态名称已使用，请换一个名称。',409);
    const id=this.run('INSERT INTO supplyPresets(label,note,status) VALUES(?,?,?)',label,note,status).lastInsertRowid;
    return {preset:{id,label,note,status},message:'已保存状态，选择餐品后即可应用。'};
  }
  presetRemove(p){
    requireThat(Number.isSafeInteger(p.presetId)&&this.run('DELETE FROM supplyPresets WHERE id=?',p.presetId).changes===1,
      'STALE','该预设已移除，请核对最新状态。',409);
    return {presetId:p.presetId,message:'已移除预设，已应用的餐品状态不变。'};
  }
  price(p,t) {
    const dish=this.menuItem(p.dish,p.menuRevision);
    requireThat(p.previous===dish.price,'STALE','已有新价格，请重新核对。',409);
    const {item:{price}}=this.menuSave({...dish,expectedRevision:dish.menuRevision,amount:p.amount},t);
    return {dish:dish.name,price,message:'已更新本账本的示例价，历史订单金额不变。'};
  }
  checkout(p,t) {
    // 顾客端仅能点菜单上的单份餐品。价格、折扣和积分均不采信请求中的数值。
    requireThat(['guest','join','member','plain'].includes(p.mode),'MODE','请选择本次结账方式。');
    const dish=this.menuItem(p.dish,p.menuRevision);
    if(p.quotedPrice!==undefined)requireThat(p.quotedPrice===dish.price,'STALE','菜单价格已调整，本单未成交。请重新核对后再结账。',409);
    const orderId=this.newOrderId(p.orderId);
    const joined=p.mode==='join'?this.join(p,t):null;
    const m=this.find(p.memberId);
    const guest=p.mode==='guest'||p.mode==='plain';
    requireThat(p.mode==='guest'?!m.joined:m.joined,'MODE','会员状态已变化，请刷新后重新选择结账方式。',409);
    const order=this.recordOrder(m,orderId,t,dish.price,{dish:dish.name,taste:p.taste,expectedRevision:p.expectedRevision},guest,p);
    if(joined) order.message=joined.message+order.message;
    return order;
  }
  purchase(p,t) {
    const m=this.member(p.memberId),orderId=this.newOrderId(p.orderId);
    requireThat(p.reservationId===undefined,'RESERVATION_CONFIRM','请由顾客本人确认预订结账。',409);
    if(p.dish&&(p.reservationSeen!==undefined||p.reservationState!==undefined)){
      const dish=this.roe.requested(p),r=this.roe.reservation(dayOf(t),dish,m.id);
      requireThat(p.reservationSeen===(r?.id||0)&&p.reservationState===(r?.state||''),
        'STALE','顾客的预订状态已变化，请先核对是否已结账。',409);
    }
    return this.recordOrder(m,orderId,t,toCents(p.amount),p,false);
  }
  recordOrder(m,orderId,t,gross,{dish='',taste='',coupon:code,expectedRevision,menuRevision},guest,confirmation) {
    const {label,unit}=dish===''?{label:'',unit:''}:this.menuItem(dish,menuRevision);
    const supplier=dish?this.roe.validateSale(dayOf(t),dish,m.id,confirmation,expectedRevision):'';
    requireThat(taste===''||tastes.includes(taste),'TASTE','请选择已有的口味。');
    const coupon=code===undefined||code===null||code===''?null:titleCode(code,'券号');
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
    const discount=coupon?rule.discount:0, paid=gross-discount, points=guest?0:Math.floor(paid/rule.unit);
    this.run('INSERT INTO orders(orderId,memberId,time,gross,discount,paid,points,coupon,status,guest,dish,taste,supplier,label,unit) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      orderId,m.id,t,gross,discount,paid,points,coupon,'paid',Number(guest),dish,taste,supplier,label,unit);
    if(confirmation?.reservationId!==undefined)this.roe.complete(confirmation.reservationId,orderId);
    const balance=guest?m.points:this.logPoints(m,orderId,'paid',points,t);
    return {orderId,paid,discount,points,balance,prior:m.points,coupon,guest:Number(guest),dish,taste,supplier,label,unit,message:
      '已记账'+(coupon?'并核销生日券':'')+'，实付 '+(paid/100).toFixed(2)+' 元。'+
      (guest?(m.joined?'本单仅消费，不计积分，不改变会员权益。':'仅消费，未入会。本单不计积分，可随时补入会。'):'积分 +'+points+'。')};
  }
  reverse(p,status,t,imported=false) {
    const m=this.find(p.memberId), orderId=imported?p.orderId:titleCode(p.orderId,'订单号');
    const order=this.one('SELECT * FROM orders WHERE orderId=? AND memberId=?',orderId,m.id);
    requireThat(order,'NO_ORDER','此顾客没有该订单。',404);
    requireThat(order.status==='paid','CLOSED_ORDER','订单已退款或取消，不能再次冲回。',409);
    this.run('UPDATE orders SET status=?,closedAt=? WHERE orderId=?',status,t,orderId);
    if(order.coupon) this.run('UPDATE coupons SET usedBy=NULL WHERE code=? AND usedBy=?',order.coupon,orderId);
    const balance=order.guest?m.points:this.logPoints(m,orderId,status,-order.points,t);
    return {orderId,status,balance,prior:m.points,points:0-order.points,message:
      (status==='refunded'?'全额退款':'取消订单')+'成功。'+(order.guest?'此单未计积分。':'冲回 '+order.points+' 积分。')+
      (order.coupon?'原券已退回，有效期不变。':'')};
  }
  notify(p,t,queue) {
    const m=this.member(p.memberId), channel=p.channel;
    requireThat(supportedChannels.includes(channel),'CHANNEL','仅支持模拟微信或短信。');
    const mode=queue?'queue':'send';
    if(p.requestId!==undefined) {
      requireThat(typeof p.requestId==='string'&&/^[a-zA-Z0-9_-]{8,64}$/.test(p.requestId),'REQUEST','无效的提醒操作号。');
      const existing=this.one('SELECT d.mode,m.* FROM deliveries d JOIN messages m USING(job) WHERE d.requestId=?',p.requestId);
      if(existing){
        requireThat(existing.memberId===m.id && existing.channel===channel && existing.mode===mode,
          'REQUEST_CONFLICT','提醒操作号已用于另一项操作。',409);
        return {job:existing.job,state:existing.state,reason:existing.reason,replayed:true,message:'已查到原提醒 #'+existing.job+'，未重复处理。'};
      }
    }
    const allowed=m.channels.includes(channel);
    const state=allowed?(queue?'queued':'sent'):'blocked';
    const reason=!allowed?(m.channel?'未授权该渠道，未发送':'未订阅或已退订，未发送'):
      (queue?'等待执行，发送前复核授权':'授权有效，仅本地模拟');
    const job=this.run('INSERT INTO messages(memberId,channel,revision,state,reason,createdAt,processedAt,content) VALUES(?,?,?,?,?,?,?,?)',
      m.id,channel,m.revision,state,reason,t,state==='queued'?null:t,MESSAGE).lastInsertRowid;
    if(p.requestId!==undefined)this.run('INSERT INTO deliveries(requestId,job,mode) VALUES(?,?,?)',p.requestId,job,mode);
    return {state,reason,job,message:state==='blocked'?'已拦截：'+reason:state==='queued'?'已加入待发队列。':'已模拟发送，仅记录在本地。'};
  }
  dispatch(p,t) {
    const m=this.member(p.memberId);
    requireThat(Number.isSafeInteger(p.job)&&p.job>0,'JOB','请指定待执行的提醒编号。');
    const job=this.one('SELECT * FROM messages WHERE job=? AND memberId=?',p.job,m.id);
    requireThat(job,'UNKNOWN_JOB','未找到这条提醒。',404);
    if(job.state==='blocked')return {state:'blocked',reason:job.reason,job:p.job,message:'已拦截：'+job.reason};
    requireThat(job.state==='queued','ALREADY_SENT','此提醒已经执行，不会再次发送。',409);
    // 排队之后，其他渠道增订或退订不影响本任务。本渠道一旦变更，旧任务永不复活。
    const allowed=m.channels.includes(job.channel)&&job.revision<=m.revision&&
      !this.one('SELECT 1 FROM consents WHERE memberId=? AND channel=? AND revision>? LIMIT 1',m.id,job.channel,job.revision);
    const state=allowed?'sent':'blocked';
    const reason=allowed?'执行前复核通过，仅本地模拟':'执行前复核授权已失效，未发送';
    this.run('UPDATE messages SET state=?,reason=?,processedAt=? WHERE job=?',state,reason,t,p.job);
    return {state,reason,job:p.job,message:allowed?'已复核并模拟发送。':'已拦截：'+reason};
  }
  mutate(action,p) {
    return this.transaction(()=>{
      if(this.bus){
        this.inbound();
        requireThat(p.memberId!=='SG00','ANON','外部散客仅供核对，不能代其操作。');
        if(['refund','cancel'].includes(action))requireThat(!/^T(?:X?17|18)-/i.test(String(p.orderId).trim()),'ORIGIN','请在原收款端操作退款。');
      }
      const result=this.applyChange(action,p);
      if(this.bus)this.outbound(action,p,result);
      return result;
    });
  }
  applyChange(action,p) {
      const t=this.now();
      if (p.generation!==undefined) requireThat(p.generation===this.one('SELECT value FROM meta WHERE key=?','generation').value,
        'STALE','该演示账本已重置，请刷新后再试。',409);
      switch(action) {
        case 'guest':return this.guest(p,t);
        case 'checkout':return this.checkout(p,t);
        case 'join':return this.join(p,t);
        case 'subscribe':return this.consent(p,t,true);
        case 'unsubscribe':return p.channel!==undefined?this.consent(p,t,false):this.roe.dropAll(p,t);
        case 'reserve':return this.roe.reserve(p,t);
        case 'cancelReserve':return this.roe.cancelReserve(p,t);
        case 'roeOpt':return this.roe.opt(p,t);
        case 'roeWish':return this.roe.wish(p,t);
        case 'supply':return this.roe.changeSupply(p,t);
        case 'roeQueue':return this.roe.queue(p,t);
        case 'roeDispatch':return this.roe.dispatch(p,t);
        case 'roePlan':return {dish:this.roe.requested(p),...stock.plan(p,requireThat)};
        case 'purchase':return this.purchase(p,t);
        case 'price':return this.price(p,t);
        case 'menuSave':return this.menuSave(p,t);
        case 'menuEnable':return this.menuEnable(p,t);
        case 'presetSave':return this.presetSave(p);
        case 'presetRemove':return this.presetRemove(p);
        case 'refund':return this.reverse(p,'refunded',t);
        case 'cancel':return this.reverse(p,'cancelled',t);
        case 'send':return this.notify(p,t,false);
        case 'queue':return this.notify(p,t,true);
        case 'dispatch':return this.dispatch(p,t);
        case 'reset':{
          requireThat(this.isDemo&&p.confirm===true,'RESET_BLOCKED','只能在确认后重置演示账本。',403);
          for (const table of [...stock.tables,'supplyPresets','menuItems','priceList','deliveries','messages','ledger','orders','coupons','consents','members','meta'])this.db.exec('DELETE FROM '+table);
          this.seed();
          return {memberId:'G001',message:(this.mini==='fish'?'三人开售':this.mini?'三人抽测':'演示')+'账本已还原，其他账本未改动。'};
        }
        default:throw new BusinessError('UNKNOWN_ACTION','未知操作。',404);
      }
  }
  report(from,to) {
    requireThat(validDay(from)&&validDay(to)&&from<=to,'DATE','请选择有效的起止日期，结束日不可早于开始日。');
    const orders=this.all('SELECT o.*, m.name FROM orders o JOIN members m ON o.memberId=m.id WHERE o.time>=? AND o.time<=? ORDER BY o.time DESC, o.orderId',from+' 00:00:00',to+' 23:59:59');
    const group=new Map(), excluded=[];
    let grossPaid=0, count=0;
    for (const order of orders) {
      if(order.status!=='paid'||order.guest) { excluded.push(order); continue; }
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
    const menu=this.menuNow();
    const offerings=Object.fromEntries(menu.map(item=>[item.name,{...item,...this.roe.profile(today,m.id,item.name,item)}]));
    return {
      space:this.mini==='fish'?'fish':this.mini?'mini':this.isDemo?'demo':'own',today,rule,member:m,menu,tastes,
      offerings,roe:offerings[stock.roeDish],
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
    for(const [dish,item] of Object.entries(profile.offerings))Object.assign(item,this.roe.overview(today,dish));
    return {
      ...profile,content:MESSAGE,presets:this.presets(),
      members:this.all('SELECT id,name,joined,birthday FROM members ORDER BY rowid'),
      messages:this.all('SELECT m.*,d.requestId FROM messages m LEFT JOIN deliveries d USING(job) WHERE m.memberId=? ORDER BY job DESC',m.id),
      report:this.report(from??shiftDay(today,-29),to??today)
    };
  }
}
function openBooks(dir,clock) {
  fs.mkdirSync(dir,{recursive:true});
  return {demo:new Book(path.join(dir,'demo.sqlite'),true,clock),own:new Book(path.join(dir,'practice.sqlite'),false,clock),mini:new Book(':memory:',true,clock,true),fish:new Book(':memory:',true,clock,'fish')};
}
module.exports={ Book, openBooks, BusinessError, localTime, shiftDay, toCents };
