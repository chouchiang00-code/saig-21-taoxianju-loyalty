'use strict';
// 每个账本独立。写操作和版本检查都由 Book.mutate 的 BEGIN IMMEDIATE 保护。
const roeDish='鱼籽炸酱面';
const statusNames=Object.freeze({pending:'常规点单',waiting:'待售',preorder:'预售',open:'在售',sold:'售罄',agency:'代售'});
const tables=['roeReserveRequests','roeReservations','roeJobs','roeBatches','roeChoices','roeWishes','roeSupply'];
const sendable=s=>s.status==='open'||s.status==='agency';
const unavailable={
  sold:['SOLD_OUT','已售罄，请选择其他餐品。'],
  waiting:['WAITING','尚未开售，请等待店主确认供应。'],
  preorder:['PREORDER_ONLY','正在预售，只能自愿预订，暂不结账。']
};
function migrate(b){
  // 3.2 库的业务记录均对应鱼籽面。整段迁移随开库事务成功或回滚，保留原有主键与历史任务。
  const fields=table=>new Set(b.all('PRAGMA table_info('+table+')').map(c=>c.name));
  const oldWishes=fields('roeWishes');
  if(oldWishes.size&&!oldWishes.has('dish'))b.db.exec('ALTER TABLE roeWishes RENAME TO roeWishes_v32');
  b.db.exec(`
    CREATE TABLE IF NOT EXISTS roeSupply(id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, dish TEXT NOT NULL,status TEXT NOT NULL,supplier TEXT NOT NULL DEFAULT '',at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS roeChoices(id INTEGER PRIMARY KEY AUTOINCREMENT, memberId TEXT REFERENCES members(id), dish TEXT NOT NULL,channel TEXT,at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS roeWishes(id INTEGER PRIMARY KEY,day TEXT NOT NULL,dish TEXT NOT NULL,memberId TEXT REFERENCES members(id),requestId TEXT UNIQUE,at TEXT NOT NULL,availability TEXT NOT NULL, UNIQUE(day,dish,memberId));
    CREATE TABLE IF NOT EXISTS roeBatches(batch INTEGER PRIMARY KEY AUTOINCREMENT,day TEXT,dish TEXT NOT NULL,revision INTEGER,at TEXT);
    CREATE TABLE IF NOT EXISTS roeJobs(id INTEGER PRIMARY KEY,batch INTEGER REFERENCES roeBatches(batch),day TEXT,dish TEXT NOT NULL,memberId TEXT REFERENCES members(id),channel TEXT,choice INTEGER,state TEXT,reason TEXT,at TEXT,UNIQUE(batch,memberId));
    CREATE TABLE IF NOT EXISTS roeReservations(id INTEGER PRIMARY KEY AUTOINCREMENT,day TEXT NOT NULL,dish TEXT NOT NULL,memberId TEXT NOT NULL REFERENCES members(id),state TEXT NOT NULL CHECK(state IN ('reserved','cancelled','paid')),at TEXT NOT NULL,orderId TEXT UNIQUE REFERENCES orders(orderId));
    CREATE TABLE IF NOT EXISTS roeReserveRequests(requestId TEXT PRIMARY KEY,reservationId INTEGER NOT NULL REFERENCES roeReservations(id));
    CREATE UNIQUE INDEX IF NOT EXISTS oneReservation ON roeReservations(day,dish,memberId) WHERE state IN ('reserved','paid');
    CREATE INDEX IF NOT EXISTS byReservation ON roeReservations(day,dish,memberId,id);
  `);
  if(oldWishes.size&&!oldWishes.has('dish')){
    b.run('INSERT INTO roeWishes(id,day,dish,memberId,requestId,at,availability) SELECT id,day,?,memberId,requestId,at,availability FROM roeWishes_v32',roeDish);
    b.db.exec('DROP TABLE roeWishes_v32');
  }
  for(const table of ['roeSupply','roeChoices','roeBatches','roeJobs']){
    if(!fields(table).has('dish')){
      b.db.exec("ALTER TABLE "+table+" ADD COLUMN dish TEXT NOT NULL DEFAULT '鱼籽炸酱面'");
      if(table==='roeJobs')b.db.exec('DROP INDEX IF EXISTS roeOncePerDay;DROP INDEX IF EXISTS roeOnePending');
    }
  }
  if(!fields('roeSupply').has('supplier'))b.db.exec("ALTER TABLE roeSupply ADD COLUMN supplier TEXT NOT NULL DEFAULT ''");
  if(!fields('roeSupply').has('presetId'))b.db.exec('ALTER TABLE roeSupply ADD COLUMN presetId INTEGER');
  if(!fields('roeSupply').has('statusLabel'))b.db.exec("ALTER TABLE roeSupply ADD COLUMN statusLabel TEXT NOT NULL DEFAULT ''");
  if(!fields('roeSupply').has('statusNote'))b.db.exec("ALTER TABLE roeSupply ADD COLUMN statusNote TEXT NOT NULL DEFAULT ''");
  if(!fields('orders').has('supplier'))b.db.exec("ALTER TABLE orders ADD COLUMN supplier TEXT NOT NULL DEFAULT ''");
  b.db.exec(`
    CREATE INDEX IF NOT EXISTS roeMenuChoice ON roeChoices(dish,memberId,id);
    CREATE INDEX IF NOT EXISTS roeDayStatus ON roeSupply(day,dish,id);
    CREATE INDEX IF NOT EXISTS roeDelivery ON roeJobs(day,dish,state,memberId);
    CREATE UNIQUE INDEX IF NOT EXISTS roeOncePerDay ON roeJobs(day,dish,memberId) WHERE state='sent';
    CREATE UNIQUE INDEX IF NOT EXISTS roeOnePending ON roeJobs(day,dish,memberId) WHERE state='queued';
  `);
}
function install(b,check){
  migrate(b);
  function requested(p,allowDisabled=false){
    const dish=p.dish===undefined?roeDish:p.dish;
    // 撤回与取消分别核验授权版本、预订编号，不要求先刷新改名或停用后的菜单。
    b.menuItem(dish,allowDisabled?undefined:p.menuRevision,allowDisabled);
    return dish;
  }
  function supply(day,dish=roeDish,item=b.menuItem(dish,undefined,true)){
    const row=b.one('SELECT * FROM roeSupply WHERE day=? AND dish=? ORDER BY id DESC LIMIT 1',day,dish);
    const status=!item.enabled?'waiting':row?.status||(dish.startsWith('ITEM-')?'waiting':'pending');
    const statusLabel=!item.enabled?'已停用':row?.statusLabel||statusNames[status];
    return {day,dish,status,revision:row?.id||0,at:row?.at||null,supplier:row?.supplier||'',
      statusLabel,statusNote:row?.statusNote||'',presetId:row?.presetId??null};
  }
  function choice(memberId,dish=roeDish){
    const row=b.one('SELECT * FROM roeChoices WHERE memberId=? AND dish=? ORDER BY id DESC LIMIT 1',memberId,dish);
    return {channel:row?.channel||'',preferenceRevision:row?.id||0,changed:row?.at||null};
  }
  function block(dish,t,reason,memberId){
    return b.run("UPDATE roeJobs SET state='blocked',reason=?,at=? WHERE state='queued' AND dish=?"+(memberId?' AND memberId=?':''),reason,t,dish,...(memberId?[memberId]:[])).changes;
  }
  function setAvailability(dish,enabled,t){
    const blocked=block(dish,t,enabled?'餐品恢复，需重新确认':'店主停用餐品');
    b.run("INSERT INTO roeSupply(day,dish,status,supplier,at,statusLabel) VALUES(?,?,'waiting','',?,?)",
      t.slice(0,10),dish,t,enabled?'待售':'已停用');
    return blocked;
  }
  function opt(p,t){
    const dish=requested(p,p.channel===''),{id}=b.member(p.memberId),current=choice(id,dish);
    check(['wechat','sms',''].includes(p.channel),'CHANNEL','请明确选择一个模拟渠道或关闭提醒。');
    check(current.preferenceRevision===p.expectedRevision,'STALE','顾客已更新开售提醒，请重新核对。',409);
    if(current.channel===p.channel)return {dish,message:'偏好未变，未重复记录。',...current};
    b.run('INSERT INTO roeChoices(memberId,dish,channel,at) VALUES(?,?,?,?)',id,dish,p.channel,t);
    const blocked=block(dish,t,p.channel?'顾客已更换渠道':'顾客已退订',id);
    const {label}=b.menuItem(dish,undefined,true);
    return {dish,...choice(id,dish),blocked,message:p.channel?'已选择'+label+'开售提醒，其他提醒不变。':'已退订'+label+'开售提醒，待发任务已拦截。'};
  }
  function dropAll(p,t){
    const m=b.member(p.memberId),seen=p.offeringRevisions;
    const list=b.menuNow().map(({name:dish})=>({dish,...choice(m.id,dish)}));
    const active=list.filter(c=>c.channel);
    const stale=()=>check(false,'STALE','提醒授权已更新，请核对最新状态。',409);
    if(seen!==undefined){
      if(!seen||typeof seen!=='object'||Array.isArray(seen)||list.some(c=>seen[c.dish]!==c.preferenceRevision))stale();
    }else if(active.some(c=>c.dish!==roeDish||p.roeRevision!==c.preferenceRevision))stale();
    if(!active.length)return b.consent(p,t,false);
    if(m.revision!==p.expectedRevision)stale();
    const result=m.channels.length?b.consent(p,t,false):{blocked:0,channels:[],channel:'',revision:m.revision};
    for(const c of active)result.blocked+=opt({memberId:m.id,dish:c.dish,channel:'',expectedRevision:c.preferenceRevision},t).blocked;
    return {...result,message:'已退订全部提醒，含 '+active.length+' 道菜的开售提醒。已拦截 '+result.blocked+' 条。'};
  }
  function validateRequest(p){
    check(typeof p.requestId==='string'&&/^[a-zA-Z0-9_-]{8,64}$/.test(p.requestId),'REQUEST','请核对本次操作编号。');
  }
  function wish(p,t){
    const dish=requested(p),day=t.slice(0,10),id=b.find(p.memberId).id;
    validateRequest(p);
    const prior=b.one('SELECT * FROM roeWishes WHERE requestId=?',p.requestId);
    check(!prior||(prior.memberId===id&&prior.day===day&&prior.dish===dish),'REQUEST_CONFLICT','请重新确认本次询问。',409);
    const saved=b.run('INSERT OR IGNORE INTO roeWishes(day,dish,memberId,requestId,at,availability) VALUES(?,?,?,?,?,?)',day,dish,id,p.requestId,t,supply(day,dish).status).changes;
    return {dish,saved:Boolean(saved),message:saved?'已记为一次想吃，没有下单或订阅。':'今天已记过该餐品，不重复累计。'};
  }
  function checkVersion(p,s){
    check(p.expectedRevision===s.revision,'STALE','供应状态已变化，请按当前状态重新操作。',409);
  }
  function changeSupply(p,t){
    const dish=requested(p),day=t.slice(0,10),current=supply(day,dish),status=p.status;
    const labels={open:'已确认供应',sold:'已售罄',waiting:'已转待售',preorder:'已开启预售',agency:'已转代售'};
    check(typeof status==='string'&&Object.hasOwn(labels,status),'STATUS','请选择有效的供应状态。');
    const presetId=p.presetId??null;
    let statusLabel=statusNames[status],statusNote='';
    if(presetId!==null){
      const preset=Number.isSafeInteger(presetId)&&b.one('SELECT * FROM supplyPresets WHERE id=?',presetId);
      check(preset,'STALE','状态预设已移除，请刷新后重新选择。',409);
      check(preset.status===status,'PRESET_RULE','预设和基础规则不一致，请重新选择。',409);
      statusLabel=preset.label;statusNote=preset.note;
    }
    const supplier=status==='agency'&&typeof p.supplier==='string'?p.supplier.trim():'';
    if(status==='agency')check(/^[\p{L}\p{N} ·、_（）()\-]{1,24}$/u.test(supplier)&&/[\p{L}\p{N}]/u.test(supplier)&&!/\d{7}/.test(supplier),'SUPPLIER','请输入 1 至 24 字的虚构供货方名称，不填联系方式。');
    checkVersion(p,current);
    if(current.status===status&&current.supplier===supplier&&current.presetId===presetId)return {...current,blocked:0,message:'供应状态未变。'};
    const blocked=block(dish,t,sendable(p)?'供应批次已更新':status==='sold'?'店主标记售罄':'店主'+labels[status]);
    b.run('INSERT INTO roeSupply(day,dish,status,supplier,at,presetId,statusLabel,statusNote) VALUES(?,?,?,?,?,?,?,?)',
      day,dish,status,supplier,t,presetId,statusLabel,statusNote);
    const {label}=b.menuItem(dish);
    return {...supply(day,dish),blocked,message:label+(presetId?'已切换为「'+statusLabel+'」':labels[status])+'，拦截 '+blocked+' 条待发提醒。'+(sendable(p)?'须重新生成名单再确认模拟发送。':'')};
  }
  function roster(day,dish){
    return b.all(`SELECT m.id,m.name,c.id AS choice,c.channel,c.at AS changed,j.state,j.batch,
      (SELECT COUNT(*) FROM orders o WHERE o.memberId=m.id AND ${b.bus?'(o.dish=? OR EXISTS (SELECT 1 FROM parts WHERE ticket=o.orderId AND parts.dish=?))':'o.dish=?'} AND o.status='paid' AND o.guest=0) AS purchases,
      EXISTS(SELECT 1 FROM roeWishes w WHERE w.memberId=m.id AND w.day=? AND w.dish=?) AS wished
      FROM members m LEFT JOIN roeChoices c ON c.id=(SELECT max(id) FROM roeChoices WHERE memberId=m.id AND dish=?)
      LEFT JOIN roeJobs j ON j.memberId=m.id AND j.day=? AND j.dish=? AND j.state IN ('queued','sent')
      WHERE m.joined IS NOT NULL ORDER BY m.rowid`,dish,...(b.bus?[dish]:[]),day,dish,dish,day,dish);
  }
  function queue(p,t){
    const dish=requested(p),day=t.slice(0,10),s=supply(day,dish);checkVersion(p,s);
    check(sendable(s),'NO_SUPPLY','店主须先确认当日有售。',409);
    const pending=b.one("SELECT batch,count(*) AS queued FROM roeJobs WHERE day=? AND dish=? AND state='queued' GROUP BY batch",day,dish);
    if(pending)return {dish,...pending,replayed:true,message:'已有待发名单，请复核后再确认。'};
    const eligible=roster(day,dish).filter(m=>m.channel&&!m.state);
    if(!eligible.length)return {dish,batch:null,queued:0,message:'没有可提醒的会员。已发、退订和未授权均排除。'};
    const batch=b.run('INSERT INTO roeBatches(day,dish,revision,at) VALUES(?,?,?,?)',day,dish,s.revision,t).lastInsertRowid;
    for(const m of eligible)b.run("INSERT INTO roeJobs(batch,day,dish,memberId,channel,choice,state,reason,at) VALUES(?,?,?,?,?,?,'queued','等待店主确认',?)",batch,day,dish,m.id,m.channel,m.choice,t);
    return {dish,batch,queued:eligible.length,message:'已选出 '+eligible.length+' 人，请核对名单后确认。'};
  }
  function dispatch(p,t){
    const dish=requested(p),day=t.slice(0,10),s=supply(day,dish);
    const row=b.one('SELECT * FROM roeBatches WHERE batch=? AND dish=?',Number.isSafeInteger(p.batch)?p.batch:0,dish);
    check(row,'UNKNOWN_BATCH','未找到该餐品的这批提醒。',404);
    const pending=b.all("SELECT * FROM roeJobs WHERE batch=? AND dish=? AND state='queued'",p.batch,dish);
    if(!pending.length)return {dish,sent:0,replayed:true,message:'本批已完成或已拦截，没有重复发送。'};
    checkVersion(p,s);
    let sent=0;
    for(const job of pending){
      const c=choice(job.memberId,dish);
      const prior=b.one("SELECT id FROM roeJobs WHERE day=? AND dish=? AND memberId=? AND state='sent'",day,dish,job.memberId);
      const denied=row.day!==day?'已跨日':!sendable(s)||row.revision!==s.revision?'供应状态已变':
        !c.channel||c.channel!==job.channel||c.preferenceRevision!==job.choice?'顾客授权已变':prior?'今日已发':'';
      b.run('UPDATE roeJobs SET state=?,reason=?,at=? WHERE id=?',denied?'blocked':'sent',denied||'供应、授权和去重均通过，仅本机模拟',t,job.id);
      if(!denied)sent++;
    }
    return {dish,sent,blocked:pending.length-sent,message:'本批模拟发送 '+sent+' 条，没有发送真实消息。'};
  }
  const reservationSelect=`SELECT r.id,r.memberId,r.dish,r.day,r.state,r.at,r.orderId,o.status AS orderStatus
    FROM roeReservations r LEFT JOIN orders o ON o.orderId=r.orderId `;
  function reservation(day,dish,id){
    return b.one(reservationSelect+'WHERE r.day=? AND r.dish=? AND r.memberId=? ORDER BY r.id DESC LIMIT 1',day,dish,id)||null;
  }
  function reserve(p,t){
    const dish=requested(p),id=b.find(p.memberId).id,day=t.slice(0,10),s=supply(day,dish);
    validateRequest(p);
    // 同一操作重放即使发生在取消或转单之后，也只返回此前预订的终态，不再生成新预订。
    const prior=b.one(reservationSelect+'JOIN roeReserveRequests x ON x.reservationId=r.id WHERE x.requestId=?',p.requestId);
    if(prior){
      check(prior.memberId===id&&prior.day===day&&prior.dish===dish,'REQUEST_CONFLICT','本次预订操作编号已使用。',409);
      return {dish,reservationId:prior.id,reservation:prior,replayed:true,message:'已处理这次预订，未重复登记。'};
    }
    checkVersion(p,s);
    check(s.status==='preorder','NOT_PREORDER','该餐品目前未开启预售。',409);
    const current=reservation(day,dish,id);
    check(current?.state!=='paid','ALREADY_FULFILLED','今天的预订已转为订单，不能重复预订。',409);
    const duplicate=current?.state==='reserved';
    const reservationId=duplicate?current.id:b.run("INSERT INTO roeReservations(day,dish,memberId,state,at) VALUES(?,?,?,'reserved',?)",day,dish,id,t).lastInsertRowid;
    b.run('INSERT INTO roeReserveRequests(requestId,reservationId) VALUES(?,?)',p.requestId,reservationId);
    const item=b.menuItem(dish);
    return {dish,reservationId,reservation:reservation(day,dish,id),replayed:duplicate,
      message:duplicate?'今天已预订该餐品，未重复登记。':'已预订 1 '+item.unit+item.label+'，未收款、未订阅。今日开售后请自行确认现价结账。'};
  }
  function cancelReserve(p,t){
    const dish=requested(p,true),id=b.find(p.memberId).id,day=t.slice(0,10);
    const r=b.one(reservationSelect+'WHERE r.id=? AND r.memberId=? AND r.day=? AND r.dish=?',Number.isSafeInteger(p.reservationId)?p.reservationId:0,id,day,dish);
    check(r,'NO_RESERVATION','未找到本人当天的这笔预订。',404);
    check(r.state!=='paid','ALREADY_FULFILLED','这笔预订已转订单，请通过原订单处理。',409);
    if(r.state==='cancelled')return {dish,reservation:r,replayed:true,message:'这笔预订已取消。'};
    b.run("UPDATE roeReservations SET state='cancelled' WHERE id=? AND state='reserved'",r.id);
    return {dish,reservation:{...r,state:'cancelled'},message:'已取消预订，没有产生消费。'};
  }
  // 只接收来自 Book.checkout 的 confirmation。店主手工记账即使携带预订编号也无法代替顾客确认。
  function validateSale(day,dish,id,confirmation,expectedRevision){
    const s=supply(day,dish),denied=unavailable[s.status];
    if(denied)check(false,denied[0],b.menuItem(dish).label+denied[1],409);
    if(expectedRevision!==undefined)checkVersion({expectedRevision},s);
    const r=reservation(day,dish,id);
    if(confirmation?.reservationId!==undefined){
      check(sendable(s)&&r?.state==='reserved'&&r.id===confirmation.reservationId,'NO_RESERVATION','预订已取消、已转单或过期，请刷新后核对。',409);
      checkVersion(confirmation,s);
      check(Number.isSafeInteger(confirmation.quotedPrice),'STALE','请核对当前价格再确认预订结账。',409);
    }else{
      check(r?.state!=='reserved','RESERVATION_CONFIRM','已有该餐品待取预订，请由顾客本人核对现价并确认结账。',409);
    }
    return s.supplier;
  }
  function complete(id,orderId){
    const updated=b.run("UPDATE roeReservations SET state='paid',orderId=? WHERE id=? AND state='reserved'",orderId,id).changes;
    check(updated===1,'NO_RESERVATION','本次预订已处理，未重复结账。',409);
  }
  function profile(day,id,dish=roeDish,item){
    return {...supply(day,dish,item),...choice(id,dish),
      reservation:reservation(day,dish,id),
      wished:!!b.one('SELECT id FROM roeWishes WHERE day=? AND dish=? AND memberId=?',day,dish,id),
      receipt:b.one("SELECT channel,at FROM roeJobs WHERE day=? AND dish=? AND memberId=? AND state='sent'",day,dish,id)||null};
  }
  function overview(day,dish=roeDish){
    const jobs=b.all('SELECT j.*,m.name FROM roeJobs j JOIN members m ON m.id=j.memberId WHERE j.day=? AND j.dish=? ORDER BY j.id DESC',day,dish);
    const wishes=b.one("SELECT COUNT(*) AS asks,COUNT(CASE WHEN availability='sold' THEN 1 END) AS afterSold FROM roeWishes WHERE day=? AND dish=?",day,dish);
    const sold=b.bus?b.one(`SELECT COUNT(*) AS n FROM orders o WHERE status='paid' AND substr(time,1,10)=? AND (dish=? OR EXISTS(SELECT 1 FROM parts WHERE ticket=o.orderId AND parts.dish=?))`,day,dish,dish).n:b.one("SELECT COUNT(*) AS n FROM orders WHERE dish=? AND status='paid' AND substr(time,1,10)=?",dish,day).n;
    const reservations=b.all(`SELECT r.id,r.memberId,m.name,r.state,r.at,r.orderId,o.status AS orderStatus
      FROM roeReservations r JOIN members m ON m.id=r.memberId LEFT JOIN orders o ON o.orderId=r.orderId
      WHERE r.day=? AND r.dish=? ORDER BY r.id DESC`,day,dish);
    return {jobs,roster:roster(day,dish),...wishes,sold,reservations,reserved:reservations.filter(r=>r.state==='reserved').length,
      changes:b.all('SELECT status,supplier,at,statusLabel,statusNote,presetId FROM roeSupply WHERE day=? AND dish=? ORDER BY id DESC',day,dish)
        .map(row=>({...row,statusLabel:row.statusLabel||statusNames[row.status]}))};
  }
  function seed(t){
    for(const [id,name] of [['M001','甲 · 南星'],['M002','乙 · 禾苗'],['M003','丙 · 晓月']]){
      b.run('INSERT INTO members(id,name,birthday) VALUES(?,?,?)',id,name,Number(t.slice(5,7)));
      b.join({memberId:id},t);
    }
    opt({memberId:'M001',expectedRevision:0,channel:'wechat'},t);
    const prior=opt({memberId:'M003',expectedRevision:0,channel:'sms'},t);
    opt({memberId:'M003',expectedRevision:prior.preferenceRevision,channel:''},t);
  }
  return {requested,profile,overview,seed,choice,opt,dropAll,wish,queue,dispatch,supply,changeSupply,setAvailability,reserve,cancelReserve,reservation,validateSale,complete};
}
// 这里只做店主试算，既不写订单，也不修改供应或自动发消息。
function plan(p,check){
  const {sold,left,asks,soldAt,weather,similar=sold}=p;
  check([sold,left,asks,similar].every(x=>Number.isSafeInteger(x)&&x>=0&&x<=5000),'COUNT','销量、余量、询问和可比日均须为 0 至 5000 的整数。');
  check(typeof soldAt==='string'&&(!soldAt||/^([01]\d|2[0-3]):[0-5]\d$/.test(soldAt)),'TIME','售罄时间须为时:分。');
  check(!(soldAt&&left),'CONFLICT','有余量时请清空售罄时间。');
  check(['normal','rain','sun'].includes(weather),'WEATHER','请选择天气情形。');
  const base=Math.round((sold*3+similar*2)/5),early=soldAt&&soldAt<'10:00';
  const change=soldAt?Math.min(Math.ceil(base*.15),Math.ceil(asks*(early?.35:.15))):-Math.ceil(left*.5);
  const adjusted=Math.max(0,base+change);
  const factor={normal:1,rain:.9,sun:1.05}[weather];
  const suggested=Math.round(adjusted*factor);
  return {base,change,sold,left,asks,similar,soldAt,weather,factor,suggested,
    basis:'当日销量 '+sold+' × 60% + 相似日均 '+similar+' × 40%，取整得 '+base+' 份。',
    reason:soldAt?soldAt+' 售罄，'+asks+' 次询问按 '+(early?'35%':'15%')+' 向上取整，加量上限为基准的 15% 向上取整。':
    '未售罄，按余量 '+left+' 份的一半向上取整下调，不把询问计成销量。',
    adjustment:'调整后 '+adjusted+' × 天气系数 '+factor+'，四舍五入得 '+suggested+' 份。'};
}
module.exports={roeDish,tables,install,plan,statusNames};
