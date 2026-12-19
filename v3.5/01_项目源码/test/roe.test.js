'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Book}=require('../business');
const {startPair}=require('../server');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const memberId='M001',dish='鱼籽炸酱面';
function create(t){
  let now=Date.parse('2026-12-18T08:55:00+08:00');
  const b=new Book(':memory:',true,()=>now,'fish');t.after(()=>b.close());
  return {b,day:()=>now+=86400000,read:()=>b.state({memberId}),op:(name,p)=>b.mutate(name,{memberId,...p})};
}
test('开售单独授权，普通同意和历史撤回均不入选，换渠道立即撤销旧任务',t=>{
  const {read,op}=create(t);
  op('subscribe',{memberId:'M002',channel:'wechat',expectedRevision:0,consent:true});
  const supply=op('supply',{status:'open',expectedRevision:0});
  const req={expectedRevision:supply.revision};
  const q=op('roeQueue',req);assert.equal(q.queued,1);assert.equal(read().roe.jobs[0].memberId,memberId);
  const prior=read().roe.preferenceRevision;
  assert.equal(op('roeOpt',{channel:'sms',expectedRevision:prior}).blocked,1);
  assert.throws(()=>op('roeOpt',{channel:'wechat',expectedRevision:prior}),{code:'STALE'});
  assert.equal(op('roeDispatch',{...req,batch:q.batch}).sent,0);
  const again=op('roeQueue',req);assert.notEqual(again.batch,q.batch);
  assert.equal(read().roe.jobs[0].channel,'sms');assert.equal(op('roeDispatch',{...req,batch:again.batch}).sent,1);
  assert.equal(op('roeQueue',req).queued,0);
});
test('跨日回到待确认，旧批次失效，重新供应后必须由店主重新确认',t=>{
  const {read,op,day}=create(t);
  const supply=op('supply',{status:'open',expectedRevision:0}),req={expectedRevision:supply.revision};
  const q=op('roeQueue',req);day();
  assert.equal(read().roe.status,'pending');
  assert.throws(()=>op('roeDispatch',{...req,batch:q.batch}),{code:'STALE'});
  const s2=op('supply',{status:'open',expectedRevision:0});
  assert.equal(op('roeDispatch',{batch:q.batch,expectedRevision:s2.revision}).sent,0);
  const pending=op('roeQueue',{expectedRevision:s2.revision});assert.equal(pending.queued,1);
  assert.equal(read().roe.receipt,null);assert.equal(op('roeDispatch',{batch:pending.batch,expectedRevision:s2.revision}).sent,1);
});
test('询问独立，散客与会员按编号去重，全退只撤成交。烧梅不误计鱼籽面',t=>{
  const {read,op}=create(t);
  const id='wish-once-321';
  assert.equal(op('roeWish',{requestId:id}).saved,true);assert.equal(op('roeWish',{requestId:'wish-once-322'}).saved,false);
  assert.throws(()=>op('roeWish',{requestId:id,memberId:'G001'}),{code:'REQUEST_CONFLICT'});
  assert.equal(op('roeWish',{requestId:'wish-guest',memberId:'G001'}).saved,true);
  const counts=()=>{const {roe,report}=read();return [roe.asks,roe.sold,roe.roster[0].purchases,report.numerator,report.denominator];};
  assert.deepEqual(counts(),[2,0,0,0,0]);
  assert.equal(op('checkout',{memberId:'G001',mode:'guest',dish,orderId:'G-102'}).paid,1800);
  assert.deepEqual(counts(),[2,1,0,0,0]);
  op('checkout',{mode:'member',dish,orderId:'M-101'});
  assert.equal(op('checkout',{mode:'member',dish:'财鱼烧梅',orderId:'M-102'}).paid,1200);
  assert.deepEqual(counts(),[2,2,1,1,1]);
  op('refund',{orderId:'M-101'});assert.deepEqual(counts(),[2,1,0,0,1]);
  const g=read().generation;op('reset',{confirm:true});assert.deepEqual(counts(),[0,0,0,0,0]);
  assert.throws(()=>op('roeWish',{generation:g,requestId:'wish-guest'}),{code:'STALE'});
});
test('试算可复算，销量与询问分开，余料与天气可改，不污染营业记录',t=>{
  const {read,op}=create(t),before=read();
  const plan=overrides=>op('roePlan',{sold:30,similar:30,left:0,asks:6,soldAt:'09:00',weather:'normal',...overrides});
  assert.deepEqual([{}, {soldAt:'',left:5,asks:0},{weather:'rain'},{weather:'sun'},{soldAt:'10:00'},{asks:1000}].map(p=>plan(p).suggested),[33,27,30,35,31,35]);
  for(const bad of [{left:1},{asks:-1},{sold:0.5},{weather:'wind'},{soldAt:'25:00'},{similar:'30'}])assert.throws(()=>plan(bad));
  assert.deepEqual(read(),before);
});
test('HTTP 禁止跨端代授权、操作供应及试算，10 次并发确认只有一次模拟送达',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'开售并发 ')),app=await startPair({dir});
  t.after(async()=>{await app.close(); for(const f of ['demo.sqlite','practice.sqlite'])fs.unlinkSync(path.join(dir,f));fs.rmdirSync(dir)});
  const c='http://127.0.0.1:'+app.customerPort+'/api/',o='http://127.0.0.1:'+app.ownerPort+'/api/';
  const get=async()=>(await fetch(o+'state?space=fish&memberId=M001')).json(),generation=(await get()).generation;
  const post=async(url,p={})=>(await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({memberId,space:'fish',generation,...p})})).json();
  for(const url of [o+'roeOpt',o+'roeWish',c+'roePlan',c+'roeQueue',c+'supply',c+'roeDispatch'])assert.equal((await post(url)).code,'ROLE');
  const {revision:expectedRevision}=await post(o+'supply',{status:'open',expectedRevision:0});
  const {batch}=await post(o+'roeQueue',{expectedRevision});
  const run=await Promise.all(Array.from({length:10},()=>post(o+'roeDispatch',{expectedRevision,batch})));
  assert.equal(run.reduce((n,j)=>n+j.sent,0),1);assert.equal(run.filter(j=>j.replayed).length,9);
  assert.deepEqual((await get()).roe.jobs.map(r=>[r.memberId,r.state]),[[memberId,'sent']]);
});
