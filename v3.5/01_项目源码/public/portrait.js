'use strict';

// 历史只留在当前页面内。切换身份、时间范围、账本或数据有变化时，不沿用旧答案。
let chatSession;
const analysisLabels={preferences:'常点菜品',taste:'口味',timing:'用餐时段',recency:'最近消费',
  recommendation:'到店推荐',contact:'授权核对',availability:'当日供应',products:'单品统计',spending:'实付与客单价',
  trend:'分段对比',retention:'复购',overview:'会员概览',unsupported:'可问范围'};
function chatKey(){
  return [data.generation,memberId,data.report.from,data.report.to,data.revision].join('/');
}
function ensureChat(){
  if(chatSession?.key!==chatKey())chatSession={key:chatKey(),history:[],busy:false};
}
function valuesBlock(label,value,sub){
  return `<div><span>${label}</span><strong>${value}</strong><small>${sub}</small></div>`;
}
function visitStrip(){
  const {from,to}=data.report;
  const days=1+(Date.parse(to)-Date.parse(from))/86400000;
  const span=Math.ceil(days/31);
  const bars=Array.from({length:Math.ceil(days/span)},()=>0);
  const dates=new Set();
  for(const order of data.orders){
    const day=order.time.slice(0,10);
    if(!data.member.joined||order.guest||order.status!=='paid'||day<from||day>to)continue;
    dates.add(day);bars[Math.floor((Date.parse(day)-Date.parse(from))/(span*86400000))]++;
  }
  if(!dates.size)return '';
  return `<div class="visitStrip">
    <p>消费分布 <span>共 ${dates.size} 天有消费 · 每格 ${span} 天</span></p>
    <div class="stripBars" role="img" aria-label="${dates.size} 天有消费，按时间从早到晚排列">
      ${bars.map((count,i)=>`<span class="${count?'hasMeal':''}" title="${shiftDay(from,span*i)}${span>1?' 至 '+shiftDay(from,Math.min(days,span*(i+1))-1):''} · ${count} 单"></span>`).join('')}
    </div>
    <div class="stripDates"><span>${date(from)}</span><span>${date(to)}</span></div>
  </div>`;
}
function portraitHero(){
  const m=data.member,p=data.portrait.person;
  const opted=Object.values(data.offerings).filter(r=>r.channel);
  const summary=opted.length>1?opted.length+' 道':opted.length?channelLabel[opted[0].channel]:'未订阅';
  const when=p.daysAgo===0?'今天':p.daysAgo===null?'—':p.daysAgo+' 天前';
  const note=!m.joined?'尚未入会，散客消费不会生成个人偏好。':p.summary;
  return `<article class="profileHero">
    <div class="identityLine">
      <div class="sealAvatar" aria-hidden="true">${safe([...m.name][0])}</div>
      <div><h2>${safe(m.name)} <code>${safe(m.id)}</code></h2>
        <p>${m.joined?date(m.joined)+' 入会　·　'+m.points+' 积分':'非会员'}</p></div>
      <div class="profilePermissions">
        <a href="#remind">到店提醒　<span class="permit">${channelsText(m)||'未订阅'}</span></a>
        <a href="#festival">菜品开售　<span class="roePermit">${summary}</span></a>
      </div>
    </div>
    <div class="profileValues">
      ${valuesBlock('会员消费',p.count+' 单',p.count>=2?'本期已复购':p.count?'本期仅一单':'暂无有效订单')}
      ${valuesBlock('平均每单',p.count?money(p.average):'—','合计 '+money(p.paid))}
      ${valuesBlock('期内最后到店',when,date(p.lastDay)||'暂无日期')}
    </div>
    ${opted.length?`<div class="optedDishes">${opted.map(r=>`<button data-act="pickDish" data-dish="${safe(r.dish)}">${safe(itemTitle(r))} · ${channelLabel[r.channel]} ${icon('right')}</button>`).join('')}</div>`:''}
    ${visitStrip()}
    <div class="flavourNote">${icon('book')}<div>${safe(note)}</div></div>
  </article>`;
}
function rankRows(rows,count,kind){
  if(!rows.length)return '<p class="hint blankRank">暂无记录</p>';
  return `<div class="rankList ${kind}">${rows.map(item=>`<div class="rankRow">
    <span>${safe(item.name)}</span><progress aria-label="${safe(item.name)}，${item.count} 单，共 ${count} 单" value="${item.count}" max="${count}"></progress>
    <b>${item.count} 单</b></div>`).join('')}</div>`;
}
function patterns(){
  const {person:p,shop:s}=data.portrait;
  return `<div class="stack patternStack">
    <section class="panel">
      <div class="sectionHead"><h2>${icon('chart')}点单偏好</h2><span class="muted">按有效订单计数</span></div>
      <div class="splitRank">
        <div><h3>常点菜品</h3>${rankRows(p.dishes,p.count,'foods')}</div>
        <div><h3>常选口味</h3>${rankRows(p.tastes,p.count,'flavours')}</div>
      </div>
      <div class="mealTime">${icon('clock')}<b>到店时段</b>${p.periods.map(v=>`<span>${safe(v.name)} ${v.count} 单</span>`).join('')||'<span>暂无记录</span>'}</div>
    </section>
    <section class="panel">
      <div class="sectionHead"><h2>${icon('list')}最近会员消费</h2><a class="link" href="#cash">核对订单 ${icon('right')}</a></div>
      ${p.datedOrders.map(order=>`<div class="ticketRow"><div><b>${safe(order.dish)||'未记录菜品'}</b>　${safe(order.taste)}
        <small>${order.time}　·　${safe(order.orderId)}</small></div><strong>${money(order.paid)}</strong></div>`).join('')
        ||'<p class="muted">所选日期内没有可展示的会员消费。</p>'}
    </section>
  </div>
  <section class="panel shopRank">
    <div class="sectionHead"><h2>${icon('store')}全店会员偏好</h2><a class="link" href="#report">复购看板 ${icon('right')}</a></div>
    <p class="muted">${data.report.denominator} 位会员 · ${s.count} 单 · 复购率 ${data.report.rate===null?'—':data.report.rate+'%'}</p>
    ${rankRows(s.dishes,s.count,'foods')}
    <h3>口味分布</h3>
    ${rankRows(s.tastes,s.count,'flavours')}
  </section>`;
}
function chatBody(){
  const history=chatSession.history;
  if(!history.length)return `<div class="greeting"><b>想了解${safe(data.member.name)}的点单习惯？</b>
    <p>可以问我喜欢什么、多久没来，或看看全店哪款面更受欢迎。</p></div>`;
  return history.map(turn=>`<div class="chatTurn">
    <div class="questionBubble">${safe(turn.question)}</div>
    ${turn.pending?'<div class="thinking" role="status">正在本机分析，首次加载模型可能需要几秒…</div>':
      turn.error?`<div class="red">${safe(turn.error)}</div>`:
      `<div class="answerBubble"><p>${safe(turn.answer)}</p>
      ${turn.suggestion?`<p class="modelAdvice"><b>AI 建议</b>　${safe(turn.suggestion)}</p>`:''}
      <small>${turn.engine==='model'?'本机 '+safe(turn.model.split(':')[0].replace('qwen','Qwen '))+' · 智能体':safe(turn.reason||'本地账本查询')}　/　${turn.scope==='shop'?'全店会员':safe(data.member.name)}
        · ${turn.tools.map(t=>analysisLabels[t]).filter(Boolean).join('、')}</small></div>`}
    </div>`).join('');
}
function assistantCard(){
  const quick=['平时喜欢吃什么？','多久没来了？',space==='fish'?'能发鱼籽面开售提醒吗？':'下次推荐哪道面？','全店哪道菜卖得好？'];
  if(space==='fish')quick[1]='他预订了什么？';
  return `<section class="panel adviser">
    <div class="sectionHead"><h2><img src="/mark.svg" alt="" width="29" height="29">店小二 · 智能问答</h2>
      <button type="button" class="link" data-act="clearChat">清空对话</button></div>
    <div class="chatLog" role="log" aria-label="智能体回答" aria-live="polite">${chatBody()}</div>
    <div class="quickAsk">${quick.map(q=>`<button type="button" data-act="ask" data-q="${q}">${q}</button>`).join('')}</div>
    <form id="askForm"><input name="question" id="askText" required maxlength="180" autocomplete="off"
      aria-label="向店小二提问" placeholder="例如，通常几点来，喜欢辣吗？">
      <button class="primary" type="submit">提问 ${icon('right')}</button>
    </form>
    <div class="modelLine"><label><input id="useModel" type="checkbox" ${get('model','on')==='on'?'checked':''}>本机 Qwen</label><span>只读分析 · 不发送消息</span></div>
  </section>`;
}
function portraitPage(){
  ensureChat();
  return periodSelector()+`<div id="portraitMain">
    ${portraitHero()}${assistantCard()}${patterns()}</div>
    <p class="hint portraitHint">统计范围与复购看板一致。散客、退款及取消的订单不计入，未记录的菜品和口味不参与排名。模型不可用时按本地账本查询。</p>`;
}
function drawChat(){
  const log=$('.chatLog');
  if(!log)return;
  log.innerHTML=chatBody();log.scrollTop=log.scrollHeight;
  for(const button of document.querySelectorAll('.adviser button'))button.disabled=chatSession.busy;
}
function refreshPortrait(){
  ensureChat();
  const holder=document.createElement('template');
  holder.innerHTML=portraitHero()+patterns();
  for(const key of ['.profileHero','.patternStack','.shopRank'])$('#portraitMain '+key).replaceWith(holder.content.querySelector(key));
  drawChat();
}
async function askAdvisor(question){
  const session=chatSession;
  if(!question||!session||session.busy||busy||loading||session.key!==chatKey())return;
  const turn={question,pending:true};
  session.history.push(turn);session.history=session.history.slice(-8);
  session.busy=true;$('#askText').value='';drawChat();
  try{
    // 范围切换式追问只复用上一轮的分析主题，不复用旧答案。
    const last=session.history.at(-2);
    let query=question;
    if(last?.intent&&/^(那|那么)?(全店|店里|他|她|这个人|这位顾客|个人)(的呢|呢|怎么样)[？?。]?$/.test(question)){
      const prompt={preferences:'常点什么',taste:'偏好什么口味',timing:'一般什么时候来',recency:'最近一单是什么',
        recommendation:'推荐什么',contact:'能发提醒吗',spending:'客单价多少',trend:'消费变化如何',retention:'复购情况',overview:'画像概览'}[last.intent];
      if(prompt)query=(/全店|店里/.test(question)?'全店':'这位顾客')+prompt+'？';
    }
    const result=await api('ask',{space,memberId,generation:data.generation,revision:data.revision,question:query,
      from:data.report.from,to:data.report.to,model:$('#useModel').checked});
    Object.assign(turn,result);
  }catch(e){
    turn.error=e.code?e.message:'问答暂时不可用，请检查本机服务。';
    if(e.code==='STALE'&&session===chatSession){toast(e.message,true);await checkSync();}
  }finally{
    turn.pending=false;session.busy=false;
    if(session===chatSession&&session.key===chatKey())drawChat();
  }
}
document.addEventListener('submit',event=>{
  if(event.target.id!=='askForm')return;
  event.preventDefault();askAdvisor($('#askText').value.trim());
});
document.addEventListener('click',event=>{
  const button=event.target.closest('.adviser button');
  if(!button||!chatSession||chatSession.busy)return;
  if(button.dataset.act==='ask')askAdvisor(button.dataset.q);
  if(button.dataset.act==='clearChat'){chatSession.history=[];drawChat();}
});
document.addEventListener('change',event=>{
  if(event.target.id==='useModel')save('model',event.target.checked?'on':'off');
});
