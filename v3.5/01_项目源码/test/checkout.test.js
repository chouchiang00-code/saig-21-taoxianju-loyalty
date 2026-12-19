'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Book}=require('../business');

const now=()=>Date.parse('2026-12-19T11:30:00+08:00');
const id='G001';
const both=['wechat','sms'];
const choose={dish:'鱼籽炸酱面',taste:'微辣'};
function open(t,demo=false){
  const book=new Book(':memory:',demo,now);
  t.after(()=>book.close());
  return book;
}
function act(b,op,values={}){return b.mutate(op,{memberId:id,...values});}
function pay(b,orderId,mode,values={}){return act(b,'checkout',{orderId,mode,...choose,...values});}

test('仅消费按菜单结账，不接受客户端自报价格、积分、用券和授权。补入会后不追溯',t=>{
  const b=open(t);
  const a=pay(b,'G01','guest',{amount:1,paid:1,points:999,coupon:'X',channels:both,consent:true});
  assert.deepEqual([a.paid,a.points,a.discount,a.guest],[2600,0,0,1]);
  const s=b.state();
  assert.equal(s.member.joined,null);
  assert.deepEqual([s.member.channels,s.coupons,s.ledger,s.consents],[[],[],[],[]]);
  assert.equal(s.report.rate,null);
  assert.equal(s.report.excluded[0].guest,1);
  assert.throws(()=>pay(b,'G01','join',{channels:both,consent:true}),{code:'DUPLICATE_ORDER'});
  assert.deepEqual(b.state(),s);
  act(b,'join',{channels:['sms'],consent:true});
  const joined=b.state();
  assert.deepEqual(joined.member.channels,['sms']);
  assert.equal(joined.coupons.length,1);
  assert.equal(joined.member.points,0);
  assert.equal(joined.report.denominator,0);
  pay(b,'M01','member',{amount:1,channels:['wechat'],consent:true});
  const after=b.state();
  assert.deepEqual(after.member.channels,['sms']);
  assert.deepEqual(after.orders.map(o=>[o.guest,o.points]),[[0,26],[1,0]]);
  assert.deepEqual([after.report.denominator,after.report.numerator,after.report.grossPaid],[1,0,2600]);
  act(b,'refund',{orderId:'G01'});
  assert.deepEqual(b.state().ledger,after.ledger);
  assert.equal(b.state().member.points,26);
});

test('店主在顾客未入会时可退款、取消仅消费订单，不能重复冲回或代用会员功能',t=>{
  const b=open(t);
  for(const op of ['refund','cancel']){
    pay(b,op,'guest');
    act(b,op,{orderId:op});
    assert.throws(()=>act(b,op,{orderId:op}),{code:'CLOSED_ORDER'});
  }
  assert.throws(()=>act(b,'purchase',{orderId:'A',amount:12}),{code:'NOT_MEMBER'});
  assert.throws(()=>act(b,'queue',{channel:'wechat'}),{code:'NOT_MEMBER'});
  assert.deepEqual(b.state().ledger,[]);
  assert.deepEqual(b.state().orders.map(o=>o.status),['cancelled','refunded']);
});

test('消费并入会与授权同一事务，任一失败均不产生订单、授权、生日券或积分',t=>{
  const b=open(t);
  const prior=b.state();
  for(const [invalid,code] of [
    [{taste:'超出选项'},'TASTE'],[{dish:'自定单价'},'DISH'],[{channels:['email']},'CHANNEL'],
    [{channels:['sms','sms']},'CHANNEL'],[{channels:'sms'},'CHANNEL'],[{consent:'true'},'CONSENT_REQUIRED'],
    [{consent:false},'CONSENT_REQUIRED'],[{birthday:13},'MONTH'],[{mode:'member'},'MODE'],[{mode:''},'MODE']
  ]){
    assert.throws(()=>pay(b,'A','join',{channels:both,consent:true,...invalid}),{code});
    assert.deepEqual(b.state(),prior);
  }
  pay(b,'A','join',{birthday:8});
  const s=b.state();
  assert.deepEqual([s.member.channels,s.consents,s.coupons.length,s.member.birthday,s.member.points],[[],[],1,8,26]);
  assert.deepEqual([s.orders[0].dish,s.orders[0].taste,s.orders[0].guest],[choose.dish,choose.taste,0]);
  assert.throws(()=>pay(b,'A','join'),{code:'DUPLICATE_ORDER'});
  assert.throws(()=>pay(b,'B','join'),{code:'ALREADY_JOINED'});
  assert.deepEqual(b.state(),s);
  act(b,'refund',{orderId:'A'});
  assert.equal(b.state().member.points,0);
  assert.equal(b.state().report.rate,null);
});

