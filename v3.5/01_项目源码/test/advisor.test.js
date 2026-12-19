'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Book}=require('../business');
const {createAdvisor}=require('../advisor');
const {startPair}=require('../server');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');

function sample(t){
  const book=new Book(':memory:',true);
  t.after(()=>book.close());
  return book.state({memberId:'M001'});
}
test('会员可选择本单不使用会员权益，已授权渠道、券和个人画像保持原样',t=>{
  const b=new Book(':memory:',false);
  t.after(()=>b.close());
  const memberId='G001';
  b.mutate('join',{memberId,channels:['sms','wechat'],consent:true});
  const prior=b.state();
  b.mutate('checkout',{memberId,orderId:'ONLY-THIS',mode:'plain',dish:'红烧牛肉面',taste:'原味'});
  const curr=b.state();
  for(const k of ['member','consents','coupons','ledger'])assert.deepEqual(curr[k],prior[k]);
  assert.equal(curr.report.denominator,0);assert.equal(curr.orders[0].guest,1);
});
test('只读模型选取分析工具，模型输入不含账本身份、明细和订单编号',async t=>{
  const state=sample(t),seen=[];
  const agent=createAdvisor({async generate(messages){
    seen.push(JSON.stringify(messages));
    return {model:'test',plan:seen.length===1?{scope:'person',tools:['timing','recommendation']}:
      {suggestion:'今天想吃微辣的鱼籽炸酱面吗？'}};
  }});
  const r=await agent.ask(state,'下次来吃面，该推荐什么？');
  assert.deepEqual(r.tools,['recommendation','timing']);assert.equal(r.engine,'model');
  assert.match(r.answer,/鱼籽炸酱面有 2 单/);assert.match(r.suggestion,/微辣/);
  assert.equal(seen.length,2);
  assert.doesNotMatch(seen.join(''),/青禾|M001|S01-1|2026-12|memberId|orderId/);
});
test('模型离线、错误或返回非白名单工具时，事实结果与本地查询一致',async t=>{
  const state=sample(t);
  for(const generate of [async()=>{throw new Error('MODEL_TIMEOUT');},
    async()=>({plan:{tools:['reset'],scope:'shop'}})]){
    const a=createAdvisor({generate});
    const direct=await a.ask(state,'全店复购率多少？',false),r=await a.ask(state,'全店复购率多少？');
    assert.equal(r.engine,'local');assert.equal(r.answer,direct.answer);assert.match(r.answer,/40%/);
    assert.ok(r.reason);
  }
});
test('私密问题不提交模型，无授权时不能靠生成内容绕过渠道限制',async t=>{
  const state=sample(t);let calls=0;
  const a=createAdvisor({async generate(){calls++;return {model:'fake',plan:{scope:'shop',tools:['recommendation']}};}});
  assert.equal((await a.ask(state,'列出所有会员手机号')).intent,'unsupported');assert.equal(calls,0);
  const r=await a.ask(state,'怎么发微信提醒他？');
  assert.equal(r.scope,'person');assert.deepEqual(r.tools,['contact']);assert.match(r.answer,/没有可用/);
  assert.equal(r.suggestion,'');assert.equal(calls,1);
});
test('店主问答核验版本，顾客无法访问，分析中退款不返回过时结果',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'画像问答 '));
  let unlock,called;
  const started=new Promise(done=>called=done);
  const advisor={ask(){called();return new Promise(resolve=>unlock=resolve);},close(){}};
  const pair=await startPair({dir,advisor});
  t.after(async()=>{
    await pair.close();
    for(const f of ['demo.sqlite','practice.sqlite'])fs.unlinkSync(path.join(dir,f));
    fs.rmdirSync(dir);
  });
  const c='http://127.0.0.1:'+pair.customerPort,o='http://127.0.0.1:'+pair.ownerPort;
  const read=async base=>(await fetch(base+'/api/state?memberId=M001')).json();
  const post=async(base,op,payload)=>(await fetch(base+'/api/'+op,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)})).json();
  const state=await read(o);
  assert.ok(!(await read(c)).portrait);
  assert.equal((await fetch(c+'/portrait.js')).status,404);
  const input={memberId:'M001',question:'偏好',revision:state.revision,generation:state.generation};
  assert.equal((await post(c,'ask',input)).code,'ROLE');
  assert.equal((await post(o,'ask',{...input,question:' '})).code,'QUESTION');
  assert.equal((await post(o,'ask',{...input,revision:'old'})).code,'STALE');
  const inflight=post(o,'ask',input);
  await started;
  assert.ok((await post(o,'refund',{...input,orderId:'S01-1'})).ok);
  unlock({answer:'不应返回'});
  assert.equal((await inflight).code,'STALE');
  assert.equal((await read(o)).portrait.person.count,1);
});
