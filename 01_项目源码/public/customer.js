'use strict';
function render({quiet=false,prior}={}){
  $('#book').value=space;
  const m=data.member;
  if(quiet&&prior&&JSON.stringify({...prior,revision:''})===JSON.stringify({...data,revision:''}))return;
  const birth=quiet&&$('#birthday')?.value;
  const open=quiet&&$('.voucherPanel details')?.open;
  screenEl.innerHTML=`<div class="headline">
    <div><div class="eyebrow">我的会员卡　/　编号 <code id="memberId">${m.id}</code></div>
    <h1>${safe(m.name)}${m.joined?'，欢迎回来':'，欢迎来吃面'}</h1></div>
    <div class="actions customerTools"><button class="link" data-act="simulation">${icon('user')}虚构身份切换</button>
      <button class="outline small" data-act="guest">${icon('plus')}新顾客</button></div></div>`+card();
  if(birth&&$('#birthday'))$('#birthday').value=birth;
  if(open&&$('.voucherPanel details'))$('.voucherPanel details').open=true;
}
function monthOptions(month){
  return Array.from({length:12},(_,i)=>`<option value="${i+1}" ${month===i+1?'selected':''}>${i+1} 月</option>`).join('');
}
function card(){
  const m=data.member;
  return `<div class="memberGrid"><div class="stack">
    <article class="club ${m.joined?'active':''}">
      <img class="bowl" src="/noodles.svg" alt="原创插图，一碗鱼籽炸酱面">
      <div class="clubCopy">
        <div class="seal">陶仙居 <i></i> 街坊会员卡</div>
        ${m.joined?`<div class="heroMeta">可用积分</div><strong class="balance">${m.points.toLocaleString('zh-CN')}</strong>
          <div class="memberNo">会员号　${m.id}</div>`:`<h2>常来吃面，<br>每碗都攒积分。</h2>
          <p>实付满 1 元积 1 分，生日月享 5 元券。</p>`}
      </div>
      <div class="clubFoot">${m.joined?`<span>${date(m.joined)} 入会　·　${m.birthday} 月生日</span>
         <button data-act="copyId" class="copyId">复制会员号 ${icon('card')}</button>`:
        `<label>生日月<select id="birthday" aria-label="选择虚构生日月">${monthOptions(m.birthday)}</select></label>
         <button class="join" data-act="join">一键入会 ${icon('right')}</button>`}</div>
    </article>
    <div class="safety">${icon('shield')}${m.joined?'会员权益与到店提醒分开，退订不会影响积分和券。':'自愿加入，不需手机号。入会不会开启任何提醒。'}</div>
  </div>
  <aside class="stack benefits">
    <section class="panel voucherPanel">
      <div class="sectionHead"><h2>${icon('ticket')}生日月好礼</h2><button data-act="rules" class="link">使用规则</button></div>
      ${voucher(data.coupons[0])}
      ${data.coupons.length>1?`<details><summary>往期生日券（${data.coupons.length-1}）</summary>${data.coupons.slice(1).map(c=>voucher(c)).join('')}</details>`:''}
    </section>
    <section class="panel subscribe" id="subscription">
      <div class="sectionHead"><h2>${icon('bell')}到店提醒</h2>
       <span class="badge ${m.channel?'green':''}">${m.channel?channelLabel[m.channel]+'已订阅':'未订阅'}</span></div>
      ${!m.joined?`<p class="muted">默认关闭。入会后可单独同意微信或短信提醒，随时退订。</p>`:
        m.channel?`<p>仅允许${channelLabel[m.channel]}模拟提醒。退订立即拦截待发消息。</p>
          <div class="actions"><button data-act="unsubscribe" class="danger">一键退订</button><button data-act="history" class="link">授权记录 ${icon('right')}</button></div>`:
        `<p>自愿选择一种模拟渠道，随时可退订。</p>
          <div class="actions consentChoices"><button class="outline" data-act="subscribe" data-channel="wechat">同意微信提醒</button><button class="outline" data-act="subscribe" data-channel="sms">同意短信提醒</button></div>
          ${data.consents.length?`<button class="link historyLink" data-act="history">查看授权记录 ${icon('right')}</button>`:''}`}
    </section>
  </aside>
  <section class="panel ledger">
    <div class="sectionHead"><h2>${icon('list')}积分流水</h2><span class="muted">${data.ledger.length?'共 '+data.ledger.length+' 笔变动':'按每笔实付金额取整'}</span></div>
    ${ledger()}
  </section></div>`;
}

function historyView(){
  show('我的授权记录',`<div class="audit">
    ${data.consents.map(c=>`<div><b>${c.action==='subscribe'?'同意':'退订'}${channelLabel[c.channel]}提醒</b><small>${c.time}</small></div>`).join('')}
    <div><b>自愿入会，提醒默认关闭</b><small>${data.member.joined}</small></div>
  </div><p class="muted">这里只记录模拟授权。退订后，已排队提醒立即作废。</p>`);
}
document.addEventListener('click',async e=>{
  const button=e.target.closest('[data-act]');
  if(!button||busy||loading||!data)return;
  const {act,channel}=button.dataset;
  switch(act){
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
        <p class="muted">添加身份不会自动入会。${space==='demo'?'如需长期保留，请选择练习账本。':'身份保存在练习账本。'}</p>
        <button class="primary full" type="submit">创建并切换</button></form>`);
      return $('#newGuest input').focus();
    }
    case 'join':return mutate('join',{birthday:Number($('#birthday').value)});
    case 'subscribe':return mutate('subscribe',{channel,consent:true});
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
