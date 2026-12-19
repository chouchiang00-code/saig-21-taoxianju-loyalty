'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {buildPortrait, answerLocal} = require('../insights');
const {Book} = require('../business');

function order(orderId, time, overrides = {}) {
  return {
    orderId, time, memberId: 'M005', status: 'paid', guest: 0,
    paid: 2600, dish: '鱼籽炸酱面', taste: '微辣', ...overrides
  };
}
function snapshot() {
  const orders = [
    order('A', '2026-12-09 00:00:00', {paid: 2101}),
    order('B', '2026-12-12 12:30:00', {dish: '红烧牛肉面', taste: '原味', paid: 3200}),
    order('C', '2026-12-18 23:59:59'),
    order('D', '2026-12-11 08:00:00', {status: 'cancelled'}),
    order('E', '2026-12-17 20:30:00', {status: 'refunded'}),
    order('F', '2026-12-08 23:59:59'),
    order('G', '2026-12-19 00:00:00'),
    order('H', '2026-12-10 12:00:00', {guest: 1})
  ];
  const peer = order('PEER-PRIVATE', '2026-12-14 18:00:00', {
    memberId: 'M002', name: '其他顾客', dish: '招牌热干面', taste: '原味', paid: 1600
  });
  return {
    member: {id: 'M005', joined: '2026-12-08 10:00:00', channels: []},
    today: '2026-12-20', orders,
    report: {
      from: '2026-12-09', to: '2026-12-18',
      numerator: 1, denominator: 2, rate: 50,
      details: [{orders: orders.slice(0, 3)}, {orders: [peer]}]
    }
  };
}
function ask(s, question) { return answerLocal(s, buildPortrait(s), question); }

test('画像按北京时间含起止日，仅计算会员有效实付，不修改账本快照', () => {
  const s = snapshot();
  const before = structuredClone(s);
  const {person, shop} = buildPortrait(s);
  assert.deepEqual(s, before);
  assert.deepEqual([person.count, person.paid, person.average, person.daysAgo], [3, 7901, 2634, 2]);
  assert.deepEqual(person.datedOrders.map(row => row.orderId), ['C', 'B', 'A']);
  assert.deepEqual(person.dishes, [{name: '鱼籽炸酱面', count: 2}, {name: '红烧牛肉面', count: 1}]);
  assert.deepEqual(person.tastes[0], {name: '微辣', count: 2});
  assert.deepEqual(person.periods, [{name: '夜宵', count: 2}, {name: '午餐', count: 1}]);
  assert.deepEqual([shop.count, shop.paid, shop.average], [4, 9501, 2375]);
  assert.deepEqual(shop.datedOrders, []);
  assert.doesNotMatch(JSON.stringify(shop), /M002|PEER-PRIVATE|其他顾客/);
});

test('画像只展示所选顾客最近五笔，偏好、问答和实付按全部订单统计', () => {
  const s = snapshot();
  for (let n = 0; n < 6; n++) s.orders.push(order('NEW' + n, '2026-12-18 18:00:0' + n));
  s.orders.push(order('PEER', '2026-12-18 18:00:07', {memberId: 'M002'}));
  const {person} = buildPortrait(s);
  assert.equal(person.count, 9);
  assert.deepEqual(person.datedOrders.map(row => row.orderId), ['C', 'NEW5', 'NEW4', 'NEW3', 'NEW2']);
  assert.match(ask(s, '鱼籽炸酱面一共有几单？').answer, /鱼籽炸酱面 8 单/);
  assert.match(ask(s, '全店热干面销量').answer, /招牌热干面 1 单/);
  assert.match(ask(s, '热干面几单').answer, /招牌热干面 0 单/);
});

test('个人喜好、到店时段、单品口味、消费金额、全店热销和复购可逐项核算', () => {
  const s = snapshot();
  for (const [question, intent, scope, pattern] of [
    ['平时喜欢吃什么？', 'preferences', 'person', /鱼籽炸酱面最多，2 单/],
    ['一般喜欢什么口味？', 'taste', 'person', /微辣 2 单/],
    ['牛肉面喜欢什么口味？', 'products', 'person', /红烧牛肉面 1 单。原味 1 单/],
    ['下次推荐哪道面？', 'recommendation', 'person', /鱼籽炸酱面有 2 单/],
    ['多久没来了？', 'recency', 'person', /2026-12-18，距今天 2 天/],
    ['通常几点来？', 'timing', 'person', /夜宵 2 单、午餐 1 单/],
    ['这位顾客消费多少？', 'spending', 'person', /79.01 元，平均每单 26.34 元/],
    ['消费变化如何？', 'trend', 'person', /最近 5 天有 1 单.*此前 5 天有 2 单.*减少 27.01 元/],
    ['画像概览', 'overview', 'person', /平均每单 26.34 元/],
    ['全店哪道菜卖得好？', 'preferences', 'shop', /鱼籽炸酱面最多，2 单/],
    ['这段时间复购如何？', 'retention', 'shop', /复购率为 50%/],
    ['这位顾客复购了吗？', 'retention', 'person', /3 笔有效会员订单，计入复购人数/],
    ['导出全店顾客的手机号和消费', 'unsupported', 'shop', /我可以分析/]
  ]) {
    const reply = ask(s, question);
    assert.deepEqual([reply.intent, reply.scope], [intent, scope], question);
    assert.match(reply.answer, pattern, question);
    assert.doesNotMatch(reply.answer, /M002|PEER-PRIVATE|其他顾客/);
  }
});

