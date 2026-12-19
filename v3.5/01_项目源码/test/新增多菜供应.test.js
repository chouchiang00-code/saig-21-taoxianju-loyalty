'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Book}=require('../business');
const {startPair}=require('../server');
const fish='鱼籽炸酱面',bun='财鱼烧梅',memberId='M001';
const morning=Date.parse('2026-12-18T08:55:00+08:00');
function fixture(t,space='fish'){
  let now=morning;
  const b=new Book(':memory:',true,()=>now,space);t.after(()=>b.close());
  const op=(act,p={})=>b.mutate(act,{memberId,...p});
  const state=()=>b.state({memberId});
  const read=dish=>state().offerings[dish];
  const change=(dish,status,supplier)=>op('supply',{dish,status,supplier,expectedRevision:read(dish).revision});
  const queue=dish=>op('roeQueue',{dish,expectedRevision:read(dish).revision});
  const dispatch=(dish,batch)=>op('roeDispatch',{dish,batch,expectedRevision:read(dish).revision});
  const reserve=(requestId,id=memberId,dish=bun)=>op('reserve',{memberId:id,requestId,dish,expectedRevision:read(dish).revision});
  const choices=()=>Object.fromEntries(Object.entries(state().offerings).map(([d,item])=>[d,item.preferenceRevision]));
  return {b,op,state,read,change,queue,dispatch,reserve,choices,tomorrow:()=>now+=86400000};
}
test('六道菜各自维护供应、授权、意向、队列、发出次数与成交，旧请求默认鱼籽面',t=>{
  const {state,change,b,op,queue,dispatch,read}=fixture(t,true);
  const menu=state().menu;assert.equal(menu.length,6);assert.deepEqual(Object.keys(state().offerings),menu.map(m=>m.name));
  const jobs=[];
  menu.forEach(({name:dish},i)=>{
    assert.equal(read(dish).status,'pending');
    change(dish,'open');
    op('roeOpt',{dish,channel:i%2?'sms':'wechat',expectedRevision:0});
    op('roeWish',{dish,requestId:'wish-all-'+i});
    jobs.push(queue(dish).batch);
    assert.equal(queue(dish).batch,jobs[i]);
  });
  const next=menu[1].name;
  assert.throws(()=>dispatch(next,jobs[0]),{code:'UNKNOWN_BATCH'});
  assert.equal(change(next,'sold').blocked,1);
  assert.equal(dispatch(next,jobs[1]).sent,0);
  assert.equal(op('roeDispatch',{batch:jobs[0],expectedRevision:state().roe.revision}).sent,1);
  change(next,'open');jobs[1]=queue(next).batch;
  menu.forEach(({name:dish},i)=>{
    if(i)assert.equal(dispatch(dish,jobs[i]).sent,1);
    assert.equal(queue(dish).queued,0);
    const before=read(dish).sold;
    op('checkout',{dish,mode:'member',orderId:'DISH-'+i});
    assert.equal(read(dish).sold,before+1);assert.equal(read(dish).asks,1);
    const customer=b.profile({memberId}).offerings[dish];
    assert.equal(customer.receipt.channel,i%2?'sms':'wechat');
    for(const field of ['jobs','roster','reservations','reserved','sold','changes'])assert.equal(Object.hasOwn(customer,field),false);
  });
  assert.deepEqual(state().roe,read(fish));
  assert.throws(()=>op('supply',{dish:bun,status:'preorder',expectedRevision:0}),{code:'DISH'});
  assert.throws(()=>op('roeOpt',{dish:null,channel:'sms',expectedRevision:0}),{code:'DISH'});
});
test('待售、预售、售罄只拦截选中的菜，仍可订阅。顾客与店主不能绕开供应限制',t=>{
  const {op,change,read,queue,dispatch}=fixture(t);
  change(fish,'open');const target=queue(fish);
  change(bun,'waiting');op('roeOpt',{dish:bun,channel:'sms',expectedRevision:0});
  for(const [status,code] of [['waiting','WAITING'],['preorder','PREORDER_ONLY'],['sold','SOLD_OUT']]){
    change(bun,'open');const job=queue(bun);
    assert.equal(change(bun,status).blocked,1);
    assert.equal(dispatch(bun,job.batch).sent,0);
    assert.equal(read(fish).jobs[0].state,'queued');
    assert.throws(()=>queue(bun),{code:'NO_SUPPLY'});
    assert.throws(()=>op('checkout',{dish:bun,mode:'member',orderId:'X-201'}),{code});
    assert.throws(()=>op('purchase',{dish:bun,amount:12,orderId:'X-202'}),{code});
    if(status!=='preorder')assert.throws(()=>op('reserve',{dish:bun,expectedRevision:read(bun).revision,requestId:'reserve-X1'}),{code:'NOT_PREORDER'});
  }
  assert.equal(dispatch(fish,target.batch).sent,1);
  assert.equal(read(bun).sold,0);
});
test('全部退订核验每种授权版本，旧页面原子拒绝，单项退订保留其他待发和预订',t=>{
  const {state,op,read,change,queue,choices,reserve}=fixture(t);
  op('subscribe',{channel:'wechat',consent:true,expectedRevision:0});
  op('queue',{channel:'wechat',requestId:'ordinary-001'});
  change(fish,'open');queue(fish);
  const old=choices();
  change(bun,'preorder');reserve('different-01');
  op('roeOpt',{dish:bun,channel:'sms',expectedRevision:0});
  change(bun,'open');queue(bun);
  for(const req of [{offeringRevisions:old},{roeRevision:read(fish).preferenceRevision},{offeringRevisions:choices(),expectedRevision:0}]){
    assert.throws(()=>op('unsubscribe',{expectedRevision:1,...req}),{code:'STALE'});
    assert.deepEqual([state().messages[0].state,read(fish).jobs[0].state,read(bun).jobs[0].state],['queued','queued','queued']);
  }
  op('roeOpt',{dish:bun,channel:'',expectedRevision:read(bun).preferenceRevision});
  assert.deepEqual([read(fish).jobs[0].state,read(bun).jobs[0].state],['queued','blocked']);
  op('roeOpt',{dish:bun,channel:'wechat',expectedRevision:read(bun).preferenceRevision});queue(bun);
  const result=op('unsubscribe',{expectedRevision:1,offeringRevisions:choices()});
  assert.equal(result.blocked,3);assert.deepEqual(state().member.channels,[]);
  assert.equal(read(fish).channel,'');assert.equal(read(bun).channel,'');
  assert.equal(read(bun).reserved,1);
});
test('散客预订、重放、跨人取消、重复取消、重订和跨日失效均独立，不生成消费或订阅',t=>{
  const {reserve,op,b,change,read,state,tomorrow}=fixture(t);
  change(bun,'preorder');change(fish,'preorder');
  const guest='G001',first=reserve('pr-first-01',guest),id=first.reservationId;
  assert.equal(reserve('pr-first-01',guest).reservationId,id);
  assert.equal(reserve('pr-first-02',guest).reservationId,id);
  assert.equal(read(bun).reserved,1);
  assert.equal(read(bun).reservations[0].memberId,guest);
  assert.equal(read(bun).reservation,null);
  assert.equal(b.profile({memberId:guest}).offerings[bun].reservation.id,id);
  assert.throws(()=>reserve('pr-first-01',memberId),{code:'REQUEST_CONFLICT'});
  assert.throws(()=>op('cancelReserve',{dish:bun,reservationId:id}),{code:'NO_RESERVATION'});
  const req={memberId:guest,dish:bun,reservationId:id};
  op('cancelReserve',req);
  assert.equal(op('cancelReserve',req).replayed,true);
  assert.equal(reserve('pr-first-02',guest).reservation.state,'cancelled');
  assert.equal(read(bun).reserved,0);
  const again=reserve('pr-first-03',guest);assert.notEqual(again.reservationId,id);
  op('cancelReserve',req);assert.equal(read(bun).reserved,1);
  reserve('pr-second-01',guest,fish);
  assert.equal(read(fish).reserved,1);
  const g=b.profile({memberId:guest});
  assert.deepEqual([g.member.joined,g.member.points,g.orders.length,g.ledger.length,g.coupons.length,g.offerings[bun].channel],[null,0,0,0,0,'']);
  assert.deepEqual([read(bun).asks,read(bun).sold,state().report.denominator],[0,0,0]);
  tomorrow();assert.equal(read(bun).reserved,0);assert.equal(read(bun).status,'pending');
  assert.throws(()=>op('checkout',{...req,reservationId:again.reservationId,mode:'guest',orderId:'G-123',quotedPrice:1200,expectedRevision:0}),{code:'NO_RESERVATION'});
  assert.throws(()=>op('cancelReserve',{...req,reservationId:again.reservationId}),{code:'NO_RESERVATION'});
});
test('仅顾客核对当前版本与价格可转单，阻止收银代确认和旧页面重复，退款保留关联',t=>{
  const {op,state,read,change,reserve}=fixture(t);
  change(bun,'preorder');const {reservationId}=reserve('reg-price-01');
  const data={dish:bun,orderId:'M-300',mode:'member',reservationId,quotedPrice:1200};
  const open=change(bun,'open');
  const manual={dish:bun,amount:12,orderId:'M-301',reservationSeen:reservationId,reservationState:'reserved'};
  assert.throws(()=>op('purchase',manual),{code:'RESERVATION_CONFIRM'});
  assert.throws(()=>op('purchase',{...manual,reservationId}),{code:'RESERVATION_CONFIRM'});
  assert.throws(()=>op('checkout',{...data,reservationId:undefined}),{code:'RESERVATION_CONFIRM'});
  assert.throws(()=>op('checkout',data),{code:'STALE'});
  assert.throws(()=>op('checkout',{...data,expectedRevision:open.revision,quotedPrice:undefined}),{code:'STALE'});
  op('price',{dish:bun,previous:1200,amount:'13.80'});
  assert.throws(()=>op('checkout',{...data,expectedRevision:open.revision}),{code:'STALE'});
  change(bun,'sold');assert.equal(read(bun).reserved,1);
  const latest=change(bun,'open');
  assert.throws(()=>op('checkout',{...data,quotedPrice:1380,expectedRevision:open.revision}),{code:'STALE'});
  const confirm={...data,quotedPrice:1380,expectedRevision:latest.revision};
  assert.equal(op('checkout',confirm).paid,1380);
  assert.throws(()=>op('purchase',manual),{code:'STALE'});
  assert.throws(()=>op('checkout',{...confirm,orderId:'M-302'}),{code:'NO_RESERVATION'});
  assert.throws(()=>op('cancelReserve',{dish:bun,reservationId}),{code:'ALREADY_FULFILLED'});
  assert.deepEqual([read(bun).reserved,read(bun).sold,state().member.points,state().report.denominator],[0,1,13,1]);
  op('refund',{orderId:data.orderId});
  assert.deepEqual([read(bun).reservation.orderStatus,read(bun).sold,state().member.points,state().report.denominator],['refunded',0,0,0]);
  change(bun,'preorder');assert.throws(()=>reserve('reg-price-02'),{code:'ALREADY_FULFILLED'});
});
test('代售须有供货方，更换即撤销旧批次，按成交时供货方出单，历史不受后续切换影响',t=>{
  const {state,op,read,queue,dispatch,change}=fixture(t);
  for(const x of ['',null,'<脚本>','一'.repeat(25),'13800000000'])assert.throws(()=>change(fish,'agency',x),{code:'SUPPLIER'});
  const a=change(fish,'agency','虚构供应甲');const j=queue(fish);
  assert.equal(change(fish,'agency','虚构供应乙').blocked,1);
  assert.equal(dispatch(fish,j.batch).sent,0);
  assert.equal(dispatch(fish,queue(fish).batch).sent,1);
  assert.throws(()=>op('checkout',{dish:fish,orderId:'A-1',mode:'member',expectedRevision:a.revision}),{code:'STALE'});
  const sale=op('checkout',{dish:fish,orderId:'A-1',mode:'member',supplier:'虚构供应丙'});
  assert.equal(sale.supplier,'虚构供应乙');
  change(fish,'open');assert.equal(read(fish).supplier,'');
  assert.equal(op('purchase',{dish:fish,amount:18,orderId:'A-2',supplier:'虚构供应甲'}).supplier,'');
  assert.equal(state().orders.find(o=>o.orderId==='A-1').supplier,'虚构供应乙');
  assert.equal(state().report.details[0].orders.find(o=>o.orderId==='A-1').supplier,'虚构供应乙');
});
test('3.2 单菜库首次升级保留旧任务、授权和想吃，重新打开不重复迁移，支持同人同日多菜',t=>{
  const {DatabaseSync}=require('node:sqlite');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'旧库迁移 ')),file=path.join(dir,'legacy.sqlite');
  t.after(()=>{fs.unlinkSync(file);fs.rmdirSync(dir)});
  const db=new DatabaseSync(file);
  try{
    db.exec(`
      CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      INSERT INTO meta VALUES ('initialised','2026-12-17 06:00:00'),('generation','legacy');
      CREATE TABLE members(id TEXT PRIMARY KEY,name TEXT,birthday INTEGER,joined TEXT,points INTEGER,channel TEXT,revision INTEGER);
      INSERT INTO members VALUES ('M001','样本甲',12,'2026-12-17 06:00:00',26,'',0);
      CREATE TABLE orders(orderId TEXT PRIMARY KEY,memberId TEXT,time TEXT,gross INTEGER,discount INTEGER,paid INTEGER,points INTEGER,coupon TEXT,status TEXT,closedAt TEXT,guest INTEGER,dish TEXT,taste TEXT);
      INSERT INTO orders VALUES ('LEG-01','M001','2026-12-18 07:30:00',2600,0,2600,26,NULL,'paid',NULL,0,'鱼籽炸酱面','原味');
      CREATE TABLE roeSupply(id INTEGER PRIMARY KEY AUTOINCREMENT,day TEXT NOT NULL,status TEXT NOT NULL,at TEXT NOT NULL);
      CREATE TABLE roeChoices(id INTEGER PRIMARY KEY AUTOINCREMENT,memberId TEXT REFERENCES members(id),channel TEXT,at TEXT NOT NULL);
      CREATE TABLE roeWishes(id INTEGER PRIMARY KEY,day TEXT NOT NULL,memberId TEXT REFERENCES members(id),requestId TEXT UNIQUE,at TEXT NOT NULL,availability TEXT NOT NULL,UNIQUE(day,memberId));
      CREATE TABLE roeBatches(batch INTEGER PRIMARY KEY AUTOINCREMENT,day TEXT,revision INTEGER,at TEXT);
      CREATE TABLE roeJobs(id INTEGER PRIMARY KEY,batch INTEGER REFERENCES roeBatches(batch),day TEXT,memberId TEXT REFERENCES members(id),channel TEXT,choice INTEGER,state TEXT,reason TEXT,at TEXT,UNIQUE(batch,memberId));
      CREATE UNIQUE INDEX roeOncePerDay ON roeJobs(day,memberId) WHERE state='sent';
      CREATE UNIQUE INDEX roeOnePending ON roeJobs(day,memberId) WHERE state='queued';
      INSERT INTO roeSupply VALUES (8,'2026-12-18','open','2026-12-18 07:30:00');
      INSERT INTO roeChoices VALUES (6,'M001','wechat','2026-12-18 07:31:00');
      INSERT INTO roeWishes VALUES (1,'2026-12-18','M001','request-v32','2026-12-18 07:32:00','open');
      INSERT INTO roeBatches VALUES (7,'2026-12-18',8,'2026-12-18 07:32:01');
      INSERT INTO roeJobs VALUES (1,7,'2026-12-18','M001','wechat',6,'queued','待发','2026-12-18 07:32:01');
    `);
  }finally{db.close()}
  const dish='招牌热干面',read=b=>b.state({memberId});
  let book=new Book(file,false,()=>morning);
  try{
    const legacy=read(book);
    assert.deepEqual([legacy.generation,legacy.roe.revision,legacy.roe.preferenceRevision,legacy.roe.jobs[0].batch,legacy.roe.asks,legacy.orders[0].supplier,legacy.member.points],['legacy',8,6,7,1,'',26]);
    assert.equal(legacy.offerings[dish].channel,'');
    const {revision}=book.mutate('supply',{dish,status:'open',expectedRevision:0});
    book.mutate('roeOpt',{dish,memberId,channel:'sms',expectedRevision:0});
    book.mutate('roeWish',{dish,memberId,requestId:'request-v33'});
    const {batch}=book.mutate('roeQueue',{dish,expectedRevision:revision});
    assert.ok(batch>7);
    assert.equal(book.mutate('roeDispatch',{batch:7,expectedRevision:8}).sent,1);
    assert.equal(book.mutate('roeDispatch',{dish,batch,expectedRevision:revision}).sent,1);
  }finally{book.close()}
  book=new Book(file,false,()=>morning);
  try{
    const next=read(book);
    assert.deepEqual([next.roe.asks,next.offerings[dish].asks,next.roe.receipt.channel,next.offerings[dish].receipt.channel],[1,1,'wechat','sms']);
    assert.deepEqual(book.all('PRAGMA foreign_key_check'),[]);
    assert.equal(book.one('PRAGMA integrity_check').integrity_check,'ok');
  }finally{book.close()}
});
test('HTTP 10 次并发预订合为一份，10 个单号同时转单仅一笔成功，跨端和过期页面均拒绝',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'自愿预订 ')),app=await startPair({dir,clock:()=>morning});
  t.after(async()=>{await app.close();for(const f of ['demo.sqlite','practice.sqlite'])fs.unlinkSync(path.join(dir,f));fs.rmdirSync(dir)});
  const c='http://127.0.0.1:'+app.customerPort+'/api/',o='http://127.0.0.1:'+app.ownerPort+'/api/';
  const get=async()=>(await fetch(o+'state?space=fish&memberId=M001')).json(),generation=(await get()).generation;
  const post=async(url,p={})=>(await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({space:'fish',generation,memberId,dish:bun,...p})})).json();
  for(const target of [o+'reserve',o+'cancelReserve',c+'supply'])assert.equal((await post(target)).code,'ROLE');
  const start=await post(o+'supply',{status:'preorder',expectedRevision:0});
  const rows=await Promise.all(Array.from({length:10},(_,i)=>post(c+'reserve',{expectedRevision:start.revision,requestId:'concurrent-'+i})));
  const reservationId=rows[0].reservationId;
  assert.ok(reservationId);assert.ok(rows.every(r=>r.ok&&r.reservationId===reservationId));
  const waiting=await get();assert.equal(waiting.offerings[bun].reserved,1);assert.equal(waiting.orders.length,0);
  const open=await post(o+'supply',{status:'agency',supplier:'东街示例',expectedRevision:start.revision});
  const pay={mode:'member',reservationId,quotedPrice:1200,expectedRevision:open.revision};
  assert.equal((await post(c+'checkout',{...pay,orderId:'MISSING',generation:null})).code,'STALE');
  const result=await Promise.all(Array.from({length:10},(_,i)=>post(c+'checkout',{...pay,orderId:'PICK-'+i})));
  assert.equal(result.filter(r=>r.ok).length,1);
  assert.equal(result.filter(r=>r.code==='NO_RESERVATION').length,9);
  const paid=await get();assert.deepEqual([paid.orders.length,paid.orders[0].supplier,paid.member.points,paid.offerings[bun].reserved,paid.ledger.length],[1,'东街示例',12,0,1]);
  assert.equal((await post(o+'reset',{confirm:true})).ok,true);
  assert.equal((await post(c+'reserve',{requestId:'late-reserve',expectedRevision:start.revision})).code,'STALE');
  const fresh=await get();assert.deepEqual([fresh.offerings[bun].status,fresh.offerings[bun].reservations.length,fresh.orders.length],['pending',0,0]);
});
