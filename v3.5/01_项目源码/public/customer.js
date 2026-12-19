'use strict';
const channels=['wechat','sms'];

function freshOrder(){
  return {orderId:orderId(),dish:(data.menu.find(x=>x.enabled)||data.menu[0]).name,taste:data.tastes[0],birthday:data.member.birthday,channels:[]};
}

function render({quiet=false,prior}={}){
  $('#book').value=space;
  const m=data.member;
  if(quiet&&prior&&JSON.stringify({...prior,revision:''})===JSON.stringify({...data,revision:''}))return;
  if(!draft)draft=freshOrder();
  // 请求后若连接中断，凭本次单号识别已落账的订单。再下一单才生成新单号。
  const receipt=data.orders.find(o=>o.orderId===draft.orderId);
  if(receipt&&!draft.received){draft.received=true;draft.channels=[];}
  const same=quiet&&prior?.generation===data.generation&&prior.member.id===m.id;
  const open=same&&$('.voucherPanel details')?.open;
  const top=prior?.generation===data.generation?$('.menuGrid')?.scrollTop:0;
  const focus=same&&screenEl.contains(document.activeElement)?document.activeElement?.id:'';
  screenEl.innerHTML=`<div class="headline">
    <div><div class="eyebrow">${m.joined?'会员':'顾客'}编号　<code id="memberId">${safe(m.id)}</code></div>
      <h1>${safe(m.name)}${m.joined?'，欢迎回来':'，欢迎光临'}</h1></div>
    <div class="actions customerTools"><button class="link" data-act="simulation" aria-label="虚构身份切换">${icon('user')}<span class="fullSwitch">虚构身份切换</span><span class="shortSwitch">切换</span></button>
      <button class="outline small" data-act="guest">${icon('plus')}新顾客</button></div></div>
    <div class="ordering">
      ${receipt?receiptCard(receipt):menuCard()}
      <section class="panel settleCard">
        ${receipt?receiptSummary(receipt):orderSummary()}
        ${m.joined?membership(receipt):enrollment(receipt)}
      </section>
    </div>
    ${todayUpdates()}
    ${specialDish()}
    ${m.joined?benefits():''}
    ${orderHistory()}
    ${m.joined?`<section class="panel ledger">
      <div class="sectionHead"><h2>${icon('list')}积分流水</h2>
        <span class="muted">${data.ledger.length?'共 '+data.ledger.length+' 笔变动':'按每笔实付金额取整'}</span></div>
      ${ledger()}
    </section>`:''}`;
  syncOffer();
  if(open&&$('.voucherPanel details'))$('.voucherPanel details').open=true;
  if(focus)document.getElementById(focus)?.focus({preventScroll:true});
  restoreMenuScroll($('.menuGrid'),$('.menuGrid input:checked')?.closest('label'),top,!same);
}

function monthOptions(month){
  return Array.from({length:12},(_,i)=>`<option value="${i+1}" ${month===i+1?'selected':''}>${i+1} 月</option>`).join('');
}

function menuCard(){
  return `<section class="club menuCard">
    <div class="menuIntro">
      ${space==='fish'?'<p>初始两款为历史参考价</p>':''}<div class="seal">陶仙居 <i></i> 示例菜单</div>
      <h2>今天吃点什么？</h2>
      <img class="bowl" src="/noodles.svg" alt="原创插图，一碗鱼籽炸酱面">
    </div>
    <fieldset class="menuGrid"><legend class="visuallyHidden">选择一份餐品</legend>
      ${data.menu.every(x=>!x.enabled)?'<p class="closedMenu">当前没有上架的菜品，已有预订仍可取消。</p>':''}
      ${data.menu.filter(x=>x.enabled).map(({name,price},i)=>`<label>
        <input id="dish${i}" type="radio" name="dish" value="${safe(name)}" ${draft.dish===name?'checked':''}>
        <span><b>${safe(dishTitle(name))}${menuStatus(data.offerings[name])}</b><span>¥${price/100}</span></span>
      </label>`).join('')}
    </fieldset>
    <fieldset class="tasteGrid"><legend>口味</legend>
      ${data.tastes.map((name,i)=>`<label>
        <input id="taste${i}" type="radio" name="taste" value="${safe(name)}" ${draft.taste===name?'checked':''}>
        <span>${safe(name)}</span>
      </label>`).join('')}
    </fieldset>
  </section>`;
}

function orderLine(name,taste,paid){
  return `<div class="orderLine" aria-live="polite">
    <b id="selection">${safe(dishTitle(name))}<small>${safe(taste)}　·　${safe(singleUnit(data.offerings[name]))}</small></b>
    <strong id="customerPrice">${money(paid)}</strong>
  </div>`;
}

