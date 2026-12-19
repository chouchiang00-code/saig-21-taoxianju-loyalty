'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Book}=require('../business');
const {startPair}=require('../server');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const now=Date.parse('2026-12-18T08:30:00+08:00'),memberId='M001',fish='鱼籽炸酱面',bun='财鱼烧梅';
const sample={label:'桂花米酒',unit:'杯',note:'温饮，小杯',amount:'9.80',expectedRevision:0};
function toolsFor(b){
  const op=(action,p={})=>b.mutate(action,{memberId,...p});
  const read=()=>b.state({memberId});
  const get=dish=>read().offerings[dish];
  const save=(p={})=>op('menuSave',{...sample,...p}).item;
  const toggle=(name,enabled)=>op('menuEnable',{name,enabled,expectedRevision:get(name).menuRevision});
  const supply=(dish,status,args={})=>op('supply',{dish,status,expectedRevision:get(dish).revision,...args});
  const opt=(dish,channel='wechat')=>op('roeOpt',{dish,channel,expectedRevision:get(dish).preferenceRevision});
  const queue=dish=>op('roeQueue',{dish,expectedRevision:get(dish).revision});
  const send=(dish,batch)=>op('roeDispatch',{dish,batch,expectedRevision:get(dish).revision});
  return {b,op,read,get,save,toggle,supply,opt,queue,send};
}
function setup(t){
  let clock=now;const b=new Book(':memory:',true,()=>clock,'fish');t.after(()=>b.close());
  return {...toolsFor(b),nextDay:()=>clock+=86400000};
}
test('自定义菜初始待售，改名、改单位或调价不改变原单、授权、已发次数与其他菜品',t=>{
  const {save,op,get,supply,opt,queue,send,read}=setup(t);
  const item=save(),dish=item.name;
  assert.equal(get(dish).status,'waiting');
  assert.deepEqual([get(dish).label,get(dish).unit,get(dish).price,get(dish).note],['桂花米酒','杯',980,sample.note]);
  const order={dish,mode:'member',orderId:'CUSTOM-A',menuRevision:item.menuRevision,quotedPrice:980};
  assert.throws(()=>op('checkout',order),{code:'WAITING'});
  supply(dish,'open');opt(dish,'sms');assert.equal(send(dish,queue(dish).batch).sent,1);
  const before=get(bun);
  assert.equal(op('checkout',order).paid,980);
  const revised=save({name:dish,label:'桂花甜酒',unit:'壶',amount:'19.60',expectedRevision:item.menuRevision});
  assert.equal(revised.name,dish);assert.equal(get(dish).channel,'sms');assert.equal(queue(dish).queued,0);
  assert.deepEqual(get(bun),before);
  assert.throws(()=>op('checkout',{...order,orderId:'CUSTOM-B',quotedPrice:1960}),{code:'STALE'});
  op('checkout',{...order,orderId:'CUSTOM-B',quotedPrice:1960,menuRevision:revised.menuRevision});
  const final=read();
  assert.deepEqual(final.orders.map(o=>[o.dish,o.label,o.unit,o.paid]),[[dish,'桂花甜酒','壶',1960],[dish,'桂花米酒','杯',980]]);
  assert.equal(final.report.numerator,1);assert.equal(final.report.grossPaid,2940);
  assert.equal(get(dish).roster[0].purchases,2);
  op('refund',{orderId:'CUSTOM-A'});
  assert.equal(get(dish).roster[0].purchases,1);assert.equal(read().report.numerator,0);
});
test('停用拦截该菜待发，禁止新业务，原页面仍可退订及取消预订。恢复回到待售，旧批次不能复活',t=>{
  const {save,op,get,supply,opt,queue,send,toggle,nextDay}=setup(t);
  const dish=save().name;
  supply(dish,'preorder');
  const req={dish,expectedRevision:get(dish).revision,requestId:'pre-2026-01'};
  const {reservationId}=op('reserve',req);
  opt(dish);supply(dish,'open');supply(fish,'open');
  const batch=queue(dish).batch,other=queue(fish).batch,old=get(dish);
  assert.equal(toggle(dish,false).blocked,1);
  assert.deepEqual([get(dish).enabled,get(dish).statusLabel,get(dish).jobs[0].state],[false,'已停用','blocked']);
  for(const [act,p] of [['roeWish',{requestId:'ask-2026-03'}],['roeOpt',{channel:'sms',expectedRevision:old.preferenceRevision}],
      ['supply',{status:'open'}],['reserve',{requestId:'pre-2026-02'}],['roeQueue',{}],['roeDispatch',{batch}],
      ['purchase',{amount:10,orderId:'A-233'}],['checkout',{mode:'member',orderId:'A-333'}]]){
    assert.throws(()=>op(act,{dish,...p}),{code:'DISABLED'});
  }
  assert.equal(send(fish,other).sent,1);
  assert.equal(get(dish).reserved,1);
  op('cancelReserve',{dish,reservationId,menuRevision:old.menuRevision});
  op('roeOpt',{dish,channel:'',expectedRevision:old.preferenceRevision,menuRevision:old.menuRevision});
  assert.equal(get(dish).reserved,0);assert.equal(get(dish).channel,'');
  toggle(dish,true);assert.equal(get(dish).status,'waiting');
  supply(dish,'open');assert.equal(send(dish,batch).sent,0);
  nextDay();assert.equal(get(dish).status,'waiting');
});
test('预订随稳定标识保留，旧版改价与菜单编辑互相防覆盖，转单仅按核对后的现价',t=>{
  const {save,op,get,supply,toggle}=setup(t);
  const dish=bun,old=get(dish);
  supply(dish,'preorder');
  const {reservationId}=op('reserve',{dish,expectedRevision:get(dish).revision,requestId:'retain-0001'});
  const name=save({name:dish,label:'财鱼鲜烧梅',unit:'笼',amount:'16.20',expectedRevision:old.menuRevision});
  assert.throws(()=>op('price',{dish,amount:19,previous:1620,menuRevision:old.menuRevision}),{code:'STALE'});
  op('price',{dish,amount:'17.50',previous:1620,menuRevision:name.menuRevision});
  assert.throws(()=>save({name:dish,expectedRevision:name.menuRevision}),{code:'STALE'});
  assert.throws(()=>op('menuEnable',{name:dish,enabled:false,expectedRevision:name.menuRevision}),{code:'STALE'});
  toggle(dish,false);toggle(dish,true);assert.equal(get(dish).reservation.id,reservationId);
  const {revision}=supply(dish,'open');
  const pay={dish,mode:'member',orderId:'RES-1',expectedRevision:revision,reservationId,menuRevision:get(dish).menuRevision};
  assert.throws(()=>op('checkout',{...pay,quotedPrice:1200}),{code:'STALE'});
  const result=op('checkout',{...pay,quotedPrice:1750});
  assert.deepEqual([result.paid,result.label,result.unit,result.points],[1750,'财鱼鲜烧梅','笼',17]);
  assert.equal(get(fish).price,1800);
});
test('预设跨菜复用，移除不回写已生效状态或旧记录。不同规则及过期预设不可伪造',t=>{
  const {b,op,get,read,supply,queue}=setup(t);
  const {preset}=op('presetSave',{label:'今日首锅',note:'可直接购买',status:'open'});
  const args={presetId:preset.id};
  assert.deepEqual(read().presets.map(x=>x.label),['今日首锅']);
  assert.equal('presets' in b.profile({memberId}),false);
  assert.throws(()=>supply(fish,'preorder',args),{code:'PRESET_RULE'});
  for(const dish of [fish,bun]){
    const s=supply(dish,'open',args);
    assert.deepEqual([s.status,s.statusLabel,s.statusNote,s.presetId],['open','今日首锅','可直接购买',preset.id]);
  }
  const batch=queue(fish).batch,previous=get(fish);
  op('presetRemove',args);assert.deepEqual(read().presets,[]);assert.deepEqual(get(fish),previous);
  assert.throws(()=>op('presetRemove',args),{code:'STALE'});
  assert.throws(()=>supply(bun,'open',args),{code:'STALE'});
  const sold=op('presetSave',{label:'本锅已空',status:'sold'}).preset;
  assert.notEqual(sold.id,preset.id);
  assert.equal(supply(fish,'sold',{presetId:sold.id}).blocked,1);
  assert.equal(get(fish).jobs.find(j=>j.batch===batch).state,'blocked');
  assert.equal(get(bun).statusLabel,preset.label);
  assert.equal(get(fish).changes[1].statusLabel,'今日首锅');
});
test('待售、预售与代售的预设沿用原规则，代售仍须校验并保留供货方',t=>{
  const {op,get,supply}=setup(t),dish=bun,ids={};
  for(const [status,label] of [['waiting','明早现做'],['preorder','10:00 出笼'],['agency','街坊寄卖']]){
    ids[status]=op('presetSave',{status,label}).preset.id;
  }
  supply(dish,'waiting',{presetId:ids.waiting});
  const order={mode:'member',dish,orderId:'CUSTOM-AGENCY'};
  assert.throws(()=>op('checkout',order),{code:'WAITING'});
  supply(dish,'preorder',{presetId:ids.preorder});
  const reserve=op('reserve',{dish,requestId:'pre-custom-01',expectedRevision:get(dish).revision});
  assert.throws(()=>supply(dish,'agency',{presetId:ids.agency}),{code:'SUPPLIER'});
  const s=supply(dish,'agency',{presetId:ids.agency,supplier:'虚构点心坊'});
  const paid=op('checkout',{...order,reservationId:reserve.reservationId,quotedPrice:1200,expectedRevision:s.revision});
  assert.equal(paid.supplier,'虚构点心坊');
  supply(dish,'open');assert.equal(get(dish).presetId,null);
});
test('名称去重、保留键、异常金额与不安全文本校验均不产生半条记录',t=>{
  const {op,save,read}=setup(t);
  const before=read();
  for(const invalid of [{label:fish},{label:'鱼 籽炸酱面'},{label:'   '},{label:'__proto__'},{label:'constructor'},{label:'toString'},
    {label:'＝1+2'},{label:'<script>'},{label:'面'.repeat(25)},{label:{}},{unit:''},{unit:'份'.repeat(7)},
    {note:'说明'.repeat(31)},{note:'电话号码13800000000'},{note:'＜img＞'},{amount:'0'},{amount:['1.00']},{amount:'1.123'},{amount:'-2.50'}]){
    assert.throws(()=>save(invalid),e=>!!e.code&&e.status<500);
  }
  for(const invalid of [{label:'在售'},{label:'已停用'},{label:'已下架'},{label:'明日取',status:'pending'},{label:'明日取',status:'constructor'},{label:'<img>'}])
    assert.throws(()=>op('presetSave',{status:'open',...invalid}));
  assert.deepEqual(read(),before);
  save({label:'ABC 套餐'});assert.throws(()=>save({label:'ａｂｃ套餐'}),{code:'DUPLICATE_LABEL'});
});
test('旧库原单补齐旧名与单位，原价格和供应不丢失，重开保留新菜及已移除预设的应用快照',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'菜品迁移 ')),file=path.join(dir,'legacy.sqlite');
  t.after(()=>{fs.unlinkSync(file);fs.rmdirSync(dir)});
  const legacy=new DatabaseSync(file);
  try{
    legacy.exec(`
      CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      INSERT INTO meta VALUES ('initialised','2026-12-16 06:00:00'),('generation','old-33');
      CREATE TABLE members(id TEXT PRIMARY KEY,name TEXT,birthday INTEGER,joined TEXT,points INTEGER,channel TEXT,revision INTEGER);
      INSERT INTO members VALUES ('M001','示例甲',12,'2026-12-17 06:00:00',26,'',0);
      CREATE TABLE orders(orderId TEXT PRIMARY KEY,memberId TEXT,time TEXT,gross INTEGER,discount INTEGER,paid INTEGER,points INTEGER,coupon TEXT,status TEXT,closedAt TEXT,guest INTEGER,dish TEXT,taste TEXT,supplier TEXT);
      INSERT INTO orders VALUES ('OLD-1','M001','2026-12-18 07:30:00',2600,0,2600,26,NULL,'paid',NULL,0,'鱼籽炸酱面','微辣','示例供货方');
      CREATE TABLE priceList(dish TEXT PRIMARY KEY,price INTEGER NOT NULL,updated TEXT NOT NULL);
      INSERT INTO priceList VALUES ('鱼籽炸酱面',2750,'2026-12-18 07:50:00');
      CREATE TABLE roeSupply(id INTEGER PRIMARY KEY AUTOINCREMENT,day TEXT NOT NULL,dish TEXT NOT NULL,status TEXT NOT NULL,supplier TEXT NOT NULL DEFAULT '',at TEXT NOT NULL);
      INSERT INTO roeSupply VALUES (3,'2026-12-18','鱼籽炸酱面','agency','示例供货方','2026-12-18 06:20:00');
    `);
  }finally{legacy.close()}
  let dish,presetId;
  const book=()=>new Book(file,false,()=>now);
  const first=book();
  try{
    const {read,op,save,get,supply}=toolsFor(first);
    assert.deepEqual([get(fish).statusLabel,get(fish).supplier,get(fish).price],['代售','示例供货方',2750]);
    const old=read().orders[0];
    assert.deepEqual([old.label,old.unit,old.paid,old.supplier],[fish,'份',2600,'示例供货方']);
    save({name:fish,label:'新名鱼籽面',unit:'碗',amount:28});
    dish=save().name;
    presetId=op('presetSave',{status:'open',label:'今早已备好'}).preset.id;
    supply(dish,'open',{presetId});op('presetRemove',{presetId});
  }finally{first.close()}
  const next=book();
  try{
    const {read,get}=toolsFor(next);
    assert.deepEqual([read().orders[0].label,read().orders[0].unit,get(fish).label,get(fish).unit],[fish,'份','新名鱼籽面','碗']);
    assert.deepEqual([get(dish).label,get(dish).statusLabel,get(dish).presetId,read().presets.length],[sample.label,'今早已备好',presetId,0]);
    assert.deepEqual(next.all('PRAGMA foreign_key_check'),[]);
    assert.equal(next.one('PRAGMA integrity_check').integrity_check,'ok');
  }finally{next.close()}
});
test('HTTP 顾客拒绝四项维护操作，十次并发新建和编辑各成功一次，重置与跨账本隔离',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'菜单并发 ')),app=await startPair({dir,clock:()=>now});
  t.after(async()=>{await app.close();for(const f of ['demo.sqlite','practice.sqlite'])fs.unlinkSync(path.join(dir,f));fs.rmdirSync(dir)});
  const c='http://127.0.0.1:'+app.customerPort+'/api/',o='http://127.0.0.1:'+app.ownerPort+'/api/';
  const get=async(port=o,space='fish')=>(await fetch(port+'state?space='+space+'&memberId=M001')).json();
  const generation=(await get()).generation;
  const post=async(url,p={})=>(await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({space:'fish',memberId,generation,...p})})).json();
  for(const op of ['menuSave','menuEnable','presetSave','presetRemove']){
    assert.equal((await post(c+op)).code,'ROLE');
    assert.equal((await post(o+op,{generation:''})).code,'STALE');
  }
  const repeated=await Promise.all(Array.from({length:10},()=>post(o+'menuSave',sample)));
  assert.equal(repeated.filter(x=>x.ok).length,1);assert.equal(repeated.filter(x=>x.code==='DUPLICATE_LABEL').length,9);
  const {name,menuRevision}=repeated.find(x=>x.ok).item;
  const changes=await Promise.all(Array.from({length:10},(_,i)=>post(o+'menuSave',{...sample,name,expectedRevision:menuRevision,amount:10+i})));
  assert.equal(changes.filter(x=>x.ok).length,1);assert.equal(changes.filter(x=>x.code==='STALE').length,9);
  const preset=(await post(o+'presetSave',{status:'open',label:'新到食材'})).preset;
  const status=(await get()).offerings[name];
  assert.equal((await post(o+'supply',{dish:name,status:'open',presetId:preset.id,expectedRevision:status.revision})).ok,true);
  const customer=await get(c);
  assert.equal(customer.offerings[name].statusLabel,preset.label);
  assert.equal(customer.presets,undefined);assert.equal(customer.menu.length,3);
  const other=await get(o,'demo');assert.equal(other.offerings[name],undefined);assert.equal(other.presets.length,0);
  const beforeReset=other.generation;
  assert.equal((await post(o+'reset',{confirm:true})).ok,true);
  const fresh=await get();
  assert.equal(fresh.offerings[name],undefined);assert.equal(fresh.presets.length,0);assert.equal(fresh.menu.length,2);
  assert.equal((await post(o+'menuSave',sample)).code,'STALE');
  assert.equal((await get(o,'demo')).generation,beforeReset);
});
