'use strict';

// 统计与问答共用同一份店主账本快照。订单时间已是北京时间。
const {menu, tastes} = require('./menu');
const yuan = cents => (cents / 100).toFixed(2) + ' 元';
const total = rows => rows.reduce((sum, row) => sum + row.paid, 0);
const day = row => row.time.slice(0, 10);
const daysBetween = (a, b) => (Date.parse(b) - Date.parse(a)) / 86400000;
const meal = row => (row.label||row.dish) + (row.taste ? '（' + row.taste + '）' : '');
function period(row) {
  const hour = Number(row.time.slice(11, 13));
  if (hour < 5 || hour >= 21) return '夜宵';
  if (hour < 11) return '早餐';
  if (hour < 14) return '午餐';
  if (hour < 17) return '下午';
  return '晚餐';
}
function ordersInRange(state, scope) {
  const {report, member} = state;
  const rows = scope === 'shop' ? report.details.flatMap(group => group.orders)
    : member.joined ? state.orders.filter(row => row.memberId === member.id) : [];
  return rows.filter(row => row.status === 'paid' && !row.guest
    && report.from <= day(row) && day(row) <= report.to);
}
function rank(rows, key) {
  const counts = new Map();
  for (const row of rows) {
    const name = key(row);
    if (name) counts.set(name, (counts.get(name) || 0) + 1);
  }
  return Array.from(counts, ([name, count]) => ({name, count}))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'));
}
function leaders(items) {
  return items.filter(item => item.count === items[0].count).map(item => item.name).join('、');
}
function topLine(items, title) {
  if (!items.length) return '没有' + title + '记录。';
  const tie = items[0].count === items[1]?.count;
  return leaders(items) + (tie ? '并列最多，各 ' : '最多，') + items[0].count + ' 单。';
}
function labelFor(state,key){
  return state.offerings?.[key]?.label||state.menu?.find(item=>item.name===key)?.label||key;
}
function summarise(rows, personal, today, state) {
  const count = rows.length;
  const paid = total(rows);
  const dishes = rank(rows, row => labelFor(state,row.dish));
  const tastes = rank(rows, row => row.taste);
  const periods = rank(rows, period);
  const lastDay = rows.reduce((latest, row) => day(row) > latest ? day(row) : latest, '');
  const datedOrders = personal ? rows.sort((a, b) => b.time.localeCompare(a.time)).slice(0, 5)
    .map(({orderId, time, paid, dish, taste, label}) => ({orderId, time, paid, dish: label || dish || '', taste: taste || ''})) : [];
  let summary = '所选日期内没有有效会员订单。';
  if (count) {
    const recorded = dishes.reduce((n, item) => n + item.count, 0);
    if (!recorded) summary = '历史订单未记录菜品，暂时无法判断偏好。';
    else if (personal && recorded === 1) {
      const item = rows.find(row => row.dish);
      summary = (count > 1 ? '仅有 1 单记录了菜品，' : '') + '点的是' + meal(item) + '，还看不出稳定偏好。';
    } else summary = topLine(dishes, '菜品') + (tastes.length ? topLine(tastes, '口味') : '');
  }
  return {
    count, paid, average: count ? Math.round(paid / count) : 0,
    lastDay, daysAgo: lastDay ? daysBetween(lastDay, today) : null,
    dishes, tastes, periods, datedOrders, summary
  };
}
function buildPortrait(state) {
  return {
    person: summarise(ordersInRange(state, 'person'), true, state.today, state),
    shop: summarise(ordersInRange(state, 'shop'), false, state.today, state)
  };
}

