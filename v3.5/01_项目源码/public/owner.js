'use strict';
const nav=[['cash','收银核销','store'],['portrait','顾客画像','user'],['remind','到店提醒','bell'],['festival','菜品管理','list'],['report','复购看板','chart']];
const selectedDish=new Map();
const dishKey=()=>space+'/'+data.generation;
function currentDish(){
  const chosen=selectedDish.get(dishKey());
  return chosen&&Object.hasOwn(data.offerings,chosen)?chosen:data.menu[0].name;
}
const managedOffer=()=>data.offerings[currentDish()];
function keepChoice(top,show=true){
  restoreMenuScroll($('.dishChooser'),$('.dishChooser [aria-pressed=true]'),top,show);
}
function chooseDish(dish){
  if(!Object.hasOwn(data.offerings,dish))return;
  selectedDish.set(dishKey(),dish);
  if(route()!=='festival'){location.hash='#festival';return;}
  const host=$('#stockBoard');
  const top=$('.dishChooser')?.scrollTop;
  host.innerHTML=stockBoard();
  keepChoice(top);
  $('#planName').textContent=dishTitle(dish);
  loadPlan();
  host.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true});
}
const route=()=>nav.some(x=>x[0]===location.hash.slice(1))?location.hash.slice(1):'cash';
const channelsText=m=>m.channels.map(c=>channelLabel[c]).join('、');
const excludedReason=o=>o.guest?'散客消费'+(o.status!=='paid'?' · '+statusLabel[o.status]:''):statusLabel[o.status];
function options(){
  return data.members.map(m=>`<option value="${m.id}" ${m.id===memberId?'selected':''}>${safe(m.name)}　${m.id}${m.joined?'':' · 未入会'}</option>`).join('');
}
function memberControl(){
  return `<div class="picker"><label for="identity">${icon('user')}当前顾客</label>
    <select id="identity" aria-label="当前顾客">${options()}</select>
    <button class="outline small" data-act="lookup">查找会员</button>
  </div>`;
}
function render({quiet=false,prior}={}){
  const view=route(),m=data.member,menuTop=prior?.generation===data.generation?$('.dishChooser')?.scrollTop:0;
  $('#book').value=space;$('#reset').hidden=space==='own';
  $('#reset').title=$('#reset').ariaLabel=space==='fish'?'重置开售演示':space==='mini'?'重置三人抽测':'重置演示账本';
  if(quiet&&view==='cash'&&prior&&draft?.dish&&!notice){
    const before=prior.offerings[draft.dish],after=data.offerings[draft.dish];
    if(before?.revision!==after?.revision||before?.reservation?.id!==after?.reservation?.id||
        before?.reservation?.state!==after?.reservation?.state){
      draft.amount='';
      toast(after?.reservation?.state==='paid'?'这份预订已转成订单，请核对明细，避免重复收款。':'供应或预订已变化，请重新核对收银金额。');
      quiet=false;
    }
  }
  if(quiet&&view==='cash'&&prior&&JSON.stringify(prior.menu)!==JSON.stringify(data.menu)){
    if(draft?.dish&&!notice) draft.amount='';
    toast('示例价已更新，请再次核对收银金额。');quiet=false;
  }
  if(quiet&&modal.open&&$('#lookupQuery'))lookupResults();
  if(quiet&&prior?.generation===data.generation&&prior?.member.id===m.id){
    if($('#identity')&&JSON.stringify(prior.members)!==JSON.stringify(data.members))$('#identity').innerHTML=options();
    if(view==='cash'&&$('#orderForm')&&m.joined){
      // 同步积分、券和订单。保留实际的收银输入节点、焦点、选区和中文输入法状态。
      const buf=document.createElement('template');buf.innerHTML=cash();
      for(const key of ['aside','.wide'])$('.checkout '+key).replaceWith(buf.content.querySelector(key));
      for(const opt of $('#cashDish').options)if(opt.value){
        const item=data.menu.find(x=>x.name===opt.value);
        opt.textContent=cashLabel(item);
      }
      updateTotals();return;
    }
    if(view==='festival'&&$('#stockBoard')){
      $('#stockBoard').innerHTML=stockBoard();
      keepChoice(menuTop,false);
      $('#planName').textContent=dishTitle(currentDish());
      if(prior.offerings[currentDish()]?.unit!==managedOffer().unit)recalculate();
      return;
    }
    if(view==='portrait'&&$('#portraitMain')){
      refreshPortrait();return;
    }
    if(view==='report'&&$('#rangeForm')){
      const open=[...document.querySelectorAll('.details details[open]')].map(el=>el.dataset.member||'excluded');
      const buf=document.createElement('template');buf.innerHTML=report();
      for(const key of ['.reportHero','.details'])$(key).replaceWith(buf.content.querySelector(key));
      for(const el of document.querySelectorAll('.details details'))el.open=open.includes(el.dataset.member||'excluded');
      return;
    }
    if(view==='remind'&&$('.reminders')&&m.joined){
      const buf=document.createElement('template');buf.innerHTML=reminder();
      $('.reminders').replaceWith(buf.content.firstElementChild);
      return;
    }
  }
  $('#navigation').innerHTML=nav.map(([hash,label,symbol])=>`<a href="#${hash}" ${hash===view?'aria-current="page"':''}>${icon(symbol)}${label}</a>`).join('');
  const title={cash:'收银与核销',portrait:'顾客画像',remind:'到店提醒',festival:'菜品供应与开售提醒',report:'会员复购看板'}[view];
  const subtitle=view==='report'?'门店工作台　/　全店会员':'门店工作台';
  screenEl.innerHTML=`<div class="headline"><div><div class="eyebrow">${subtitle}</div><h1>${title}</h1></div>
    ${view==='report'?`<button data-act="export" class="outline small">${icon('download')}导出核对明细</button>`:view==='festival'?(space==='fish'?'<button class="outline small" data-act="reset">重置开售演示</button>':'<button class="primary small" data-act="fish">三人开售演示</button>'):memberControl()}</div>`+
    (view==='festival'?festival():view==='report'?report():view==='portrait'?portraitPage():!m.joined?needJoin()+(view==='cash'?orderHistoryPanel():''):view==='cash'?cash():reminder());
  if($('#orderForm'))updateTotals();
  if($('#roePlan')){keepChoice(menuTop);loadPlan();}
}
function needJoin(){
  return `<section class="panel prejoin"><div class="badge">${icon('shield')} 等待顾客自主选择</div>
    <h2>${safe(data.member.name)}尚未入会</h2>
    <p>顾客可以仅消费，之后再自行补入会。散客消费不计积分，也不用于会员画像。</p>
    <button class="primary" data-act="lookup">查询其他会员</button>
  </section>`;
}
function lookupResults(){
  const term=$('#lookupQuery').value.trim().toLowerCase();
  const items=data.members.filter(m=>m.id.toLowerCase().includes(term)||m.name.toLowerCase().includes(term));
  $('#lookupResults').innerHTML=items.map(m=>`<button type="button" class="lookupItem" data-act="select" data-id="${m.id}">
    <span><b>${safe(m.name)}</b><code>${m.id}</code></span><span class="badge ${m.joined?'green':''}">${m.joined?'已入会':'未入会'}</span>
  </button>`).join('')||'<p class="muted">未找到匹配的顾客。请核对双方账本及编号。</p>';
}
function showLookup(){
  show('按编号或昵称查找会员',`<input id="lookupQuery" type="search" maxlength="40" autocomplete="off" placeholder="输入会员编号或虚构昵称，如 G001" aria-label="搜索会员编号或昵称">
    <div id="lookupResults"></div>`);
  lookupResults();$('#lookupQuery').focus();
}
function newDraft(){draft={orderId:orderId(),amount:'',coupon:'',dish:'',taste:''};notice=null;}
function cashLabel(item){
  const r=data.offerings[item.name];
  return itemTitle(item)+' · ¥'+item.price/100+'/'+r.unit+(r.enabled&&r.status==='pending'?'':' · '+statusTitle(r));
}
function cash(){
  const m=data.member;
  if(!draft)newDraft();
  const done=notice&&!notice.bad;
  return `<div class="twoCols checkout">
    <section class="panel orderPanel">
      <div class="sectionHead"><h2>${icon('store')}录入消费</h2><button class="link" data-act="prices">改示例价</button></div>
      ${space==='fish'?'<p class="muted">初始两款为 2024 历史参考价，非现价</p>':''}<form id="orderForm" autocomplete="off">
        <div class="fields orderChoices">
          <label>菜品<select name="dish" id="cashDish" ${done?'disabled':''}><option value="">仅记金额</option>${data.menu.map(item=>`<option value="${safe(item.name)}" ${draft.dish===item.name?'selected':''}>${safe(cashLabel(item))}</option>`).join('')}</select></label>
          <label>口味<select name="taste" id="cashTaste" ${done?'disabled':''}><option value="">未记录</option>${data.tastes.map(t=>`<option ${t===draft.taste?'selected':''}>${safe(t)}</option>`).join('')}</select></label>
        </div>
        <label for="amount">消费金额（元）</label>
        <div class="amountBox"><span>¥</span><input id="amount" name="amount" inputmode="decimal" placeholder="0.00" maxlength="8" required value="${safe(draft.amount)}" ${done?'readonly':''}></div>
        <div class="fields">
          <label>订单号<input id="order" name="orderId" maxlength="40" required value="${safe(draft.orderId)}" ${done?'readonly':''}></label>
          <label>生日券号（可选）<input id="coupon" name="coupon" maxlength="40" placeholder="输入或选择生日券" value="${safe(draft.coupon)}" ${done?'readonly':''}></label>
        </div>
        <div id="totals"></div>
        ${notice?`<div class="statusBox ${notice.bad?'warn':''}" role="status">${icon(notice.bad?'shield':'check')}<div><b>${notice.bad?'本次未入账':'结账完成'}</b> ${safe(notice.message)}</div></div>`:''}
        ${done?`<button type="button" class="primary full" data-act="next">再记一笔 ${icon('plus')}</button>`:
          `<button type="submit" class="primary full" id="settle">确认记账</button>`}
      </form>
      <p class="hint">模拟结账。菜单为示例价，收银金额可改。同一订单号只记一次。</p>
    </section>
    <aside class="stack">
      <section class="panel">
       <div class="sectionHead"><h2>${icon('user')}${safe(m.name)}</h2><code>${m.id}</code></div>
       <div class="stats"><div>积分余额<strong>${m.points}</strong></div><div>有效消费<strong>${data.orders.filter(o=>o.status==='paid'&&!o.guest).length} 笔</strong></div></div>
       <div class="accountFoot"><button class="link" data-act="ledger">核对积分流水 ${icon('right')}</button>
       <span class="muted syncConsent">到店提醒 · ${m.channels.length?channelsText(m)+'已授权':'未订阅'}</span></div>
      </section>
      <section class="panel">
        <div class="sectionHead"><h2>${icon('ticket')}会员生日券</h2><button class="link" data-act="rules">核销规则</button></div>
        ${data.coupons.map(c=>voucher(c,true)+`<div class="hint">${couponLabel[c.state]}${c.state==='ready'?'，点击使用后与消费一起核销。':'，填入券号可核验拦截。'}</div>`).join('')}
      </section>
    </aside>
    ${orderHistoryPanel()}</div>`;
}
function orderHistoryPanel(){
  return `<section class="panel wide orderHistory">
      <div class="sectionHead"><h2>${icon('list')}订单明细</h2><span class="muted">${data.orders.length} 笔订单</span></div>
      ${data.orders.length?data.orders.map(o=>`<div class="orderRow">
        <div><b>${safe(itemTitle(o))||'未记录菜品'}${o.taste?' · '+safe(o.taste):''}</b><code>${o.orderId}</code>${supplierNote(o)}<small>${o.time}</small></div>
        <div><b>实付 ${money(o.paid)}</b><small>原价 ${money(o.gross)}　抵扣 ${money(o.discount)}</small></div>
        <div><span class="badge ${o.status==='paid'?'green':''}">${statusLabel[o.status]}</span><small>${o.guest?'散客 · 不计积分':o.coupon?'券号 '+o.coupon:'未用券'}${o.closedAt?'　'+tick(o.closedAt):''}</small></div>
        <div class="actions">${data.link&&/^T(?:X?17|18)-/.test(o.orderId)?`<span class="muted">请回 #${o.orderId.startsWith('T18-')?'18':'17'} 查原单</span>`:o.status==='paid'?`<button class="link red" data-act="refund" data-order="${o.orderId}">全额退款</button><button class="link" data-act="cancel" data-order="${o.orderId}">取消订单</button>`:`<span class="muted">${o.guest?'此单未计分':'已冲回 '+o.points+' 分'}</span>`}</div>
      </div>`).join(''):'<p class="muted">暂无订单。完成记账后可在这里全额退款或取消订单。</p>'}
    </section>`;
}
function updateTotals(){
  if(!$('#totals'))return;
  const [unit,frac='']=draft.amount.split('.');
  const valid=/^\d{1,5}(\.\d{1,2})?$/.test(draft.amount);
  const gross=valid?Number(unit)*100+Number(frac.padEnd(2,'0')):0;
  const finished=notice&&!notice.bad;
  const code=draft.coupon.trim().toUpperCase(),c=data.coupons.find(x=>x.code===code);
  const discount=finished?notice.discount:(gross>=data.rule.threshold && c?.state==='ready'?data.rule.discount:0);
  const pay=gross-discount;
  $('#totals').innerHTML=`<div><span>生日券抵扣</span><b>${money(discount)}</b></div><div><span>${finished?'已积':'预计积分'}</span><b>+${Math.floor(pay/100)}</b></div><div><span>${finished?'实付金额':'应付金额'}</span><b>${money(pay)}</b></div>`;
  if($('#settle')){
    const r=data.offerings[draft.dish];
    const why=r&&!canOrder(r)?'该菜'+statusTitle(r)+'，暂不可结账':currentReservation(r)?'有预订，请顾客本人确认结账':'';
    $('#settle').disabled=Boolean(why);
    $('#settle').textContent=why||(code?'确认记账并核销生日券':'确认记账');
    if(r?.supplier)$('#totals').insertAdjacentHTML('beforeend',supplierNote(r));
  }
}
function reminder(){
  const m=data.member,n=data.messages.filter(x=>x.state==='queued').length;
  return `<div class="twoCols reminders">
    <section class="panel">
      <div class="sectionHead"><h2>${icon('bell')}模拟到店提醒</h2><span class="badge ${m.channels.length?'green':''}">${m.channels.length?'已授权'+channelsText(m):'未订阅'}</span></div>
      <blockquote>${safe(data.content)}</blockquote>
      ${['wechat','sms'].map(id=>`<div class="channel">
        <div><b>${channelLabel[id]}</b><small>${m.channels.includes(id)?'已同意':'未授权'}</small></div>
        <div class="actions"><button class="outline small" data-act="queue" data-channel="${id}">加入队列</button>
        <button class="${m.channels.includes(id)?'primary':'outline'} small" data-act="send" data-channel="${id}">模拟发送</button></div>
      </div>`).join('')}
      <p class="hint">未同意的渠道会被拦截。此处只模拟到店提醒，不会联系任何人。</p>
    </section>
    <section class="panel">
      <div class="sectionHead"><h2>${icon('shield')}顾客授权记录</h2><span class="muted">仅可查看</span></div>
      <p class="muted">${safe(m.name)}（${m.id}）的提醒偏好仅由顾客本人更改。</p>
      <div class="audit">
        ${data.consents.map(c=>`<div><b>${c.action==='subscribe'?'同意':'退订'}${channelLabel[c.channel]}提醒</b><small>${c.time}　授权版本 ${c.revision}</small></div>`).join('')}
        <div><b>本人入会，渠道分别授权</b><small>${m.joined}</small></div>
      </div>
    </section>
    <section class="panel wide">
      <div class="sectionHead"><h2>${icon('clock')}队列与发送记录</h2><span class="muted">待执行 ${n}　模拟已发 ${data.messages.filter(m=>m.state==='sent').length}　已拦截 ${data.messages.filter(m=>m.state==='blocked').length}</span></div>
      ${data.messages.length?data.messages.map(job=>`<div class="jobRow">
        <div><b>#${job.job}　${channelLabel[job.channel]}</b><small>${job.createdAt}</small>${job.requestId?`<small>操作号 ${safe(job.requestId.slice(0,8))}</small>`:''}</div>
        <span class="badge ${job.state==='sent'?'green':job.state==='blocked'?'orange':''}">${jobLabel[job.state]}</span>
        <div>${safe(job.reason)}<small>加入时授权版本 ${job.revision}${job.processedAt?'　处理于 '+tick(job.processedAt):''}</small></div>
        ${job.state==='queued'?`<button class="primary small" data-act="dispatch" data-job="${job.job}">复核并执行</button>`:
           `<span class="muted">${job.state==='sent'?'模拟完成':'未发送'}</span>`}
      </div>`).join(''):'<p class="muted">还没有记录。加入队列后，只有再次通过授权检查才能模拟发送。</p>'}
    </section>
  </div>`;
}
function periodSelector(){
  const r=data.report;
  const shortcuts=[['本月',data.today.slice(0,8)+'01'],['近 7 天',shiftDay(data.today,-6)],['近 30 天',shiftDay(data.today,-29)]];
  return `<section class="panel period">
     <div class="actions">${shortcuts.map(([label,start])=>`<button class="range ${start===r.from&&data.today===r.to?'chosen':''}" data-act="range" data-day="${start}">${label}</button>`).join('')}</div>
     <form id="rangeForm"><input type="date" name="from" min="1900-01-01" max="2199-12-31" value="${r.from}" required aria-label="开始日期"><span>至</span><input type="date" name="to" min="1900-01-01" max="2199-12-31" value="${r.to}" required aria-label="结束日期"><button type="submit" class="outline small">查询</button></form>
   </section>`;
}
function reportGuide(){
  return `<section class="crosscheck">
    <div><b>${space==='mini'?'三人抽测 · 临时账本':'现场核账'}</b>
    <p>${space==='mini'?'展开南星，点 A-102 的全退，核对分子变化。重置只恢复本账本，关闭服务后清空。':'可切换至独立的三人抽测账本，核对一人复购、全退和空周期。'}</p></div>
    <div class="actions">${space==='mini'?'<button class="outline small" data-act="emptyRange">查看空周期</button>':'<button class="outline small" data-act="mini">试算三人复购</button>'}
    <button class="outline small" data-act="trace">查看计算路径</button></div>
  </section>`;
}
function report(){
  const r=data.report;
  return reportGuide()+periodSelector()+`<section class="reportHero">
     <div class="gauge">
       <svg viewBox="0 0 110 110" aria-hidden="true"><circle cx="55" cy="55" r="48" class="base"/><circle cx="55" cy="55" r="48" class="part" pathLength="100" stroke-dasharray="${r.rate??0} 100" transform="rotate(-90 55 55)"/></svg>
       <span><b>${r.rate===null?'—':r.rate+'%'}</b>会员复购率</span>
     </div>
     <div class="metricMain">
       <h2>${r.denominator?`${r.numerator} 人复购 / ${r.denominator} 人消费`:'暂无有效消费'}</h2>
       <p>周期内至少消费 2 次的会员人数 ÷ 至少消费 1 次的会员人数。</p>
       <small>北京时间，包含起止日。按会员号去重，散客、取消及全额退款不计。</small>
     </div>
     <div class="reportMeta"><span>有效订单 <b>${r.effectiveCount} 笔</b></span><span>有效实付 <b>${money(r.grossPaid)}</b></span><span>已排除 <b>${r.excluded.length} 笔</b></span></div>
   </section>
   <section class="panel details">
     <div class="sectionHead"><h2>${icon('list')}复购明细</h2><span class="muted">${date(r.from)} 至 ${date(r.to)}</span></div>
     ${r.excluded.length?`<details class="excluded"><summary>已排除 ${r.excluded.length} 笔订单，查看原因</summary>${r.excluded.map(o=>`<div class="trace"><code>${o.memberId} / ${o.orderId}</code><span>${o.time}</span><span>${money(o.paid)}</span><strong>${excludedReason(o)}</strong></div>`).join('')}</details>`:''}
     <div class="reportList">
       ${r.details.length?`<div class="reportHead"><span>会员 / 编号</span><span>有效订单</span><span>实付合计</span><span>统计归属</span></div>`:''}
       ${r.details.map((row,i)=>`<details class="reportItem" data-member="${row.memberId}" ${i===0?'open':''}>
         <summary><span>${safe(row.name)} <code>${row.memberId}</code></span><span>${row.orders.length} 笔</span><span>${money(row.paid)}</span>
          <span class="badge ${row.orders.length>1?'green':''}">${row.orders.length>1?'复购 · 分子及分母':'单次 · 仅分母'}</span></summary>
          ${row.orders.map(o=>`<div class="trace"><code>${o.orderId}</code><span>${o.time}</span><span>${money(o.paid)}</span>${space==='mini'?`<button class="link red" data-act="reverseSample" data-order="${o.orderId}" data-id="${o.memberId}">全退</button>`:'<span>有效</span>'}</div>`).join('')}
       </details>`).join('')||'<div class="empty">所选周期没有有效订单，复购率不计算。</div>'}
     </div>
   </section>`;
}
function download(){
  const r=data.report;
  const rows=[['起始日','结束日','会员编号','订单号','时间','实付元','计入有效消费','归属或排除理由','菜品','口味']];
  const append=(o,reason)=>rows.push([r.from,r.to,o.memberId,o.orderId,o.time,(o.paid/100).toFixed(2),o.status==='paid'&&!o.guest?'是':'否',reason,itemTitle(o),o.taste]);
  for(const row of r.details)for(const order of row.orders)append(order,row.orders.length>=2?'分子及分母':'仅分母');
  r.excluded.forEach(o=>append(o,excludedReason(o)));
  const url=URL.createObjectURL(new Blob(['\uFEFF',rows.map(row=>row.map(s=>'"'+(/^[=+@\-\t\r]/.test(s)?"'":"")+s.replaceAll('"','""')+'"').join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download='复购核对_'+r.from+'_'+r.to+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1500);
}

function confirmAction(action,id){
  const reset=action==='reset';
  const title=reset?(space==='fish'?'重置开售演示':space==='mini'?'重置三人抽测':'重置演示账本'):action==='refund'?'全额退款':'取消订单';
  show('确认'+title+'？',`<p>${reset?'将清除当前账本新增的菜品、自定义状态、身份、订单、改价和提醒，恢复虚构样例。其他账本不受影响。':
    data.orders.find(o=>o.orderId===id)?.guest?'散客订单 '+safe(id)+' 将关闭，此单未计积分。':
    '订单 '+safe(id)+' 将冲回原积分并退出复购统计。已使用的券退回，原有效期不变。'}</p>
    <div class="actions end"><button class="outline" data-act="close">返回</button>
    <button class="danger" data-act="approve" data-kind="${action}" data-order="${safe(id)}">确认${title}</button></div>`);
}
document.addEventListener('click',async e=>{
  const button=e.target.closest('[data-act]');
  if(!button||busy)return;
  const {act,channel,code,order,job,kind,day}=button.dataset;
  if(e.detail>1&&['queue','send','dispatch'].includes(act))return;
  switch(act){
    case 'newItem':return editItem();
    case 'editItem':return editItem(managedOffer());
    case 'toggleItem':return confirmToggle(managedOffer());
    case 'confirmToggle':return mutate('menuEnable',{name:button.dataset.name,enabled:button.dataset.enable==='yes',expectedRevision:Number(button.dataset.revision)});
    case 'managePresets':return editPresets();
    case 'removePreset':{
      const x=data.presets.find(v=>v.id===Number(button.dataset.id));
      if(!x)return toast('状态列表已变更，请重新打开。',true);
      return show('移除自定义状态？',`<p>移除「${safe(x.label)}」后，已使用该状态的菜品保持原样。以后不能再从列表选用它。</p><div class="actions end"><button data-act="close" class="outline">取消</button><button data-act="deletePreset" class="danger" data-id="${x.id}">确认移除</button></div>`);
    }
    case 'deletePreset':return mutate('presetRemove',{presetId:Number(button.dataset.id)});
    case 'usePreset':{
      const x=data.presets.find(v=>v.id===Number(button.dataset.id)),r=managedOffer();
      if(!x||!r.enabled)return toast('请刷新供应状态后再试。',true);
      if(x.status==='agency')return agencyDialog(r,x);
      return mutate('supply',{dish:r.dish,menuRevision:r.menuRevision,status:x.status,presetId:x.id,expectedRevision:r.revision});
    }
    case 'pickDish':return chooseDish(button.dataset.dish);
    case 'agency':return agencyDialog(managedOffer());
    case 'fish':$('#book').value='fish';$('#book').dispatchEvent(new Event('change'));return;
    case 'supply':return mutate('supply',{dish:currentDish(),menuRevision:managedOffer().menuRevision,status:button.dataset.status,expectedRevision:managedOffer().revision});
    case 'roeQueue':return mutate(act,{dish:currentDish(),expectedRevision:managedOffer().revision});
    case 'roeDispatch':return mutate(act,{dish:currentDish(),batch:Number(button.dataset.batch),expectedRevision:managedOffer().revision});
    case 'scenario':return loadPlan(button.dataset.which);
    case 'verifyRoe':await changeMember(button.dataset.id);location.hash='#cash';return;
    case 'mini':
      $('#book').value='mini';$('#book').dispatchEvent(new Event('change'));return;
    case 'emptyRange':
      from=to=shiftDay(data.today,1);return refresh();
    case 'reverseSample':{
      if(space!=='mini')return;
      const row=data.report.details.find(x=>x.memberId===button.dataset.id);
      const line=row?.orders.find(x=>x.orderId===order);
      if(!line)return toast('订单有变化，请刷新。',true);
      return show('确认全退这笔模拟订单？',`<p>${safe(row.name)} · ${safe(order)} · ${money(line.paid)}，将冲回 ${line.points} 积分，并重新统计复购。</p>
      <div class="actions end"><button class="outline" data-act="close">返回</button><button class="danger" data-act="approveSample" data-order="${order}" data-id="${row.memberId}">确认全退</button></div>`);
    }
    case 'approveSample':
      if(space==='mini')return mutate('refund',{orderId:order,memberId:button.dataset.id});
      return;
    case 'trace':{
      const r=data.report;
      return show('复购率是怎样算出的',`<div class="ruleText">
        <b>① 按北京时间取单</b><p>${r.from} 至 ${r.to} 共 ${r.effectiveCount+r.excluded.length} 笔，排除散客、退款和取消共 ${r.excluded.length} 笔。</p>
        <b>② 按会员编号合并</b><p>有效 ${r.effectiveCount} 笔，实付 ${money(r.grossPaid)}。消费会员 ${r.denominator} 人，至少两单的有 ${r.numerator} 人。</p>
        <b>③ 核对统计</b><p>${r.denominator?r.numerator+' ÷ '+r.denominator+' = '+r.rate+'%':'没有付费会员，复购率暂不计算。'} 展开会员行可按单号逐笔检查。</p>
        <b>本次数据路径</b><p>server.js · makeListener → business.js · Book.state → Book.report → public/owner.js · report / download。报表和 CSV 共用本次查询，金额按整数分累计。</p></div>`);
    }
    case 'prices':
      show('调整示例菜单',`<form id="priceForm"><p class="muted">仅影响本账本后续点单。金额为演示假设，历史实付及积分保留。</p>
        <label>菜品<select id="priceDish" name="dish">${data.menu.map(x=>`<option value="${safe(x.name)}" data-price="${x.price}" data-menu="${x.menuRevision}">${safe(itemTitle(x))}　${money(x.price)}</option>`).join('')}</select></label>
        <label>示例单价（元）<input id="newPrice" name="amount" required inputmode="decimal" maxlength="8" value="${(data.menu[0].price/100).toFixed(2)}"></label>
        <button type="submit" class="primary full">保存示例价</button></form>`);return;

    case 'lookup':return showLookup();
    case 'select':modal.close();return changeMember(button.dataset.id);
    case 'ledger':return show(safe(data.member.name)+'的积分流水',ledger());
    case 'send':case 'queue':return mutate(act,{channel});
    case 'dispatch':return mutate('dispatch',{job:Number(job)});
    case 'use':{
      if(notice&&!notice.bad)newDraft();
      draft.coupon=code;notice=null;render();$('#amount').focus();return;
    }
    case 'next':newDraft();render();$('#amount').focus();return;
    case 'refund':case 'cancel':case 'reset':return confirmAction(act,order);
    case 'approve':return mutate(kind,kind==='reset'?{confirm:true}:{orderId:order},()=>{
      if(kind!=='reset')newDraft();
    });
    case 'range':from=day;to=data.today;return refresh();
    case 'export':return download();
  }
});
document.addEventListener('change',e=>{
  if(busy)return;
  if(e.target.id==='priceDish')$('#newPrice').value=(Number(e.target.selectedOptions[0].dataset.price)/100).toFixed(2);
  if(e.target.id==='identity')changeMember(e.target.value);
});
document.addEventListener('input',e=>{
  if(e.target.id==='lookupQuery')return lookupResults();
  if(e.target.closest('#orderForm') && draft){
    draft[e.target.name]=e.target.value;
    if(e.target.id==='cashDish'&&draft.dish){
      draft.amount=(data.menu.find(i=>i.name===draft.dish).price/100).toFixed(2);
      $('#amount').value=draft.amount;
    }
    if(notice?.bad){notice=null;$('.statusBox')?.remove();}
    updateTotals();
  }
});
document.addEventListener('submit',e=>{
  e.preventDefault();
  if(busy)return;
  const values=Object.fromEntries(new FormData(e.target));
  switch(e.target.id){
    case 'dishEditor':{
      const name=e.target.dataset.name;
      const fields={...values,expectedRevision:Number(e.target.dataset.revision)};
      if(name)fields.name=name;
      return mutate('menuSave',fields,result=>{
        selectedDish.set(dishKey(),result.item.name);
        if(draft?.dish===name&&!notice)draft.amount='';
      });
    }
    case 'presetEditor':return mutate('presetSave',values);
    case 'agencyForm':return mutate('supply',{status:'agency',menuRevision:Number(e.target.dataset.menu),...(Number(e.target.dataset.preset)?{presetId:Number(e.target.dataset.preset)}:{}),dish:e.target.dataset.dish,supplier:values.supplier.trim(),expectedRevision:Number(e.target.dataset.revision)});
    case 'priceForm':return mutate('price',{...values,menuRevision:Number($('#priceDish').selectedOptions[0].dataset.menu),previous:Number($('#priceDish').selectedOptions[0].dataset.price)},()=>newDraft());
    case 'orderForm':{
      if(notice&&!notice.bad)return;
      draft={amount:values.amount.trim(),orderId:values.orderId.trim(),coupon:values.coupon.trim(),dish:values.dish,taste:values.taste};
      return mutate('purchase',{...draft,...(draft.dish?{menuRevision:data.offerings[draft.dish].menuRevision,expectedRevision:data.offerings[draft.dish].revision,reservationSeen:data.offerings[draft.dish].reservation?.id||0,reservationState:data.offerings[draft.dish].reservation?.state||""}:{})},result=>{notice={message:result.message,discount:result.discount,bad:false};});
    }
    case 'rangeForm':
      if(values.from>values.to)return toast('开始日期不能晚于结束日期。',true);
      from=values.from;to=values.to;return refresh();
  }
});

window.addEventListener('hashchange',()=>{window.scrollTo(0,0);refresh();});
init();
function agencyDialog(r,preset){
      show('设置代售 · '+safe(itemTitle(r)),`<form id="agencyForm" data-preset="${preset?.id||0}" data-menu="${r.menuRevision}" data-revision="${r.revision}" data-dish="${safe(r.dish)}">
        <p class="muted">顾客可按当前菜单价购买。供货方会显示在菜单和小票上。仅作本机演示，不涉及第三方结算。</p>
        <label>虚构供货方<input id="supplier" name="supplier" required maxlength="24" autocomplete="off" value="${safe(r.supplier||'')}" placeholder="例如 街坊点心铺"></label>
        <button class="primary full" type="submit">确认代售</button></form>`);
      return $('#supplier').focus();
}
function editItem(item){
  const title=item?'编辑菜品':'新增菜品';
  show(title,`<form class="editCatalog" id="dishEditor" data-name="${safe(item?.dish||'')}" data-revision="${item?.menuRevision||0}">
    <label>菜品名称<input required autocomplete="off" maxlength="24" name="label" placeholder="例如 香菇烧梅" value="${safe(item?.label||'')}"></label>
    <div class="priceUnit">
      <label>每单位价格（元）<input required maxlength="8" inputmode="decimal" autocomplete="off" name="amount" placeholder="如 12.00" value="${item?(item.price/100).toFixed(2):''}"></label>
      <label>销售单位<input required maxlength="6" autocomplete="off" name="unit" placeholder="碗、笼、份" value="${safe(item?.unit||'份')}"></label>
    </div>
    <label>给顾客的说明（选填）<input maxlength="60" name="note" autocomplete="off" placeholder="如 每笼四只，可选不辣" value="${safe(item?.note||'')}"></label>
    <div class="itemSample" aria-live="polite" id="itemSample"></div>
    <p class="muted">${item?'仅修改同一道菜。历史小票保留成交时的菜名与价格，预订和订阅跟随这道菜。换成其他商品请新增。':'保存后为待售。选好销售状态后，顾客才能预订或购买。'}</p>
    <button class="primary full" type="submit">${item?'保存修改':'添加菜品'}</button>
  </form>`);
  updateSample();$('#dishEditor input').focus();
}
function confirmToggle(r){
  const verb=r.enabled?'下架':'恢复';
  show(verb+'「'+safe(itemTitle(r))+'」',`<p>${r.enabled?
    '本菜暂停接单、预订和开售提醒。已排队的提醒会被拦截。已有预订仍可取消，顾客也能退订。':
    '恢复后先回到待售，旧的待发提醒不会自动发送。请重新选择供应状态。'}</p>
    <div class="actions end"><button class="outline" data-act="close">取消</button>
    <button class="${r.enabled?'danger':'primary'}" data-act="confirmToggle" data-name="${safe(r.dish)}" data-revision="${r.menuRevision}" data-enable="${r.enabled?'no':'yes'}">确认${verb}</button></div>`);
}
const ruleSummary={preorder:'可预订，开售后再付款',waiting:'暂不接单，可订阅开售提醒',open:'可直接购买，可生成提醒名单',agency:'按菜单价售卖，需标明供货方',sold:'暂不接单，拦截待发提醒'};
function editPresets(){
  show('自定义销售状态',`<form class="editCatalog" id="presetEditor">
    <label>状态名称<input name="label" required autocomplete="off" maxlength="16" placeholder="例如 十点出笼"></label>
    <label>按哪种规则处理<select name="status">${Object.keys(ruleSummary).map(key=>`<option value="${key}">${saleLabel[key]} · ${ruleSummary[key]}</option>`).join('')}</select></label>
    <label>给顾客的说明（选填）<input name="note" autocomplete="off" maxlength="60" placeholder="例如 预订后请于 10 点到店确认"></label>
    <div class="itemSample" id="itemSample" aria-live="polite"></div>
    <p class="muted">保存到本账本，选中菜品后点状态名称即可应用。名称里的时间不会自动触发切换。</p>
    <button type="submit" class="primary full">保存为常用状态</button>
    </form>
    ${data.presets.length?`<div class="savedRules"><h3>已保存的状态</h3>${data.presets.map(x=>`<div><b>${safe(x.label)} · ${saleLabel[x.status]}</b><button class="link" data-act="removePreset" data-id="${x.id}">移除</button></div>`).join('')}</div>`:''}`);
  updateSample();$('#presetEditor input').focus();
}
function updateSample(){
  const f=$('#dishEditor')||$('#presetEditor');if(!f)return;
  const v=Object.fromEntries(new FormData(f));
  const tag=v.status?saleLabel[v.status]:'¥'+(v.amount||'0.00')+' / '+(v.unit||'份');
  $('#itemSample').innerHTML=`<div><b>${safe(v.label.trim()||(v.status?'状态名称':'菜品名称'))}</b><strong>${safe(tag)}</strong></div>
    <p>${safe(v.note.trim()||(v.status?ruleSummary[v.status]:'这里会显示顾客看到的菜品信息。'))}</p>`;
}
document.addEventListener('input',e=>{if(e.target.closest('.editCatalog'))updateSample()});
function catalogBar(){
  const r=managedOffer(),count=data.menu.filter(x=>x.enabled).length;
  return `<div class="catalogBar"><div><b>今日菜单</b><span>已上架 ${count} / ${data.menu.length}</span></div>
    <div class="catalogTools"><button class="outline small" data-act="managePresets">自定义状态</button>
    <button class="primary small" data-act="newItem">${icon('plus')}新增菜品</button></div></div>`;
}
function presetBar(r){
  if(!r.enabled||!data.presets.length)return '';
  return `<div class="presetBar"><span>常用状态</span>${data.presets.map(x=>`<button data-id="${x.id}" data-act="usePreset" aria-pressed="${r.presetId===x.id}" title="${safe(x.note||ruleSummary[x.status])}">${safe(x.label)}<small>${saleLabel[x.status]}</small></button>`).join('')}</div>`;
}
function bookLinks(){
  if(!data.link)return '';
  const p=data.link.plans.find(x=>x.dish===currentDish());
  const list=data.link.sales.map(o=>`<p><strong>#${safe(o.source)} · ${safe(o.id)}</strong>　${safe(o.memberId||'散客')}　${safe(o.time)}<br>
    ${o.lines.map(l=>safe(l.label)+' × '+l.qty+safe(l.unit)).join('、')}　${money(o.paid)} · ${o.status==='paid'?'已结算':'已冲回'}</p>`).join('');
  return `<section class="panel sharedBook"><h2>三题联动 · ${safe(dishTitle(currentDish()))}</h2>
    <p>${p?'#18 '+safe(p.day)+' 建议备 '+p.qty+' '+safe(managedOffer().unit)+'　'+safe(p.reason):'等候 #18 发布这道菜的备料建议。'} 菜单与 #17 同步。</p>
    <details><summary>近期单据 · ${data.link.sales.length} 笔（含退单）</summary>${list||'<p>暂未结算</p>'}</details></section>`;
}
function stockBoard(){
  const r=managedOffer(), queued=r.jobs.filter(j=>j.state==='queued'),sent=r.jobs.filter(j=>j.state==='sent'),open=readyForSale(r);
  const state=m=>m.state==='sent'?'今日已模拟发送':m.state==='queued'?'等待确认':!m.channel?(m.choice?'已退订':'未授权'):open?'可提醒':'等待供应';
  const badge={sold:'今日已售罄',open:'今日有售',pending:'待确认供应',waiting:'待售',preorder:'预售中',agency:'代售中'};
  const hints={
    pending:'目前可常规点单。确认供应后才能发开售提醒。',
    waiting:'暂不接单或预订，顾客可以自行订阅开售提醒。',
    preorder:'仅登记今日预订，不收款。开售后由顾客按当时的价格确认结账。',
    open:'核对本菜的订阅名单后再确认模拟发送，每人每天至多一次。',
    agency:'供货方 · '+(r.supplier||'')+'。顾客可按菜单价购买，供货方随单保存。',
    sold:'待发提醒已拦截。恢复后须重建名单，原预订仍可取消。'
  };
  const openLabel=r.status==='sold'?'恢复供应':r.status==='pending'?'确认今日供应':'切为在售';
  const setAction=(mode,label)=>`<button class="switchSupply ${mode}" data-status="${mode}" data-act="${mode==='agency'?'agency':'supply'}" ${!r.presetId&&r.status===mode&&mode!=='agency'?'disabled':''}>${label}</button>`;
  const holds=r.reservations.filter(x=>x.state==='reserved');
  return `${bookLinks()}${catalogBar()}<div class="dishChooser" role="group" aria-label="选择要管理的菜品">
    ${data.menu.map(item=>{
      const opt=data.offerings[item.name];
      return `<button data-act="pickDish" data-dish="${safe(item.name)}" aria-pressed="${item.name===r.dish}">
        <strong>${safe(itemTitle(item))}</strong><span><i class="dot ${opt.status}"></i>${safe(statusTitle(opt))}${opt.reserved?' · 已订 '+opt.reserved:''}</span>
      </button>`;
    }).join('')}</div>
    <div class="stockStrip ${r.status}"><div><div class="eyebrow">${date(r.day)} · 仅本机模拟</div>
    <h2>${safe(itemTitle(r))}<span id="stockTitle">${!r.enabled?'已下架':r.presetId?safe(statusTitle(r)):badge[r.status]}</span></h2>
    <p>${!r.enabled?'暂停接单，保留原单、授权和预订记录。':safe(hints[r.status])}</p>
    ${r.statusNote&&r.enabled?`<p class="stockNote">${safe(r.statusNote)}</p>`:''}</div>
    ${r.enabled?`<div class="roeActions switches">
      ${r.status!=='open'?setAction('open',openLabel):''}
      ${r.status!=='sold'?setAction('sold','标记售罄'):''}
      ${setAction('preorder','预售')}${setAction('waiting','待售')}${setAction('agency',r.status==='agency'?'改供货方':'代售')}
    </div>`:''}</div>
    <div class="dishAdmin"><div><strong>${money(r.price)} / ${safe(r.unit)}</strong><span>${safe(r.note||'可编辑菜名、单价、单位和说明')}</span></div>
      <div class="catalogTools"><button class="link" data-act="editItem">编辑菜品</button><button class="link" data-act="toggleItem">${r.enabled?'下架':'恢复上架'}</button></div></div>
    ${presetBar(r)}
    ${r.status==='preorder'||holds.length?`<div class="panel holds">
      <div><h2>${icon('book')}今日预订 · ${r.reserved} ${safe(r.unit)}</h2><p class="muted">每人可订 1 ${safe(r.unit)}，未付款。${open?'请顾客在本人页面确认结账。':'转为在售或代售后才能结账。'}</p></div>
      <div class="holdNames">${holds.map(x=>`<span>${safe(x.name)} · ${safe(x.memberId)} · ${safe(x.at.slice(11,16))}</span>`).join('')||'暂无预订'}</div>
    </div>`:''}
    <div class="roeColumns">
      <div class="panel roeList">
        <div class="sectionHead"><h2>${icon('bell')}开售名单</h2><span class="badge green" id="queuedCount">待发 ${queued.length} · 已发 ${sent.length}</span></div>
        ${open?`<div class="roeActions sendRow">${queued.length?`<button class="primary" data-act="roeDispatch" data-batch="${queued[0].batch}">确认模拟发送 · ${queued.length} 人</button>`:'<button class="primary" data-act="roeQueue">生成名单</button>'} <span>仅限 ${safe(itemTitle(r))}</span></div>`:''}
        <p class="muted">仅限单独授权。点会员名可核对所有历史订单，已退、散客单不计入下列购买数。</p>
        ${r.roster.map(m=>`<div class="roePerson" data-member="${safe(m.id)}">
        <button class="link" data-act="verifyRoe" data-id="${safe(m.id)}">${safe(m.name)} ${safe(m.id)}</button>
        <span>${m.purchases} 单${itemTitle(r)==='鱼籽炸酱面'?'鱼籽面':safe(itemTitle(r))}${m.wished?' · 今天想吃':''}</span>
        <b title="${safe(m.changed||'未授权')}">${m.channel?channelLabel[m.channel]+' · ':''}${state(m)}${m.state==='sent'&&!m.channel?' · 已退订':''}</b></div>`).join('')||'<p>暂无会员，顾客可自愿入会。</p>'}
        <p class="muted">${space==='fish'?'三人开售演示使用独立临时账本。重置后可再次演示。':'顾客可自行更换渠道或退订，已排队的旧提醒随即失效。'}</p>
      </div>
      <div class="panel roeJournal">
        <h2>${icon('list')}今日记录</h2>
        <div class="roeNums"><div><strong>${r.sold}</strong>成交单</div><div><strong>${r.asks}</strong>想吃人数</div><div><strong>${r.afterSold}</strong>其中售罄后</div></div>
        <p class="muted">含散客，每个编号每天只记一次想吃。询问不算成交或复购。</p>
        <div class="roeLog">${r.jobs.map(j=>`<p><b>第 ${j.batch} 批 · ${safe(j.memberId)} · ${channelLabel[j.channel]} · ${jobLabel[j.state]}</b><br>${safe(j.at.slice(-8))}　${safe(j.reason)}</p>`).join('')||'<p>暂无提醒批次</p>'}</div>
        ${r.changes.length?`<details><summary>供应变更 · ${r.changes.length} 次</summary>${r.changes.map(s=>`<p>${safe(s.at)}　${s.presetId?safe(s.statusLabel):badge[s.status]}${s.supplier?' · '+safe(s.supplier):''}</p>`).join('')}</details>`:''}
      </div>
    </div>`;
}
function festival(){
  return `<div id="stockBoard">${stockBoard()}</div>
  <section class="panel roeTrial">
    <div class="sectionHead"><h2>明天备多少<span id="planName">${safe(dishTitle(currentDish()))}</span>？</h2>
      <div class="roeActions"><button class="outline small" data-act="scenario" data-which="a">甲日 · 早售罄</button><button class="outline small" data-act="scenario" data-which="b">乙日 · 有剩余</button><button class="outline small" data-act="scenario" data-which="today">带入今日记录</button></div>
    </div>
    <p class="muted">模拟试算，每单按一个销售单位估算。销量与询问分开。天气、权重和加减量是演示假设，请结合实际余料自行决定。</p>
    <div class="roeCalc"><form id="roePlan" autocomplete="off">
      ${[['sold','当日销量'],['similar','相似日均销量'],['left','收工余量'],['asks','售罄后询问']].map(([key,label])=>`<label>${label}<input required name="${key}" type="number" min="0" max="5000"></label>`).join('')}
      <label>售罄时间（可空）<input name="soldAt" type="time"></label>
      <label>明日天气<select name="weather"><option value="normal">平常 × 1</option><option value="rain">雨天 × 0.9</option><option value="sun">晴好 × 1.05</option></select></label>
    </form><output id="roeResult" aria-live="polite"></output></div>
  </section>`;
}
const estimates=new Map();
let estimateVersion=0;
function loadPlan(which){
  const r=managedOffer(),form=$('#roePlan'),key=dishKey()+'/'+currentDish();
  let v=which==='b'?{sold:30,similar:30,left:5,asks:0,soldAt:'',weather:'normal'}:
    which==='today'?{sold:r.sold,similar:r.sold,left:r.status==='sold'?0:'',asks:r.afterSold,soldAt:r.status==='sold'?r.at.slice(11,16):'',weather:'normal'}:
    !which&&estimates.has(key)?estimates.get(key):{sold:30,similar:30,left:0,asks:6,soldAt:'09:00',weather:'normal'};
  for(const [field,value] of Object.entries(v))form.elements[field].value=value;
  return recalculate();
}
async function recalculate(){
  const form=$('#roePlan'),out=$('#roeResult'),v=Object.fromEntries(new FormData(form)),id=++estimateVersion;
  estimates.set(dishKey()+'/'+currentDish(),{...v});
  if(!form.checkValidity()){out.textContent='请核对实际余量。销量、余量和询问均填 0 至 5000 的整数。';return;}
  for(const key of ['sold','left','similar','asks'])v[key]=Number(v[key]);
  try{
    const plan=await api('roePlan',{space,dish:currentDish(),...v});
    if(id!==estimateVersion)return;
    const unit=managedOffer().unit||'份',explain=text=>safe(text.replaceAll(' 份',()=> ' '+unit));
    out.innerHTML=`<div><strong>${plan.suggested}</strong> ${safe(unit)} · 模拟参考 <span>调整 ${plan.change>0?'+':''}${plan.change} ${safe(unit)}后再计天气</span></div><p>${explain(plan.basis)}</p><p>${explain(plan.reason)}</p><p>${explain(plan.adjustment)}</p>`;
  }catch(e){if(id===estimateVersion)out.textContent=e.code?e.message:'暂时无法试算，请检查本机服务。';}
}
document.addEventListener('input',e=>{if(e.target.closest('#roePlan'))recalculate();});