function orderSummary(){
  return `<div class="sectionHead"><h2>${icon('list')}确认订单</h2><span class="badge">模拟结账</span></div>
    ${orderLine(draft.dish,draft.taste,data.menu.find(item=>item.name===draft.dish).price)}`;
}

function receiptCard(order){
  const paid=order.status==='paid';
  return `<section class="club receiptCard">
    <img class="bowl" src="/noodles.svg" alt="原创插图，一碗鱼籽炸酱面">
    <div class="clubCopy">
      <div class="seal">陶仙居 <i></i> 消费小票</div>
      <h2>${paid?'谢谢光临！':statusLabel[order.status]}</h2>
      <p>${safe(itemTitle(order))} · ${safe(order.taste)} · ${safe(singleUnit(order))}</p>${supplierNote(order)}
      <div class="receiptPaid">${paid?'实付':'原实付'} <strong>${money(order.paid)}</strong></div>
    </div>
    <div class="clubFoot"><code>${safe(order.orderId)}</code><span>${safe(order.time)}</span></div>
  </section>`;
}

function receiptSummary(order){
  const paid=order.status==='paid',joinedLater=order.guest&&data.member.joined&&draft.mode!=='plain';
  return `<div class="sectionHead"><h2>${icon('check')}${!paid?statusLabel[order.status]:joinedLater?'补入会成功':'模拟结账成功'}</h2>
    <span class="badge ${paid?'green':''}">${order.guest?'仅消费':'会员消费'}</span></div>
    <p class="receiptNote">${!paid?'此订单已关闭，不计积分。':joinedLater?'本单为入会前消费，从下一单起累计积分。':order.guest?'本单仅消费，不计积分，不计入会员偏好。':'本单已积 '+order.points+' 分，可在积分流水中核对。'}</p>`;
}

function enrollment(receipt){
  const priorGuest=data.orders.some(o=>o.guest);
  const joinText=priorGuest?'一键补入会':'一键入会';
  return `<div class="enrollment">
    <div class="enrollTitle">
      <b>${receipt?'现在补入会':'街坊会员卡'}</b>
      <label>生日月<select id="birthday" aria-label="选择虚构生日月">${monthOptions(draft.birthday)}</select></label>
    </div>
    <p class="muted">${receipt?'从下一单起积分，过去的消费不补计。':'入会当单起，实付每满 1 元积 1 分。'}生日月满 25 减 5。</p>
    <fieldset class="optIn"><legend>到店提醒 <span>（可选，可多选）</span></legend>
      ${channels.map(c=>`<label>
        <input id="opt-${c}" type="checkbox" name="channels" value="${c}" ${draft.channels.includes(c)?'checked':''}>
        同意${channelLabel[c]}提醒
      </label>`).join('')}
    </fieldset>
    <p class="muted">入会时仅开通勾选项，随时可退订。消息只在本机模拟。</p>
  </div>
  ${receipt?`<div class="settleButtons">
    <button class="primary" data-act="join">${joinText}</button>
    <button class="outline" data-act="nextOrder">再点一单</button>
  </div>`:`<div class="settleButtons">
    <button class="primary" data-act="checkout" data-mode="join">消费并入会</button>
    <button class="outline" data-act="checkout" data-mode="guest">仅消费</button>
  </div>
  <p class="muted guestHint">仅消费不入会、不订阅，可日后补入会，旧单不补积分。</p>
  <div class="standalone"><button class="link" data-act="rules">会员规则</button>
    <button class="link" data-act="join">暂不点单，${joinText} ${icon('right')}</button>
  </div>`}`;
}

function membership(receipt){
  const m=data.member;
  return `<div class="membership">
    <div><b>可用积分</b><strong class="balance">${m.points.toLocaleString('zh-CN')}</strong></div>
    <div><small>${date(m.joined)} 入会　·　${m.birthday} 月生日</small>
      <button class="link" data-act="copyId">复制会员号 ${icon('card')}</button></div>
  </div>
  ${receipt?`<button class="primary full" data-act="nextOrder">再点一单 ${icon('right')}</button>`:`
    <div class="settleButtons">
      <button class="primary" data-act="checkout" data-mode="member">会员消费</button>
      <button class="outline" data-act="checkout" data-mode="plain">本单仅消费</button>
    </div>
    <p class="muted guestHint">仅消费不积分、不计入偏好，会员与授权状态不变。使用生日券请向店主出示会员号结账。</p>`}
  <div class="standalone"><button class="link" data-act="rules">会员规则</button>
    <a class="link" href="#subscription">管理到店提醒 ${icon('right')}</a>
  </div>`;
}