const dishAliases = new Map([
  ['鱼籽炸酱面', /鱼籽|炸酱面|杂酱面/], ['招牌热干面', /热干面/],
  ['红烧牛肉面', /牛肉面/], ['三鲜汤面', /三鲜|汤面/],
  ['香菇素拌面', /香菇|素拌面/], ['鲜虾馄饨', /鲜虾|馄饨|抄手/],
  ['财鱼烧梅', /财鱼|烧梅|烧麦/]
]);
function mentionedItems(items,q){
  const title=r=>r.label||r.dish||r.name||'';
  const norm=t=>t.replace(/\s+/gu,'');
  const exact=items.filter(x=>title(x)&&q.includes(norm(title(x))));
  if(exact.length)return exact.filter(x=>!exact.some(y=>title(y).length>title(x).length&&norm(title(y)).includes(norm(title(x)))));
  return items.filter(x=>dishAliases.get(title(x))?.test(q));
}
function contact({member,roe,offerings},q) {
  const labels={wechat:'微信',sms:'短信'};
  const active=Object.keys(labels).filter(key=>member.channels?.includes(key));
  const all=offerings?Object.values(offerings):(roe?[roe]:[]);
  const visit=active.length?'到店提醒当前只授权了'+active.map(k=>labels[k]).join('和')+'。':
    all.some(r=>r.channel)?'到店提醒未授权。':'当前没有可用的提醒授权，请勿主动联系。';
  const named=mentionedItems(all,q);
  const matches=named.length?named:all.filter(r=>r.channel||r.preferenceRevision);
  const details=matches.map(r=>{
    const channel=labels[r.channel],what=(r.label||r.dish||'鱼籽面')+'开售提醒';
    if(!channel)return what+(r.preferenceRevision?'已退订':'未授权')+'，不能发送。';
    const sent=r.receipt?'今日已模拟发送过，不能重复发送。':'';
    const queued=r.jobs?.some(j=>j.memberId===member.id&&j.state==='queued');
    const limit={sold:'今日已售罄，停止提醒。',preorder:'正在预售，暂不能发送开售提醒。',
      waiting:'当前待售，暂不能发送。',pending:'店主尚未确认供应，暂不能发送。'};
    const rule=r.enabled===false?'菜品已下架，不能发送。':limit[r.status]||(sent?'':queued?'已在待发名单，需店主核对后确认模拟发送。':
      '今日有售，请在「菜品管理」核对名单，由店主确认模拟发送。');
    return what+'已单独授权'+channel+'。'+rule+sent;
  }).join('');
  return (details||(/开售/.test(q)?'该顾客未订阅菜品开售提醒。':''))+visit;
}
function availability(state,q,shop){
  const all=Object.values(state.offerings);
  const named=mentionedItems(all,q);
  const title={open:'在售',waiting:'待售',preorder:'预售中',sold:'已售罄',agency:'代售中',pending:'可常规点单，开售提醒待确认'};
  const view=named.length?named:all;
  return view.map(r=>{
    const extra=r.supplier?'，供货方为'+r.supplier:'';
    const booked=r.reservation?.state==='reserved';
    const holds=shop?'，待确认预订 '+r.reserved+' 份':booked?'，这位顾客已预订 1 份，尚未付款':'，这位顾客没有待确认预订';
    const display=r.enabled===false?'已下架':r.presetId?'「'+r.statusLabel+'」· '+title[r.status]:title[r.status];
    return (r.label||r.dish)+display+extra+holds+'。';
  }).join('');
}
function distribution(items, count, title) {
  if (!items.length) return '订单中没有' + title + '记录。';
  const missing = count - items.reduce((n, item) => n + item.count, 0);
  return items.map(item => item.name + ' ' + item.count + ' 单').join('、') + '。'
    + (missing ? '另有 ' + missing + ' 单未记录' + title + '。' : '');
}
function suggestion(state, stats) {
  const first = stats.dishes[0];
  if (!first) return '没有菜品记录，建议先问顾客想吃汤面还是拌面。';
  if (first.count === stats.dishes[1]?.count)
    return leaders(stats.dishes) + '各有 ' + first.count + ' 单。可以让顾客从这几款中选，暂时没有唯一首选。';
  const rows = ordersInRange(state, 'person').filter(row => labelFor(state,row.dish) === first.name);
  if (first.count === 1)
    return '目前只记录了 1 单' + meal(rows[0]) + '。可以先问「之前那份' + first.name + '还合口味吗？」';
  // 只用这款菜自己的口味记录，避免把另一款菜的口味直接移用。
  const [taste, second] = rank(rows, row => row.taste);
  const choice = taste && taste.count > 1 && taste.count !== second?.count
    ? '其中 ' + taste.count + ' 单选了' + taste.name + '。下次到店可以问「今天还吃' + taste.name + '的' + first.name + '吗？」'
    : '下次到店可以问「今天还想吃' + first.name + '吗？想要什么口味？」';
  return first.name + '有 ' + first.count + ' 单。' + choice;
}
function trend(state, scope) {
  const {from, to} = state.report;
  // 用相同天数比较两段。跨度为奇数时略过最早一天，保留选定的截止日。
  const n = Math.floor((daysBetween(from, to) + 1) / 2);
  if (!n) return '只选了 1 天，请把日期范围扩大到至少 2 天再比较。';
  const rows = ordersInRange(state, scope);
  const prior = rows.filter(row => daysBetween(day(row), to) >= n && daysBetween(day(row), to) < 2 * n);
  const recent = rows.filter(row => daysBetween(day(row), to) < n);
  const delta = total(recent) - total(prior);
  return '截至 ' + to + '，最近 ' + n + ' 天有 ' + recent.length + ' 单，实付 ' + yuan(total(recent))
    + '。此前 ' + n + ' 天有 ' + prior.length + ' 单，实付 ' + yuan(total(prior)) + '。'
    + (delta ? '两段实付合计相比，' + (delta > 0 ? '增加 ' : '减少 ') + yuan(Math.abs(delta)) + '。' : '两段实付合计持平。');
}
function answerLocal(state, portrait, question) {
  const q = String(question ?? '').replace(/\s+/gu, '');
  const {member, report} = state;
  const personal = /这位|这名|这个|该顾客|他|她|个人|当前/.test(q) || (member.name && q.includes(member.name));
  const ranking = /热销|畅销|卖[得的]|销量|人气|热门|受欢迎|爆款|点[得的了]?(最|更|比较)?多|最多人点|点单最多/.test(q);
  const shop = /全店|店里|店内|所有会员|顾客们|大家|整体|总体|卖了|复购率|复购人数|多少人复购|营业额/.test(q)
    || (!personal && (ranking || /复购如何|复购情况/.test(q)));
  const scope = shop ? 'shop' : 'person';
  const stats = portrait[scope];
  const who = shop ? '全店会员' : '这位顾客';
  const reply = (intent, answer) => ({intent, answer, scope});
  const help = () => reply('unsupported', '我可以分析当前顾客和全店会员的订单。试试「最近喜欢吃什么」「全店哪款面热销」或「复购率是多少」。');
  if (!q || /密码|密钥|隐私|手机号|电话号码|微信号|家庭住址|身份证|导出|名单|删除|修改|执行命令/.test(q)) return help();
  if (/联系|微信|短信|退订|订阅|授权|提醒|消息|通知|触达|推送|营销|回访|群发/.test(q))
    return reply('contact', shop ? '到店提醒与开售提醒须分别由顾客亲自授权。请选择单个会员核对，开售还需店主确认供应。' : contact(state,q));
  if (state.offerings && /预售|预订|预定|在售|待售|代售|供货|卖完|售罄|开售|有货|下架|上架|供应|销售状态/.test(q))
    return reply('availability', availability(state,q,shop));
  const preference = ranking || /偏好|喜欢|最爱|爱吃|好哪一?口|偏爱|爱点|点过|点的|常点|吃(什么|啥)|点(什么|啥)|菜品|哪一?[款道碗]/.test(q);
  const frequency = /第几次来|常来|常客|老客[户人]?[吗么嘛吧]|是(不是)?老客|来(过|了)?(多少|几)[次回趟]|来得勤|多久来一次|到店频率/.test(q);
  if (frequency || /复购|回头客|回购/.test(q)) {
    if (shop) return reply('retention', report.denominator
      ? '所选日期内，' + report.denominator + ' 位付费会员中有 ' + report.numerator + ' 位至少消费 2 次，复购率为 ' + report.rate + '%。'
      : '没有有效消费会员，复购率暂时无法计算。');
    // 同一天可能有多张小票，只说明消费日期和订单数，不把订单数等同进店次数。
    const days = new Set(ordersInRange(state, 'person').map(day)).size;
    return reply('retention', '所选日期内，这位顾客有 ' + days + ' 天消费，共 ' + stats.count + ' 笔有效会员订单，'
      + (stats.count >= 2 ? '计入复购人数。' : '未计入复购人数。')
      + (preference && stats.count ? stats.summary : ''));
  }
  if (!stats.count) return reply('overview', !shop && !member.joined
    ? '当前顾客尚未入会，仅消费的订单不用于会员画像。' : stats.summary + '可以扩大日期范围再看。');

  const prefix = '所选日期内，' + who + '共 ' + stats.count + ' 单。';
  if (/多久|几天没|上一?[次回单笔]|最[后近新]的一?[次单笔]|最[后近新]一[次单笔]|流失|沉睡|最近哪天/.test(q)) {
    const latest = stats.datedOrders[0];
    return reply('recency', who + '在所选日期内最后一次消费是 ' + stats.lastDay
      + (stats.daysAgo === 0 ? '，就在今天。' : '，距今天 ' + stats.daysAgo + ' 天。')
      + (latest ? (latest.dish ? '那单点了' + meal(latest) + '，' : '那单') + '实付 ' + yuan(latest.paid) + '。' : ''));
  }
  const mentioned = mentionedItems(state.menu || menu,q);
  if (mentioned.length) {
    const names = new Set(mentioned.map(d => d.name));
    const rows = ordersInRange(state, scope).filter(row => names.has(row.dish));
    const counts = mentioned.map(({name,label}) => (label||name) + ' ' + rows.filter(row => row.dish === name).length + ' 单');
    return reply('products', prefix + counts.join('、') + '。'
      + (rows.length && /口味|辣/.test(q) ? distribution(rank(rows, row => row.taste), rows.length, '口味') : ''));
  }
  if (/变化|趋势|对比|相比|环比|增加|减少|变多|变少|涨|降/.test(q)) return reply('trend', trend(state, scope));
  if (/推荐|建议|下次|搭配|怎么介绍|再来/.test(q))
    return reply('recommendation', shop ? prefix + topLine(stats.dishes, '菜品') : suggestion(state, stats));
  const timing = /几点|什么时候|时段|时间|何时|早餐|午餐|晚餐|中午|晚上|下午|夜宵/.test(q);
  const periods = timing ? distribution(stats.periods, stats.count, '时段') : '';
  if (/口味|辣|味道|原味|清淡/.test(q)) {
    const chosen = tastes.filter(name => q.includes(name));
    const detail = chosen.length ? chosen.map(name => name + '有 ' + (stats.tastes.find(x => x.name === name)?.count || 0) + ' 单。').join('')
      : distribution(stats.tastes, stats.count, '口味');
    const result = reply('taste', prefix + periods + detail + (!shop && stats.tastes[0]?.count === 1 ? '还看不出稳定偏好。' : ''));
    if (timing) result.extraIntent = 'timing';
    return result;
  }
  if (timing) return reply('timing', prefix + periods);
  if (preference) return reply('preferences', prefix + stats.summary);
  if (/金额|花了|实付|消费|客单|总额|营业额|多少(钱|次|笔|单)|几(次|笔|单)|均价/.test(q))
    return reply('spending', prefix + '实付合计 ' + yuan(stats.paid) + '，平均每单 ' + yuan(stats.average) + '。');
  if (/画像|概况|概览|总结|分析|情况|特征|特点/.test(q))
    return reply('overview', prefix + '平均每单 ' + yuan(stats.average) + '。' + stats.summary);
  return help();
}
module.exports = {buildPortrait, answerLocal};