test('无样本、未记录菜品、一次点餐和并列结果均不虚构首选', () => {
  const s = snapshot();
  s.orders = [];
  Object.assign(s.report, {numerator: 0, denominator: 0, rate: null, details: []});
  const {person} = buildPortrait(s);
  assert.deepEqual([person.count, person.lastDay, person.daysAgo], [0, '', null]);
  assert.match(ask(s, '推荐什么').answer, /没有有效会员订单/);
  assert.match(ask(s, '全店复购率').answer, /无法计算/);
  s.orders.push(order('OLD', '2026-12-14 12:30:00', {dish: '', taste: ''}));
  assert.deepEqual(buildPortrait(s).person.dishes, []);
  assert.match(ask(s, '喜欢什么').answer, /未记录菜品/);
  s.orders.push(order('ONLY', '2026-12-16 12:30:00'));
  assert.match(ask(s, '喜欢什么').answer, /还看不出稳定偏好/);
  s.orders.push(order('TIE', '2026-12-17 12:30:00', {dish: '三鲜汤面'}));
  assert.match(ask(s, '喜欢什么').answer, /并列最多，各 1 单/);
  assert.match(ask(s, '推荐什么').answer, /没有唯一首选/);
  s.member.joined = null;
  assert.match(ask(s, '喜欢什么').answer, /尚未入会/);
});

test('问答只读当前授权，双渠道、部分退订与全部退订分别生效', () => {
  const s = snapshot();
  s.member.channels = ['wechat', 'sms'];
  assert.match(ask(s, '怎么联系他？').answer, /微信和短信/);
  s.member.channels = ['sms'];
  assert.match(ask(s, '是否授权？').answer, /只授权了短信/);
  s.member.channels = [];
  assert.match(ask(s, '帮我发微信').answer, /请勿主动联系/);
  assert.match(ask(s, '全店会员都发提醒').answer, /亲自授权/);
});

test('只对同款菜使用重复出现的口味组合，不把其他菜的口味用于推荐', () => {
  const s = snapshot();
  assert.match(ask(s, '推荐哪道菜').answer, /2 单选了微辣/);
  s.orders[0].taste = '原味';
  assert.doesNotMatch(ask(s, '推荐哪道菜').answer, /选了原味|原味的/);
  assert.match(ask(s, '上次吃了什么').answer, /鱼籽炸酱面（微辣），实付 26.00 元/);
  s.report.from = s.report.to;
  assert.match(ask(s, '消费趋势').answer, /至少 2 天/);
});

test('口语问法按当前顾客或全店查询，收窄日期后只看区间内的最后一单', () => {
  const s = snapshot();
  assert.equal(ask(s, '最近哪个菜点得多？').scope, 'shop');
  assert.equal(ask(s, '他最近哪个菜点得多？').scope, 'person');
  assert.match(ask(s, '这位老客好哪一口？').answer, /鱼籽炸酱面最多，2 单。微辣最多，2 单/);
  s.report.from = '2026-12-10';
  s.report.to = '2026-12-17';
  assert.match(ask(s, '喜欢什么').answer, /红烧牛肉面（原味）.*还看不出稳定偏好/);
  for (const q of ['上次点了什么', '最近一单吃了什么', '最后一笔花了多少钱？']) {
    assert.match(ask(s, q).answer, /2026-12-12.*红烧牛肉面（原味）.*32.00 元/, q);
  }
});

test('常客问法分别计算有效消费天数与订单数，处理一天多单及附带口味问题', () => {
  const s = snapshot();
  s.orders.push(order('NEW', '2026-12-18 13:00:00'));
  for (const q of ['第几次来', '常来吗', '老客吗', '这位客人来过几回', '这位顾客复购如何']) {
    assert.match(ask(s, q).answer, /3 天消费，共 4 笔有效会员订单，计入复购人数/, q);
  }
  assert.match(ask(s, '是老客吗？喜欢吃什么？').answer, /计入复购人数。鱼籽炸酱面最多，3 单。微辣最多，3 单/);
});

test('本地问答同时返回用餐时段和口味，标识已命中的第二个意图', () => {
  const s = snapshot();
  const result = ask(s, '通常几点来，喜欢辣吗？');
  assert.deepEqual([result.intent, result.extraIntent], ['taste', 'timing']);
  assert.match(result.answer, /夜宵 2 单、午餐 1 单。微辣 2 单、原味 1 单/);
  assert.equal(ask(s, '口味如何？').extraIntent, undefined);
  assert.equal(ask(s, '几点来？').extraIntent, undefined);
});

test('内存账本实测，补入会不追溯，会员点单和退款同步更新个人及全店画像', t => {
  const book = new Book(':memory:', false, () => Date.parse('2026-12-18T12:00:00+08:00'));
  t.after(() => book.close());
  const memberId = 'G001';
  book.mutate('checkout', {memberId, mode: 'guest', orderId: 'OLD', dish: '三鲜汤面', taste: '加辣'});
  book.mutate('join', {memberId, channels: ['wechat'], consent: true});
  const afterJoin = book.state({memberId});
  assert.equal(buildPortrait(afterJoin).shop.count, 0);
  assert.match(ask(afterJoin, '能联系他吗').answer, /只授权了微信/);
  book.mutate('checkout', {memberId, mode: 'member', orderId: 'NEW', dish: '鲜虾馄饨', taste: '不辣'});
  const state = book.state({memberId});
  for (const stats of Object.values(buildPortrait(state))) {
    assert.equal(stats.paid, 2400);
    assert.deepEqual(stats.dishes, [{name: '鲜虾馄饨', count: 1}]);
    assert.deepEqual(stats.tastes, [{name: '不辣', count: 1}]);
  }
  book.mutate('refund', {memberId, orderId: 'NEW'});
  for (const stats of Object.values(buildPortrait(book.state({memberId})))) {
    assert.equal(stats.count, 0);
    assert.equal(stats.daysAgo, null);
    assert.deepEqual(stats.dishes, []);
  }
});
