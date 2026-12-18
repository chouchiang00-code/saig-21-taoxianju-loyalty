'use strict';
const nav=[['cash','收银核销','store'],['remind','到店提醒','bell'],['report','复购看板','chart']];
const route=()=>nav.some(x=>x[0]===location.hash.slice(1))?location.hash.slice(1):'cash';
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
  const view=route(),m=data.member;
  $('#book').value=space;$('#reset').hidden=space!=='demo';
  if(quiet&&modal.open&&$('#lookupQuery'))lookupResults();
  if(quiet&&prior?.generation===data.generation&&prior?.member.id===m.id){
    if($('#identity')&&JSON.stringify(prior.members)!==JSON.stringify(data.members))$('#identity').innerHTML=options();
    if(view==='cash'&&$('#orderForm')&&m.joined){
      // 同步积分、券和订单。保留实际的收银输入节点、焦点、选区和中文输入法状态。
      const buf=document.createElement('template');buf.innerHTML=cash();
      for(const key of ['aside','.wide'])$('.checkout '+key).replaceWith(buf.content.querySelector(key));
      updateTotals();return;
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
  const title={cash:'收银与核销',remind:'到店提醒',report:'会员复购看板'}[view];
  const subtitle=view==='report'?'门店工作台　/　全店会员':'门店工作台';
  screenEl.innerHTML=`<div class="headline"><div><div class="eyebrow">${subtitle}</div><h1>${title}</h1></div>
    ${view==='report'?`<button data-act="export" class="outline small">${icon('download')}导出核对明细</button>`:memberControl()}</div>`+
    (view==='report'?report():!m.joined?needJoin():view==='cash'?cash():reminder());
  if($('#orderForm'))updateTotals();
}
function needJoin(){
  return `<section class="panel prejoin"><div class="badge">${icon('shield')} 等待顾客自主选择</div>
    <h2>${safe(data.member.name)}尚未入会</h2>
    <p>请顾客在顾客端自行入会，完成后此处自动更新。店主不能代为入会或授权提醒。</p>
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
function newDraft(){draft={orderId:orderId(),amount:'',coupon:''};notice=null;}
function cash(){
  const m=data.member;
  if(!draft)newDraft();
  const done=notice&&!notice.bad;
  return `<div class="twoCols checkout">
    <section class="panel orderPanel">
      <div class="sectionHead"><h2>${icon('store')}录入消费</h2><span class="badge">模拟结账</span></div>
      <form id="orderForm" autocomplete="off">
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
      <p class="hint">同一订单号只记一次。金额按分保存，抵扣后每满 1 元积 1 分。</p>
    </section>
    <aside class="stack">
      <section class="panel">
       <div class="sectionHead"><h2>${icon('user')}${safe(m.name)}</h2><code>${m.id}</code></div>
       <div class="stats"><div>积分余额<strong>${m.points}</strong></div><div>有效消费<strong>${data.orders.filter(o=>o.status==='paid').length} 笔</strong></div></div>
       <div class="accountFoot"><button class="link" data-act="ledger">核对积分流水 ${icon('right')}</button>
       <span class="muted syncConsent">到店提醒 · ${m.channel?channelLabel[m.channel]+'已授权':'未订阅'}</span></div>
      </section>
      <section class="panel">
        <div class="sectionHead"><h2>${icon('ticket')}会员生日券</h2><button class="link" data-act="rules">核销规则</button></div>
        ${data.coupons.map(c=>voucher(c,true)+`<div class="hint">${couponLabel[c.state]}${c.state==='ready'?'，点击使用后与消费一起核销。':'，填入券号可核验拦截。'}</div>`).join('')}
      </section>
    </aside>
    <section class="panel wide">
      <div class="sectionHead"><h2>${icon('list')}订单明细</h2><span class="muted">${data.orders.length} 笔订单</span></div>
      ${data.orders.length?data.orders.map(o=>`<div class="orderRow">
        <div><code>${o.orderId}</code><small>${o.time}</small></div>
        <div><b>实付 ${money(o.paid)}</b><small>原价 ${money(o.gross)}　抵扣 ${money(o.discount)}</small></div>
        <div><span class="badge ${o.status==='paid'?'green':''}">${statusLabel[o.status]}</span><small>${o.coupon?'券号 '+o.coupon:'未用券'}${o.closedAt?'　'+tick(o.closedAt):''}</small></div>
        <div class="actions">${o.status==='paid'?`<button class="link red" data-act="refund" data-order="${o.orderId}">全额退款</button><button class="link" data-act="cancel" data-order="${o.orderId}">取消订单</button>`:`<span class="muted">已冲回 ${o.points} 分</span>`}</div>
      </div>`).join(''):'<p class="muted">暂无订单。完成记账后可在这里全额退款或取消订单。</p>'}
    </section></div>`;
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
  if($('#settle'))$('#settle').textContent=code?'确认记账并核销生日券':'确认记账';
}
function reminder(){
  const m=data.member,n=data.messages.filter(x=>x.state==='queued').length;
  return `<div class="twoCols reminders">
    <section class="panel">
      <div class="sectionHead"><h2>${icon('bell')}模拟到店提醒</h2><span class="badge ${m.channel?'green':''}">${m.channel?'已授权'+channelLabel[m.channel]:'未订阅'}</span></div>
      <blockquote>${safe(data.content)}</blockquote>
      ${['wechat','sms'].map(id=>`<div class="channel">
        <div><b>${channelLabel[id]}</b><small>${m.channel===id?'已同意':'未授权'}</small></div>
        <div class="actions"><button class="outline small" data-act="queue" data-channel="${id}">加入队列</button>
        <button class="${m.channel===id?'primary':'outline'} small" data-act="send" data-channel="${id}">模拟发送</button></div>
      </div>`).join('')}
      <p class="hint">未同意的渠道会被拦截。此处只模拟到店提醒，不会联系任何人。</p>
    </section>
    <section class="panel">
      <div class="sectionHead"><h2>${icon('shield')}顾客授权记录</h2><span class="muted">仅可查看</span></div>
      <p class="muted">${safe(m.name)}（${m.id}）的提醒偏好仅由顾客本人更改。</p>
      <div class="audit">
        ${data.consents.map(c=>`<div><b>${c.action==='subscribe'?'同意':'退订'}${channelLabel[c.channel]}提醒</b><small>${c.time}　授权版本 ${c.revision}</small></div>`).join('')}
        <div><b>自愿入会，提醒默认关闭</b><small>${m.joined}</small></div>
      </div>
    </section>
    <section class="panel wide">
      <div class="sectionHead"><h2>${icon('clock')}队列与发送记录</h2><span class="muted">待执行 ${n}　模拟已发 ${data.messages.filter(m=>m.state==='sent').length}　已拦截 ${data.messages.filter(m=>m.state==='blocked').length}</span></div>
      ${data.messages.length?data.messages.map(job=>`<div class="jobRow">
        <div><b>#${job.job}　${channelLabel[job.channel]}</b><small>${job.createdAt}</small></div>
        <span class="badge ${job.state==='sent'?'green':job.state==='blocked'?'orange':''}">${jobLabel[job.state]}</span>
        <div>${safe(job.reason)}<small>加入时授权版本 ${job.revision}${job.processedAt?'　处理于 '+tick(job.processedAt):''}</small></div>
        ${job.state==='queued'?`<button class="primary small" data-act="dispatch" data-job="${job.job}">复核并执行</button>`:
           `<span class="muted">${job.state==='sent'?'模拟完成':'未发送'}</span>`}
      </div>`).join(''):'<p class="muted">还没有记录。加入队列后，只有再次通过授权检查才能模拟发送。</p>'}
    </section>
  </div>`;
}
function report(){
  const r=data.report;
  const shortcuts=[['本月',data.today.slice(0,8)+'01'],['近 7 天',shiftDay(data.today,-6)],['近 30 天',shiftDay(data.today,-29)]];
  return `<section class="panel period">
     <div class="actions">${shortcuts.map(([label,start])=>`<button class="range ${start===r.from&&data.today===r.to?'chosen':''}" data-act="range" data-day="${start}">${label}</button>`).join('')}</div>
     <form id="rangeForm"><input type="date" name="from" min="1900-01-01" max="2199-12-31" value="${r.from}" required aria-label="开始日期"><span>至</span><input type="date" name="to" min="1900-01-01" max="2199-12-31" value="${r.to}" required aria-label="结束日期"><button type="submit" class="outline small">查询</button></form>
   </section>
   <section class="reportHero">
     <div class="gauge">
       <svg viewBox="0 0 110 110" aria-hidden="true"><circle cx="55" cy="55" r="48" class="base"/><circle cx="55" cy="55" r="48" class="part" pathLength="100" stroke-dasharray="${r.rate??0} 100" transform="rotate(-90 55 55)"/></svg>
       <span><b>${r.rate===null?'—':r.rate+'%'}</b>会员复购率</span>
     </div>
     <div class="metricMain">
       <h2>${r.denominator?`${r.numerator} 人复购 / ${r.denominator} 人消费`:'暂无有效消费'}</h2>
       <p>周期内至少消费 2 次的会员人数 ÷ 至少消费 1 次的会员人数。</p>
       <small>北京时间，包含起止日。按会员号去重，取消及全额退款不计。</small>
     </div>
     <div class="reportMeta"><span>有效订单 <b>${r.effectiveCount} 笔</b></span><span>有效实付 <b>${money(r.grossPaid)}</b></span><span>已排除 <b>${r.excluded.length} 笔</b></span></div>
   </section>
   <section class="panel details">
     <div class="sectionHead"><h2>${icon('list')}复购明细</h2><span class="muted">${date(r.from)} 至 ${date(r.to)}</span></div>
     ${r.excluded.length?`<details class="excluded"><summary>已排除 ${r.excluded.length} 笔订单，查看原因</summary>${r.excluded.map(o=>`<div class="trace"><code>${o.memberId} / ${o.orderId}</code><span>${o.time}</span><span>${money(o.paid)}</span><strong>${statusLabel[o.status]}</strong></div>`).join('')}</details>`:''}
     <div class="reportList">
       ${r.details.length?`<div class="reportHead"><span>会员 / 编号</span><span>有效订单</span><span>实付合计</span><span>统计归属</span></div>`:''}
       ${r.details.map((row,i)=>`<details class="reportItem" data-member="${row.memberId}" ${i===0?'open':''}>
         <summary><span>${safe(row.name)} <code>${row.memberId}</code></span><span>${row.orders.length} 笔</span><span>${money(row.paid)}</span>
          <span class="badge ${row.orders.length>1?'green':''}">${row.orders.length>1?'复购 · 分子及分母':'单次 · 仅分母'}</span></summary>
          ${row.orders.map(o=>`<div class="trace"><code>${o.orderId}</code><span>${o.time}</span><span>${money(o.paid)}</span><span>有效</span></div>`).join('')}
       </details>`).join('')||'<div class="empty">所选周期没有有效订单，复购率不计算。</div>'}
     </div>
   </section>`;
}
function download(){
  const r=data.report;
  const rows=[['起始日','结束日','会员编号','订单号','时间','实付元','计入有效消费','归属或排除理由']];
  const append=(o,reason)=>rows.push([r.from,r.to,o.memberId,o.orderId,o.time,(o.paid/100).toFixed(2),o.status==='paid'?'是':'否',reason]);
  for(const row of r.details)for(const order of row.orders)append(order,row.orders.length>=2?'分子及分母':'仅分母');
  r.excluded.forEach(o=>append(o,statusLabel[o.status]));
  const url=URL.createObjectURL(new Blob(['\uFEFF',rows.map(row=>row.map(s=>'"'+s.replaceAll('"','""')+'"').join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;a.download='复购核对_'+r.from+'_'+r.to+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1500);
}

function confirmAction(action,id){
  const reset=action==='reset';
  const title=reset?'重置演示账本':action==='refund'?'全额退款':'取消订单';
  show('确认'+title+'？',`<p>${reset?'将移除演示账本内的新增身份、订单和提醒，恢复虚构样例。练习账本不受影响。':
    '订单 '+safe(id)+' 将冲回原积分并退出复购统计。已使用的券退回，原有效期不变。'}</p>
    <div class="actions end"><button class="outline" data-act="close">返回</button>
    <button class="danger" data-act="approve" data-kind="${action}" data-order="${safe(id)}">确认${title}</button></div>`);
}
document.addEventListener('click',async e=>{
  const button=e.target.closest('[data-act]');
  if(!button||busy)return;
  const {act,channel,code,order,job,kind,day}=button.dataset;
  switch(act){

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
  if(e.target.id==='identity')changeMember(e.target.value);
});
document.addEventListener('input',e=>{
  if(e.target.id==='lookupQuery')return lookupResults();
  if(e.target.closest('#orderForm') && draft){
    draft[e.target.name]=e.target.value;
    if(notice?.bad){notice=null;$('.statusBox')?.remove();}
    updateTotals();
  }
});
document.addEventListener('submit',e=>{
  e.preventDefault();
  if(busy)return;
  const values=Object.fromEntries(new FormData(e.target));
  switch(e.target.id){
    case 'orderForm':{
      if(notice&&!notice.bad)return;
      draft={amount:values.amount.trim(),orderId:values.orderId.trim(),coupon:values.coupon.trim()};
      return mutate('purchase',draft,result=>{notice={message:result.message,discount:result.discount,bad:false};});
    }
    case 'rangeForm':
      if(values.from>values.to)return toast('开始日期不能晚于结束日期。',true);
      from=values.from;to=values.to;return refresh();
  }
});

window.addEventListener('hashchange',()=>{window.scrollTo(0,0);refresh();});
init();