function benefits(){
  const active=data.member.channels;
  return `<div class="benefits">
    <section class="panel voucherPanel">
      <div class="sectionHead"><h2>${icon('ticket')}生日月好礼</h2><button data-act="rules" class="link">使用规则</button></div>
      ${voucher(data.coupons[0])}
      ${data.coupons.length>1?`<details><summary>往期生日券（${data.coupons.length-1}）</summary>${data.coupons.slice(1).map(c=>voucher(c)).join('')}</details>`:''}
    </section>
    <section class="panel subscribe" id="subscription">
      <div class="sectionHead"><h2>${icon('bell')}到店提醒</h2>
        <span class="badge ${active.length?'green':''}">${active.length?active.map(c=>channelLabel[c]).join('、')+'已订阅':'未订阅'}</span></div>
      <p>微信和短信分别授权。退订后立即拦截该渠道的待发提醒，不影响积分和券。</p>
      <div class="actions consentChoices">
        ${channels.map(c=>active.includes(c)?
          `<button class="outline" data-act="drop" data-channel="${c}">退订${channelLabel[c]}提醒</button>`:
          `<button class="outline" data-act="subscribe" data-channel="${c}">同意${channelLabel[c]}提醒</button>`).join('')}
      </div>
      ${data.consents.length||Object.values(data.offerings).some(r=>r.preferenceRevision)?`<div class="actions">
        ${active.length||Object.values(data.offerings).some(r=>r.channel)?'<button data-act="unsubscribe" class="danger small">一键退订全部</button>':''}
        <button data-act="history" class="link historyLink">授权记录 ${icon('right')}</button></div>`:''}
    </section>
  </div>`;
}

function orderHistory(){
  if(!data.orders.length)return '';
  return `<section class="panel ledger orders">
    <div class="sectionHead"><h2>${icon('list')}我的消费单</h2><span class="muted">共 ${data.orders.length} 单</span></div>
    ${data.orders.map(o=>`<div class="ledgerRow">
      <div><b>${safe(itemTitle(o)||'到店消费')}</b><small>${safe((o.taste||'未记录口味')+' · '+singleUnit(o))}</small>${supplierNote(o)}</div>
      <div><code>${safe(o.orderId)}</code><small>${safe(o.time)}</small></div>
      <div><b>${money(o.paid)}</b><small>${o.guest?'仅消费 · 不积分':o.status==='paid'?'会员 · +'+o.points+' 分':'会员 · 已冲回'}</small></div>
      <div><span class="badge ${o.status==='paid'?'green':''}">${statusLabel[o.status]}</span></div>
    </div>`).join('')}
  </section>`;
}

function historyView(){
  show('我的授权记录',`<div class="audit">
    ${Object.values(data.offerings).filter(r=>r.changed).map(r=>`<div><b>${safe(itemTitle(r))}开售 · ${channelLabel[r.channel]||'已退订'}</b><small>最近变更 ${safe(r.changed)}</small></div>`).join('')}
    ${data.consents.map(c=>`<div><b>${c.action==='subscribe'?'同意':'退订'}${channelLabel[c.channel]}提醒</b><small>${c.time}</small></div>`).join('')}
    <div><b>自愿入会</b><small>${data.member.joined}</small></div>
  </div><p class="muted">这里只记录模拟授权。退订后，对应渠道已排队的提醒立即作废。</p>`);
}

function joinChoices(){
  const selected=channels.filter(c=>$('#opt-'+c).checked);
  return {birthday:Number($('#birthday').value),channels:selected,consent:selected.length>0};
}

document.addEventListener('change',e=>{
  if(!draft||!screenEl.contains(e.target))return;
  const {name,id,value}=e.target;
  if(name==='dish'||name==='taste'){
    draft[name]=value;
    $('.orderLine').outerHTML=orderLine(draft.dish,draft.taste,data.menu.find(item=>item.name===draft.dish).price);
    if(name==='dish'){
      $('.roeCustomer').outerHTML=specialDish();
      syncOffer();
    }
  }else if(id==='birthday')draft.birthday=Number(value);
  else if(name==='channels')draft.channels=joinChoices().channels;
});