test('双渠道逐项留痕，单独退订只拦截该渠道，重新授权不能恢复失效任务',t=>{
  const b=open(t);
  pay(b,'A','join',{channels:both,consent:true});
  const s=b.state();
  assert.deepEqual(s.member.channels,both);
  assert.deepEqual(s.consents.map(c=>[c.action,c.channel]),[['subscribe','sms'],['subscribe','wechat']]);
  const wx=act(b,'queue',{channel:'wechat'}),sms=act(b,'queue',{channel:'sms'});
  assert.equal(act(b,'unsubscribe',{channel:'wechat'}).blocked,1);
  assert.deepEqual(b.profile().member.channels,['sms']);
  assert.equal(act(b,'send',{channel:'wechat'}).state,'blocked');
  act(b,'subscribe',{channel:'wechat',consent:true});
  assert.equal(act(b,'dispatch',{job:wx.job}).state,'blocked');
  assert.equal(act(b,'dispatch',{job:sms.job}).state,'sent');
  for(const channel of both)act(b,'queue',{channel});
  assert.equal(act(b,'unsubscribe').blocked,2);
  assert.deepEqual(b.profile().member.channels,[]);
  assert.equal(b.profile().consents.length,6);
  for(const channel of both)assert.equal(act(b,'send',{channel}).state,'blocked');
  assert.equal(b.profile().member.points,s.member.points);
});

test('增加第二个提醒渠道不影响旧任务。执行前再次核对本渠道授权历史',t=>{
  const b=open(t);
  act(b,'join',{channels:['sms'],consent:true});
  const {job}=act(b,'queue',{channel:'sms'});
  act(b,'subscribe',{channel:'wechat',consent:true});
  assert.equal(act(b,'dispatch',{job}).state,'sent');
  const stale=act(b,'queue',{channel:'sms'});
  act(b,'unsubscribe',{channel:'sms'});
  act(b,'subscribe',{channel:'sms',consent:true});
  // 模拟旧任务仍处于排队状态，验证执行阶段能独立拒绝。
  b.run("UPDATE messages SET state='queued' WHERE job=?",stale.job);
  assert.equal(act(b,'dispatch',{job:stale.job}).state,'blocked');
});

test('店主可选填餐品和口味，未记录的字段保留为空；非法标签不能扣券',t=>{
  const b=open(t);
  const {coupon}=act(b,'join');
  act(b,'purchase',{orderId:'P1',amount:'31.80'});
  const prior=b.state();
  assert.deepEqual([prior.orders[0].dish,prior.orders[0].taste],['','']);
  assert.throws(()=>act(b,'purchase',{orderId:'P2',amount:'33',coupon,dish:'未知'}),{code:'DISH'});
  assert.deepEqual(b.state(),prior);
  act(b,'purchase',{orderId:'P2',amount:'33',coupon,...choose});
  const order=b.state().orders[0];
  assert.deepEqual([order.dish,order.taste,order.paid,order.points],[choose.dish,choose.taste,2800,28]);
});

test('v2 账本升级保留原单与单渠道授权，历史偏好留空，多次重启数据一致',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tao21-migrate-'));
  const file=path.join(dir,'old.sqlite');
  t.after(()=>{fs.unlinkSync(file);fs.rmdirSync(dir);});
  const legacy=new Book(file,false,now);
  try{
    act(legacy,'join');
    act(legacy,'subscribe',{channel:'wechat',consent:true});
    act(legacy,'queue',{channel:'wechat'});
    act(legacy,'purchase',{orderId:'OLD',amount:31});
    // v2 的订单表没有 guest、dish、taste。
    legacy.db.exec('ALTER TABLE orders DROP COLUMN guest; ALTER TABLE orders DROP COLUMN dish; ALTER TABLE orders DROP COLUMN taste;');
  }finally{legacy.close();}
  const b=new Book(file,false,now);
  let before;
  try{
    const s=b.state();
    assert.deepEqual([s.member.points,s.member.channels,s.report.grossPaid],[31,['wechat'],3100]);
    assert.deepEqual([s.orders[0].guest,s.orders[0].dish,s.orders[0].taste],[0,'','']);
    act(b,'subscribe',{channel:'sms',consent:true});
    assert.equal(act(b,'dispatch',{job:s.messages[0].job}).state,'sent');
    pay(b,'NEW','member');
    before=b.state();
    assert.equal(before.report.rate,100);
  }finally{b.close();}
  const again=new Book(file,false,now);
  try{assert.deepEqual(again.state(),before);}finally{again.close();}
});

test('真实双端拒绝店主代办，顾客并发提交同单只入会和计分一次',async t=>{
  const {startPair}=require('../server');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tao21-http-'));
  const pair=await startPair({dir,clock:now});
  t.after(async()=>{
    await pair.close();
    for(const name of ['demo.sqlite','practice.sqlite'])fs.unlinkSync(path.join(dir,name));
    fs.rmdirSync(dir);
  });
  const submit=async port=>(await fetch('http://127.0.0.1:'+port+'/api/checkout',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({memberId:id,space:'own',orderId:'RACE',mode:'join',channels:both,consent:true,...choose})
  })).json();
  assert.equal((await submit(pair.ownerPort)).code,'ROLE');
  const results=await Promise.all(Array.from({length:8},()=>submit(pair.customerPort)));
  assert.equal(results.filter(r=>r.ok).length,1);
  assert.equal(results.filter(r=>r.code==='DUPLICATE_ORDER').length,7);
  const state=await(await fetch('http://127.0.0.1:'+pair.ownerPort+'/api/state?space=own&memberId='+id)).json();
  assert.deepEqual([state.member.points,state.orders.length,state.coupons.length,state.consents.length],[26,1,1,2]);
  assert.deepEqual(state.member.channels,both);
  assert.equal(state.report.grossPaid,2600);
});
