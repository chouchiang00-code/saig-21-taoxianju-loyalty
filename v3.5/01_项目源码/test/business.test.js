'use strict';
// 测试预期只在本文件。测试不打开正式演示账本。
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {Book,localTime,toCents}=require('../business');
const {startPair}=require('../server');

const fixed=Date.parse('2026-12-18T11:20:00+08:00');
const m='G001';
function open(t,demo=false,clock=()=>fixed){
  const book=new Book(':memory:',demo,clock);
  t.after(()=>book.close());
  return book;
}
function call(book,op,x={}){ return book.mutate(op,{memberId:m,...x}); }
function purchase(book,orderId,amount,coupon,memberId=m){
  return call(book,'purchase',{orderId,amount,coupon,memberId});
}
function fails(fn,code){assert.throws(fn,e=>e.code===code);}
function dataDir(t){
  const root=require('node:os').tmpdir();
  const dir=fs.mkdtempSync(path.join(root,'隔离 服务测试 '));
  t.after(()=>{
    for(const name of ['demo.sqlite','practice.sqlite']){
      const f=path.join(dir,name);if(fs.existsSync(f))fs.unlinkSync(f);
    }
    fs.rmdirSync(dir);
  });
  return dir;
}
test('01 自愿入会一次即生效，拒绝自动勾选和重复领券',t=>{
  const b=open(t);assert.equal(b.state().member.joined,null);
  fails(()=>purchase(b,'A',52),'NOT_MEMBER');
  call(b,'join',{channel:'sms',consent:true});
  const s=b.state();
  assert.equal(s.member.joined,'2026-12-18 11:20:00');
  assert.equal(s.member.channel,'');assert.deepEqual(s.consents,[]);assert.deepEqual(s.messages,[]);
  assert.equal(s.coupons.length,1);assert.equal(s.coupons[0].state,'ready');
  fails(()=>call(b,'join'),'ALREADY_JOINED');assert.deepEqual(b.state(),s);
});
test('02 未订阅、跨渠道与退订后提醒都拦截，只记录本地模拟',t=>{
  const b=open(t);call(b,'join');
  for(const op of ['send','queue'])assert.equal(call(b,op,{channel:'wechat'}).state,'blocked');
  for(const consent of [false,'true',1,undefined]){
    fails(()=>call(b,'subscribe',{channel:'wechat',consent}),'CONSENT_REQUIRED');
  }
  call(b,'subscribe',{channel:'wechat',consent:true});
  assert.equal(call(b,'send',{channel:'wechat'}).state,'sent');
  assert.equal(call(b,'send',{channel:'sms'}).state,'blocked');
  fails(()=>call(b,'subscribe',{channel:'wechat',consent:true}),'ALREADY_SUBSCRIBED');
  call(b,'unsubscribe');
  assert.equal(call(b,'send',{channel:'wechat'}).state,'blocked');
  assert.equal(b.state().messages.filter(x=>x.state==='sent').length,1);
  assert.equal(b.state().consents.length,2);
});
test('03 退订立即作废所有待发任务，重新订阅不会复活旧任务',t=>{
  const b=open(t);call(b,'join');
  call(b,'subscribe',{channel:'sms',consent:true});
  const a=call(b,'queue',{channel:'sms'}), c=call(b,'queue',{channel:'sms'});
  assert.equal(call(b,'unsubscribe').blocked,2);
  call(b,'subscribe',{channel:'sms',consent:true});
  for(const {job} of [a,c])assert.equal(call(b,'dispatch',{job}).state,'blocked');
  const {job}=call(b,'queue',{channel:'sms'});
  assert.equal(call(b,'dispatch',{job}).state,'sent');
  fails(()=>call(b,'dispatch',{job}),'ALREADY_SENT');
  assert.deepEqual(b.state().messages.map(x=>x.state),['sent','blocked','blocked']);
});
test('04 执行队列时独立校验实时授权版本和渠道',t=>{
  const b=open(t);call(b,'join');call(b,'subscribe',{channel:'sms',consent:true});
  const {job}=call(b,'queue',{channel:'sms'});
  // 故障注入仅限独立内存数据库。模拟并发任务读到旧授权，无正常退订回调。
  b.run('UPDATE members SET revision=revision+1 WHERE id=?',m);
  assert.equal(call(b,'dispatch',{job}).state,'blocked');
  const next=call(b,'queue',{channel:'sms'});
  b.run('UPDATE members SET channel=? WHERE id=?','wechat',m);
  assert.equal(call(b,'dispatch',{job:next.job}).state,'blocked');
  assert.equal(b.state().messages.filter(x=>x.state==='sent').length,0);
});
test('05 金额按分校验，积分按实付取整，低于一元保留零积分流水',t=>{
  const b=open(t);call(b,'join');
  assert.deepEqual(['25','0.01','3.60','99999.99'].map(toCents),[2500,1,360,9999999]);
  for(const amount of ['0','-5','0.005',null,'1e2','1,000','100000','七'])fails(()=>purchase(b,'MONEY',amount),'AMOUNT');
  assert.equal(purchase(b,'A','0.99').points,0);assert.equal(purchase(b,'B','19.99').points,19);
  assert.equal(b.state().member.points,19);
  assert.deepEqual(b.state().ledger.map(x=>[x.prior,x.delta,x.balance]),[[0,19,19],[0,0,0]]);
});
test('06 满额临界与重复核销，失败后全部账本字段不变',t=>{
  const b=open(t);const c=call(b,'join').coupon;
  let prior=b.state();fails(()=>purchase(b,'A','24.99',c),'BELOW_THRESHOLD');assert.deepEqual(b.state(),prior);
  const result=purchase(b,'A','25.00',c);
  assert.deepEqual([result.paid,result.points,result.balance,result.discount],[2000,20,20,500]);
  prior=b.state();assert.equal(prior.coupons[0].usedBy,'A');
  fails(()=>purchase(b,'a','25.00',c),'DUPLICATE_ORDER');
  fails(()=>purchase(b,'B','25.00',c),'COUPON_USED');assert.deepEqual(b.state(),prior);
});
test('07 跨会员、过期、未生效和未知券不能改变积分或用券状态',t=>{
  const b=open(t,true);const c=call(b,'join').coupon;
  const peer=b.state({memberId:'M011'});const prior=b.state();
  fails(()=>purchase(b,'AB',50,c,'M011'),'WRONG_OWNER');
  fails(()=>purchase(b,'AB',50,'B1998-ABC'),'NO_COUPON');
  for(const coupon of peer.coupons){
    fails(()=>purchase(b,'EX',50,coupon.code,'M011'),coupon.state==='future'?'COUPON_FUTURE':'COUPON_EXPIRED');
  }
  assert.deepEqual(b.state(),prior);assert.deepEqual(b.state({memberId:'M011'}),peer);
});
test('08 退款和取消冲回原分、返还原券，不延长有效期，拒绝二次冲回',t=>{
  const b=open(t);const c=call(b,'join').coupon;
  purchase(b,'P1','32.90',c);purchase(b,'P2','8.99');
  assert.equal(call(b,'refund',{orderId:'P1'}).balance,8);
  assert.equal(b.state().coupons[0].state,'ready');
  fails(()=>call(b,'cancel',{orderId:'P1'}),'CLOSED_ORDER');
  purchase(b,'P3','26.50',c);call(b,'cancel',{orderId:'P3'});
  const s=b.state();
  assert.equal(s.member.points,8);assert.equal(s.report.denominator,1);assert.equal(s.report.numerator,0);
  assert.equal(s.report.excluded.length,2);assert.equal(s.coupons[0].usedBy,null);
  assert.deepEqual(s.ledger.map(x=>x.balance),[8,29,8,35,27]);
});
test('09 独立建立十名会员，4/10 → 5/10 → 重放不变 → 全退回到 4/10',t=>{
  const b=open(t);const ids=[];
  for(let i=0;i<10;i++){
    const {memberId}=call(b,'guest',{name:'试客'+i});ids.push(memberId);
    call(b,'join',{memberId});
    purchase(b,'BASE-'+i,16+i,'',memberId);
    if(i<4)purchase(b,'MORE-'+i,23+i,'',memberId);
  }
  function check(numerator,rate,orders){
    const r=b.state().report;
    assert.deepEqual([r.numerator,r.denominator,r.rate,r.effectiveCount],[numerator,10,rate,orders]);
    assert.equal(new Set(r.details.map(x=>x.memberId)).size,10);
  }
  check(4,40,14);
  const id=ids[6];purchase(b,'RETURN-7','31.80','',id);check(5,50,15);
  assert.equal(b.state({memberId:id}).member.points,53);
  fails(()=>purchase(b,'RETURN-7','31.80','',id),'DUPLICATE_ORDER');check(5,50,15);
  call(b,'refund',{memberId:id,orderId:'RETURN-7'});check(4,40,14);
  assert.equal(b.state({memberId:id}).member.points,22);
});
test('10 无样本显示空率，首笔退款后退出分母，同名不同编号分开统计',t=>{
  const b=open(t);call(b,'join');const other=call(b,'guest',{name:'小禾'}).memberId;
  call(b,'join',{memberId:other});assert.equal(b.state().report.rate,null);
  purchase(b,'A',17);purchase(b,'B',25,'',other);purchase(b,'C',37,'',other);
  assert.equal(b.state().report.rate,50);call(b,'refund',{orderId:'A'});
  assert.equal(b.state().report.rate,100);assert.equal(b.state().report.denominator,1);
  call(b,'cancel',{orderId:'B',memberId:other});assert.equal(b.state().report.rate,0);
  call(b,'refund',{orderId:'C',memberId:other});assert.equal(b.state().report.rate,null);
});
test('11 北京时间跨日、月底和起止日包含，错误日期被拒绝',t=>{
  let clock=Date.parse('2026-12-31T15:59:59Z');
  const b=open(t,false,()=>clock);const c=call(b,'join').coupon;
  purchase(b,'DEC',45,c);clock+=1000;
  assert.equal(localTime(clock),'2027-01-01 00:00:00');
  purchase(b,'JAN',23);
  const range=(from,to)=>b.state({from,to}).report;
  assert.equal(range('2026-12-31','2026-12-31').effectiveCount,1);
  assert.equal(range('2027-01-01','2027-01-01').rate,0);
  assert.equal(range('2026-12-31','2027-01-01').rate,100);
  call(b,'refund',{orderId:'DEC'});fails(()=>purchase(b,'AGAIN',45,c),'COUPON_EXPIRED');
  assert.equal(range('2026-12-31','2026-12-31').rate,null);
  fails(()=>range('2026-02-30','2026-12-01'),'DATE');
  fails(()=>range('2027-01-01','2026-12-31'),'DATE');
});
test('12 闰年二月及生日月跨年预发',t=>{
  let clock=Date.parse('2027-12-30T10:00:00+08:00');
  const b=open(t,false,()=>clock);const c=call(b,'join',{birthday:2}).coupon;
  assert.equal(b.state().coupons[0].validTo,'2028-02-29');
  fails(()=>purchase(b,'L',30,c),'COUPON_FUTURE');
  clock=Date.parse('2028-02-29T23:59:59+08:00');
  assert.equal(purchase(b,'L',30,c).points,25);
  clock+=1000;assert.equal(b.state().coupons[0].validTo,'2029-02-28');
});
test('13 缺少确认、跨账本重置与旧页面重放被拒绝',t=>{
  const demo=open(t,true), own=open(t);call(own,'join');purchase(own,'MY-1',29);
  const old=demo.state(),preserved=own.state();call(demo,'join');
  fails(()=>call(demo,'reset'),'RESET_BLOCKED');
  fails(()=>call(own,'reset',{confirm:true}),'RESET_BLOCKED');
  call(demo,'reset',{confirm:true});
  assert.deepEqual(own.state(),preserved);assert.equal(demo.state().member.joined,null);
  assert.equal(demo.state().report.rate,40);assert.notEqual(old.generation,demo.state().generation);
  fails(()=>call(demo,'join',{generation:old.generation}),'STALE');
});
test('14 关闭后重新打开 SQLite，退订、积分、用券与拦截记录均保留',t=>{
  const file=path.join(dataDir(t),'practice.sqlite');const b=new Book(file,false,()=>fixed);
  const c=call(b,'join').coupon;purchase(b,'ORDER',38,c);
  call(b,'subscribe',{channel:'sms',consent:true});call(b,'queue',{channel:'sms'});call(b,'unsubscribe');
  const before=b.state();b.close();
  const reopened=new Book(file,false,()=>fixed);assert.deepEqual(reopened.state(),before);reopened.close();
});
test('15 真实 HTTP 并发 12 次核销及 12 次同单重放，分别仅一笔成功',async t=>{
  const dir=dataDir(t);const pair=await startPair({dir,clock:()=>fixed});
  const url='http://127.0.0.1:'+pair.ownerPort;
  const customer='http://127.0.0.1:'+pair.customerPort;
  const post=async(op,p={})=>(await fetch((op==='join'?customer:url)+'/api/'+op,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({memberId:m,space:'own',...p})})).json();
  try{
    const {coupon}=await post('join');
    const copies=await Promise.all(Array.from({length:12},(_,i)=>post('purchase',{orderId:'F'+i,amount:'32.80',coupon})));
    assert.equal(copies.filter(x=>x.ok).length,1);assert.equal(copies.filter(x=>x.code==='COUPON_USED').length,11);
    const replay=await Promise.all(Array.from({length:12},()=>post('purchase',{orderId:'ONE',amount:'17.10'})));
    assert.equal(replay.filter(x=>x.ok).length,1);assert.equal(replay.filter(x=>x.code==='DUPLICATE_ORDER').length,11);
    const state=await(await fetch(url+'/api/state?space=own')).json();
    assert.equal(state.member.points,44);assert.equal(state.ledger.length,2);assert.equal(state.report.rate,100);
    assert.equal((await fetch(url+'/business.js')).status,404);
    assert.equal((await fetch(url+'/.local/demo.sqlite')).status,404);
    assert.equal((await fetch(url+'/api/state',{headers:{Origin:'http://invalid.local'}})).status,403);
  }finally{await pair.close();}
});
test('16 输入校验、跨会员退单及明文外部地址均不进入模拟通知',t=>{
  const b=open(t,true);
  for(const name of ['','<img>','12345678901'])fails(()=>call(b,'guest',{name}),'NAME');
  fails(()=>call(b,'join',{birthday:13}),'MONTH');call(b,'join');
  fails(()=>call(b,'refund',{orderId:'S01-1'}),'NO_ORDER');
  fails(()=>call(b,'send',{channel:'email'}),'CHANNEL');
  call(b,'subscribe',{channel:'sms',consent:true});
  call(b,'send',{channel:'sms',content:'不应被采用',target:'虚构外部联系人'});
  const msg=b.state().messages[0];assert.equal(msg.content,b.state().content);assert.equal(msg.target,undefined);
});
