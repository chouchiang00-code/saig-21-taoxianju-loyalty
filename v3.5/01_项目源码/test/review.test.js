'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Book}=require('../business');
const {startPair}=require('../server');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const open=(t,mini=false)=>{
  const b=new Book(':memory:',mini,Date.now,mini);t.after(()=>b.close());return b;
};
const memberId='G001', ch={memberId,channel:'wechat',consent:true,expectedRevision:0};
test('订阅重试不可覆盖退订，旧队列不复活，复订须基于最新授权版本',t=>{
  const b=open(t);b.mutate('join',{memberId});b.mutate('subscribe',ch);
  const req={...ch,requestId:'job-simple'};
  const job=b.mutate('queue',req).job;
  assert.equal(b.mutate('queue',req).job,job);
  assert.equal(b.state().messages.length,1);
  assert.equal(b.mutate('unsubscribe',{memberId}).blocked,1);
  assert.throws(()=>b.mutate('subscribe',ch),{code:'STALE'});
  assert.equal(b.mutate('send',{...ch,requestId:'job-direct'}).state,'blocked');
  b.mutate('subscribe',{...ch,expectedRevision:2});
  assert.equal(b.mutate('queue',req).state,'blocked');
  assert.equal(b.mutate('dispatch',{memberId,job}).state,'blocked');
  assert.equal(b.state().messages.length,2);
});
test('三人真实分组、全退、恢复、空周期和新订单',t=>{
  const b=open(t,true), s=()=>b.state().report;
  const check=(n,d,rate,total)=>assert.deepEqual([s().numerator,s().denominator,s().rate,s().grossPaid],[n,d,rate,total]);
  check(1,3,33.33,9600);
  b.mutate('refund',{memberId:'M001',orderId:'A-102'});
  check(0,3,0,7400);
  assert.equal(s().excluded[0].orderId,'A-102');
  assert.equal(b.state({memberId:'M001'}).member.points,26);
  assert.equal(b.report('2024-02-20','2024-02-20').rate,null);
  b.mutate('purchase',{memberId:'M002',orderId:'B-222',amount:'22.17'});check(1,3,33.33,9617);
  b.mutate('reset',{confirm:true});check(1,3,33.33,9600);
});
test('调价后拒绝旧报价，已成交的订单、积分和其他账本均保持原值',t=>{
  const b=open(t,true),other=open(t);
  const dish='鱼籽炸酱面';
  b.mutate('price',{dish,amount:'28.12',previous:2600});
  assert.throws(()=>b.mutate('price',{dish,amount:'15.50',previous:2600}),{code:'STALE'});
  const ord={memberId,mode:'join',dish,orderId:'NEW-1'};
  assert.throws(()=>b.mutate('checkout',{...ord,quotedPrice:2600}),{code:'STALE'});
  assert.equal(b.state().member.joined,null);
  assert.equal(b.state().report.grossPaid,9600);
  assert.equal(other.state().menu[0].price,2600);
  assert.equal(b.mutate('checkout',{...ord,quotedPrice:2812}).points,28);
  assert.equal(b.state().report.grossPaid,12412);
  b.mutate('reset',{confirm:true});assert.equal(b.state().menu[0].price,2600);
});
test('真实 HTTP 两端与三账本隔离，旧授权重放、并发同一提醒、跨渠道操作号冲突',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'三账本抽测 '));
  const pair=await startPair({dir});
  t.after(async()=>{await pair.close();for(const f of ['demo.sqlite','practice.sqlite'])fs.unlinkSync(path.join(dir,f));fs.rmdirSync(dir)});
  const c='http://127.0.0.1:'+pair.customerPort+'/api/',o='http://127.0.0.1:'+pair.ownerPort+'/api/';
  const get=async(space='mini')=>(await fetch(o+'state?space='+space+'&memberId=M001')).json();
  const generation=(await get()).generation;
  const post=async(url,body={})=>(await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({space:'mini',generation,memberId:'M001',channel:'sms',...body})})).json();
  assert.equal((await post(c+'price')).code,'ROLE');
  assert.equal((await post(c+'subscribe',{consent:true})).code,'STALE');
  const sub={consent:true,expectedRevision:0};
  assert.equal((await post(c+'subscribe',sub)).ok,true);
  const req={requestId:'review-2026'};
  const jobs=await Promise.all(Array.from({length:11},()=>post(o+'queue',req)));
  assert.equal(jobs.filter(x=>x.replayed===true).length,10);
  assert.equal((await post(o+'queue',{...req,channel:'wechat'})).code,'REQUEST_CONFLICT');
  assert.equal((await post(o+'send',req)).code,'REQUEST_CONFLICT');
  assert.equal((await post(c+'unsubscribe',{expectedRevision:1})).blocked,1);
  assert.equal((await post(c+'subscribe',sub)).code,'STALE');
  assert.equal((await post(c+'subscribe',{...sub,expectedRevision:2})).ok,true);
  assert.equal((await post(c+'unsubscribe',{expectedRevision:1})).code,'STALE');
  assert.deepEqual((await get()).member.channels,['sms']);
  assert.equal((await post(o+'dispatch',{job:jobs[0].job})).state,'blocked');
  assert.equal((await get()).messages.length,1);
  assert.equal((await get('demo')).report.rate,40);
  assert.equal((await post(o+'reset',{confirm:true})).ok,true);
  assert.equal((await post(o+'queue',req)).code,'STALE');
  assert.equal((await get()).messages.length,0);
});
test('跨单号争用同一生日券，退款后仅可重新使用一次',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'核销抽测 '));
  const pair=await startPair({dir});
  t.after(async()=>{await pair.close();for(const f of ['demo.sqlite','practice.sqlite'])fs.unlinkSync(path.join(dir,f));fs.rmdirSync(dir)});
  const o='http://127.0.0.1:'+pair.ownerPort+'/api/';
  const read=async()=>(await fetch(o+'state?space=mini&memberId=M003')).json();
  const {coupons,generation}=await read();
  const post=async(op,p)=>(await fetch(o+op,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({memberId:'M003',space:'mini',generation,...p})})).json();
  for(const suffix of ['X','Y']){
    const attempts=await Promise.all(Array.from({length:9},(_,i)=>post('purchase',{orderId:suffix+i,coupon:coupons[0].code,amount:'47.99'})));
    const ok=attempts.filter(a=>a.ok);
    assert.equal(ok.length,1);
    assert.equal(attempts.filter(a=>a.code==='COUPON_USED').length,8);
    assert.equal(ok[0].paid,4299);assert.equal(ok[0].points,42);
    assert.equal((await read()).member.points,74);
    if(suffix==='X'){
      assert.equal((await post('refund',{orderId:ok[0].orderId})).balance,32);
      assert.equal((await read()).coupons[0].state,'ready');
    }
  }
});