document.addEventListener('click',async e=>{
  const button=e.target.closest('[data-act]');
  if(!button||busy||loading||!data)return;
  const {act,channel,mode}=button.dataset;
  if(e.detail>1&&['checkout','join','nextOrder','subscribe','drop','unsubscribe'].includes(act))return;
  switch(act){
    case 'inspectDish':{
      if(draft.received)draft=freshOrder();
      draft.dish=button.dataset.dish;
      render();
      $('.ordering').scrollIntoView({block:'start'});
      return;
    }
    case 'reserve':return mutate('reserve',{dish:draft.dish,menuRevision:data.offerings[draft.dish].menuRevision,expectedRevision:data.offerings[draft.dish].revision,requestId:crypto.randomUUID()});
    case 'cancelReserve':return mutate('cancelReserve',{dish:draft.dish,reservationId:Number(button.dataset.id)});
    case 'roeWish':return mutate('roeWish',{dish:draft.dish,requestId:crypto.randomUUID()});
    case 'roeOpt':return mutate('roeOpt',{dish:draft.dish,channel,expectedRevision:data.offerings[draft.dish].preferenceRevision});
    case 'copyId':
      try{await navigator.clipboard.writeText(data.member.id);toast('已复制会员号 '+data.member.id);}
      catch{toast('请出示会员号 '+data.member.id);}
      return;
    case 'simulation':
      show('虚构身份切换',`<form id="switchGuest">
        <p class="muted">仅供本机演示。请输入已知的虚构编号，不要填写真实身份信息。</p>
        <label>顾客编号<input id="switchId" name="customerId" required maxlength="40" autocomplete="off" placeholder="如 G001"></label>
        <button class="primary full" type="submit">切换虚构顾客</button></form>`);
      return $('#switchId').focus();
    case 'history':return historyView();
    case 'guest':{
      show('添加虚构顾客',`<form id="newGuest">
        <label>虚构称呼<input name="name" required maxlength="14" placeholder="例如 松果" autocomplete="off"></label>
        <label>生日月<select name="birthday">${monthOptions(Number(data.today.slice(5,7)))}</select></label>
        <p class="muted">添加身份不会自动入会。${space!=='own'?'如需长期保留，请选择练习账本。':'身份保存在练习账本。'}</p>
        <button class="primary full" type="submit">创建并切换</button></form>`);
      return $('#newGuest input').focus();
    }
    case 'checkout':{
      if(draft.received)return;
      const {orderId,dish,taste}=draft;
      const r=data.offerings[dish],hold=currentReservation(r);
      if(!canOrder(r))return;
      draft.mode=mode;
      await mutate('checkout',{orderId,dish,taste,mode,menuRevision:r.menuRevision,expectedRevision:r.revision,...(hold?{reservationId:hold.id}:{}),quotedPrice:data.menu.find(x=>x.name===dish).price,...(mode==='join'?joinChoices():{})});
      if(draft?.received)window.scrollTo(0,0);
      return;
    }
    case 'nextOrder':
      draft=freshOrder();render();window.scrollTo(0,0);return;
    case 'join':return mutate('join',joinChoices());
    case 'subscribe':return mutate('subscribe',{channel,consent:true});
    case 'drop':return mutate('unsubscribe',{channel});
    case 'unsubscribe':return mutate('unsubscribe');
  }
});

