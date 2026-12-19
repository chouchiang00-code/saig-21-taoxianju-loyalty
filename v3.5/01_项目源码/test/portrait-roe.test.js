'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {Book}=require('../business');
const {answerLocal,buildPortrait}=require('../insights');
function query(b,id='M001',q='能给他发鱼籽面开售提醒吗？'){
  const s=b.state({memberId:id});
  return answerLocal(s,buildPortrait(s),q).answer;
}
test('画像问答按顾客区分到店、开售授权，并检查待发、售罄和当日去重',t=>{
  const b=new Book(':memory:',true,Date.now,'fish');t.after(()=>b.close());
  assert.match(query(b),/单独授权微信.*尚未确认供应.*到店提醒未授权/);
  assert.match(query(b,'M002'),/开售提醒未授权/);
  assert.match(query(b,'M003'),/开售提醒已退订/);
  let open=b.mutate('supply',{status:'open',expectedRevision:0});
  b.mutate('roeQueue',{expectedRevision:open.revision});
  assert.match(query(b),/待发名单/);
  const sold=b.mutate('supply',{status:'sold',expectedRevision:open.revision});
  assert.match(query(b),/已售罄/);
  open=b.mutate('supply',{status:'open',expectedRevision:sold.revision});
  const {batch}=b.mutate('roeQueue',{expectedRevision:open.revision});
  b.mutate('roeDispatch',{expectedRevision:open.revision,batch});
  assert.match(query(b),/已模拟发送过，不能重复/);
  b.mutate('supply',{status:'sold',expectedRevision:open.revision});
  assert.match(query(b),/已售罄.*不能重复/);
});
test('开售账本的财鱼烧梅可按武汉叫法查询，询问不计为消费',t=>{
  const b=new Book(':memory:',true,Date.now,'fish');t.after(()=>b.close());
  b.mutate('roeWish',{memberId:'M001',requestId:'ask-0001'});
  b.mutate('checkout',{memberId:'M001',orderId:'P-101',mode:'member',dish:'财鱼烧梅'});
  assert.match(query(b,'M001','他点过几份烧麦？'),/财鱼烧梅 1 单/);
  assert.match(query(b,'M001','他点过几份鱼籽面？'),/鱼籽炸酱面 0 单/);
});