document.addEventListener('submit',async e=>{
  e.preventDefault();if(busy||loading)return;
  const values=Object.fromEntries(new FormData(e.target));
  if(e.target.getAttribute('id')==='newGuest')return mutate('guest',values);
  if(e.target.getAttribute('id')==='switchGuest'){
    const id=values.customerId.trim().toUpperCase();
    try{await api(statePath(id));modal.close();return changeMember(id);}
    catch(e){if($('#dialogError'))$('#dialogError').textContent=e.message||'未找到该虚构顾客。';}
  }
});
init();
function menuStatus(r){
  const text=[r.status==='pending'?'':statusTitle(r),currentReservation(r)?'已预订':''].filter(Boolean).join(' · ');
  return text?`<small class="dishStatus">${safe(text)}</small>`:'';
}
function syncOffer(){
  const r=data.offerings[draft.dish],hold=currentReservation(r);
  if(draft.received)return;
  const blocked=!canOrder(r);
  const unit=singleUnit(r);
  for(const b of document.querySelectorAll('[data-act="checkout"]')){
    b.disabled=blocked;
    if(!b.dataset.normal)b.dataset.normal=b.textContent;
    b.textContent=b.dataset.normal;
  }
  const card=$('.settleCard');
  card.querySelector('.purchaseState')?.remove();
  const header=card.querySelector('h2');
  header.innerHTML=icon('list')+(hold?'我的预订':r.status==='preorder'?'预订'+safe(unit):'确认订单');
  card.querySelector('.sectionHead .badge').textContent=blocked?'暂不结账':'模拟结账';
  const settled=r.reservation?.state==='paid';
  const messages={
    waiting:'暂未开售，可在下方订阅本菜的开售提醒。',
    sold:'今天这道菜已经售罄，其他在售菜品仍可点。',
    preorder:settled?'今天的预订已转成订单，无法再预订。':'只登记今天的一份，不扣款、不加积分，也不自动订阅提醒。开售后选口味，按当时价格结账。'
  };
  if(hold&&!blocked){
    const member=$('[data-mode="member"]'),guest=$('[data-mode="guest"]');
    if(member)member.textContent='确认预订并结账';
    if(guest)guest.textContent='确认预订并结账';
  }
  const summary=!r.enabled?(hold?'这道菜已下架，预订尚未扣款。可在下方取消。':'这道菜已下架，请重新选择。'):hold?(readyForSale(r)?'已为你登记 1 份。请核对当前价格和口味，确认后这份预订才会转成订单。':
    '已登记 1 份，尚未收款。'+(r.status==='sold'?'目前售罄，等待恢复或取消预订。':'开售后可回来确认结账，今日有效。')):messages[r.status];
  if(!summary&&!r.supplier&&!r.note&&!r.statusNote&&!r.presetId)return;
  $('.orderLine').insertAdjacentHTML('afterend',`<section class="purchaseState" aria-live="polite">
    ${r.note?`<p class="menuNote">${safe(r.note)}</p>`:''}
    ${r.enabled&&r.presetId?`<b class="statusDisplay">${safe(statusTitle(r))}</b>`:''}
    ${r.enabled&&r.statusNote?`<p>${safe(r.statusNote)}</p>`:''}
    ${supplierNote(r)}
    ${summary?`<p>${safe(summary.replace('1 份',unit).replace('一份',unit))}</p>`:''}
    ${hold?`<button class="link" data-act="cancelReserve" data-id="${hold.id}">取消这份预订</button>`:
      r.status==='preorder'&&!settled?`<button class="primary full" data-act="reserve">预订 ${safe(unit)} · 暂不付款</button>`:''}
  </section>`);
}
function todayUpdates(){
  const alerts=Object.values(data.offerings).filter(r=>r.receipt||currentReservation(r)||(!r.enabled&&r.channel));
  if(!alerts.length)return '';
  return `<section class="panel dailyOffers"><h2>${icon('bell')}我的预订与开售提醒</h2>
    ${alerts.map(r=>`<div class="updateRow"><div><b>${safe(itemTitle(r))} · ${safe(statusTitle(r))}</b>
      ${currentReservation(r)?`<p>已预订 ${safe(singleUnit(r))}，未付款。可切到该菜核对或取消。</p>`:''}
      ${r.receipt?`<p class="roeReceipt">${tick(r.receipt.at)} · 模拟${channelLabel[r.receipt.channel]}　曾提醒${safe(itemTitle(r))}开售，请以当前供应状态为准。</p>`:''}</div>
      <button class="outline small" data-act="inspectDish" data-dish="${safe(r.dish)}">查看菜品</button></div>`).join('')}
    </section>`;
}
function specialDish(){
  const r=data.offerings[draft.dish];
  const supply={sold:'已售罄，可选其他餐品',open:'今日有售',pending:'开售提醒待店主确认',preorder:'预售中',waiting:'待售',agency:'代售中'};
  return `<section class="panel roeCustomer">
    <div><div class="eyebrow">当前菜品 · ${r.enabled&&!r.presetId?supply[r.status]:safe(statusTitle(r))}</div><h2>${safe(itemTitle(r))}</h2>
    ${r.enabled?`<p>点「想吃」只记一次询问，不预订、不下单，也不会开通提醒。</p>
    <button class="outline small" data-act="roeWish" ${r.wished?'disabled':''}>${r.wished?'今天已记想吃':'我想吃这道菜'}</button>`:'<p>暂停接单与开售提醒，已有提醒仍可退订。</p>'}</div>
    <div><h2>${icon('bell')}开售提醒 · ${channelLabel[r.channel]||'未订阅'}</h2>
      <p>${data.member.joined?'仅订阅当前菜品，自选一种渠道。每道菜每日最多一次，仅在本机模拟。':'入会后可按菜品订阅。不入会也能点单和预订。'}</p>
      ${data.member.joined?`<div class="roeActions">${r.channel?'<button class="danger small" data-act="roeOpt" data-channel="">退订开售提醒</button>':''}
      ${channels.filter(c=>r.enabled&&c!==r.channel).map(c=>`<button class="outline small" data-act="roeOpt" data-channel="${c}">${r.channel?'改用':'同意'}${channelLabel[c]}开售提醒</button>`).join('')}</div>`:''}</div>
  </section>`;
}
