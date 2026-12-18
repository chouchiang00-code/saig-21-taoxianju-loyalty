'use strict';
const $=s=>document.querySelector(s);
const screenEl=$('#screen'), modal=$('#modal');
const safe=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=cents=>'¥'+(cents/100).toFixed(2);
const date=s=>s?.slice(0,10).replaceAll('-','.')||'';
const tick=s=>s?.slice(5,19).replace('-','/')||'';
const orderId=()=> 'TX-'+crypto.getRandomValues(new Uint32Array(1))[0].toString(16).toUpperCase().padStart(8,'0');
const shiftDay=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400e3).toISOString().slice(0,10);
const get=(key,fallback)=>{try{return localStorage.getItem('tx21/'+key)||fallback;}catch{return fallback;}};
const save=(key,value)=>{try{localStorage.setItem('tx21/'+key,value);}catch{}};
const channelLabel={wechat:'微信',sms:'短信'};
const statusLabel={paid:'已入账',refunded:'已全退',cancelled:'已取消'};
const ledgerLabel={paid:'消费积分',refunded:'退款冲回',cancelled:'取消冲回'};
const couponLabel={ready:'可使用',expired:'已过期',used:'已核销',future:'未生效'};
const jobLabel={queued:'待执行',sent:'模拟已发',blocked:'已拦截'};
const icons={
  card:'M3 5h18v14H3zM3 10h18M7 15h4',
  store:'M4 10v10h16V10M2 10l3-6h14l3 6q-3 4-5 0-2 4-5 0-3 4-5 0-2 4-5 0zM9 20v-5h6v5',
  bell:'M5 16h14l-2-4V9a5 5 0 0 0-10 0v3zM10 20q2 2 4 0M12 2v2',
  chart:'M4 4v16h17M8 16v-4M13 16V6M18 16V9',
  ticket:'M3 5h18v5a2 2 0 0 0 0 4v5H3v-5a2 2 0 0 0 0-4zM15 5v3m0 3v2m0 3v3',
  list:'M5 4h14v16l-4-2-3 2-3-2-4 2zM9 9h6m-6 4h4',
  user:'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0M5 20a7 6 0 0 1 14 0',
  plus:'M12 5v14M5 12h14',right:'M4 12h16m-6-6 6 6-6 6',
  shield:'M12 3 4 6v6q1 6 8 9 7-3 8-9V6zM8 12l3 3 5-6',
  download:'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  check:'M4 12l5 5L20 6',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
  cross:'M6 6l12 12M18 6 6 18',book:'M3 5h6q3 0 3 2 0-2 3-2h6v14h-6q-3 0-3 2 0-2-3-2H3zM12 7v14'
};
const icon=n=>`<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${icons[n]}"/></svg>`;

const owner=document.body.dataset.role==='owner';
const preferredId=()=>owner&&space==='demo'?'M005':'G001';
let space=get('space','demo')==='own'?'own':'demo',memberId=get(space,preferredId());
let data,busy=false,loading=false,checking=false,timer,version=0,from='',to='',draft=null,notice=null;
function toast(message,bad=false){
  const el=$('#toast');el.textContent=message;el.className=bad?'bad':'';el.hidden=false;
  clearTimeout(timer);timer=setTimeout(()=>el.hidden=true,3500);
}
async function api(path,body){
  const res=await fetch('/api/'+path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{cache:'no-store'});
  const result=await res.json();if(!result.ok)throw Object.assign(new Error(result.message),{code:result.code});
  return result;
}

function syncBadge(connected){
  const badge=$('#sync');badge.classList.toggle('offline',!connected);
  badge.textContent=connected?'已同步':'等待重连';
}
function statePath(id=memberId){
  const q=new URLSearchParams({space,memberId:id});
  if(owner&&from&&to){q.set('from',from);q.set('to',to);}
  return 'state?'+q;
}
async function refresh({retry=true,quiet=false}={}){
  const seq=++version;
  if(!quiet){loading=true;screenEl.inert=true;}
  try{
    const state=await api(statePath());
    if(seq!==version)return;
    if(state.role!==document.body.dataset.role)throw new Error('入口与服务端不一致。');
    const prior=data;
    if(data && data.generation!==state.generation){draft=null;notice=null;}
    data=state;save('space',space);save(space,memberId);
    render({quiet,prior});syncBadge(true);
  }catch(e){
    if(seq!==version)return;
    if(retry&&e.code==='UNKNOWN_MEMBER'){
      memberId=preferredId();draft=null;notice=null;
      return refresh({retry:false});
    }
    if(e.code==='DATE'){toast(e.message,true);from='';to='';return refresh({retry:false});}
    syncBadge(false);
    if(!quiet)screenEl.innerHTML='<section class="panel spaced"><h1>账本暂时打不开</h1><p>请确认本地服务仍在运行。</p><button class="primary" data-act="refresh">重新加载</button></section>';
  }finally{
    if(seq===version&&!quiet){loading=false;screenEl.inert=false;}
  }
}
async function checkSync(){
  if(checking||!data||busy||loading||document.hidden)return;
  checking=true;
  const seq=version;
  try{
    const v=await api('version?space='+space);
    if(seq!==version||busy||loading)return;
    syncBadge(true);
    if(v.revision!==data.revision)await refresh({quiet:true});
  }catch{syncBadge(false);}
  finally{checking=false;}
}
function changeMember(id){
  memberId=id;draft=null;notice=null;return refresh();
}
async function mutate(action,values={},success){
  if(busy||loading||!data)return;
  busy=true;++version;
  $('#book').disabled=true;screenEl.inert=true;
  document.body.setAttribute('aria-busy','true');
  try{
    const generation=modal.open?modal.dataset.generation:data.generation;
    const result=await api(action,{space,memberId,generation,...values});
    if(success)success(result);
    if(modal.open)modal.close();
    if(action==='guest'||action==='reset'){
      memberId=action==='guest'?result.memberId:preferredId();
      draft=null;notice=null;from='';to='';
    }
    await refresh();toast(result.message,result.state==='blocked');
  }catch(e){
    const msg=e.code?e.message:'无法连接本地服务，请检查账本后重试。';
    if(action==='purchase'){notice={message:msg,bad:true};await refresh();}
    else if(e.code==='STALE'){draft=null;notice=null;if(modal.open)modal.close();await refresh();}
    if(modal.open&&$('#dialogError'))$('#dialogError').textContent=msg;
    else toast(msg,true);
  }finally{busy=false;$('#book').disabled=false;if(!loading)screenEl.inert=false;document.body.removeAttribute('aria-busy');}
}
function voucher(c,register=false){
  return `<div class="ticket ${c&&c.state!=='ready'?'faded':''}">
      <div class="face"><span>¥</span>5</div><div class="ticketBody"><b>满 25 元可用</b>
      ${c?`<small>${date(c.validFrom)} 至 ${date(c.validTo)}</small><code>${c.code}</code>`:'<small>每年一张，生日月有效</small>'}
      ${c?.usedBy?`<small>已核销 · ${c.usedBy}</small>`:''}</div>
      ${register?`<button class="link" data-act="use" data-code="${c.code}">${c.state==='ready'?'使用':'填入券号'}</button>`:
        `<span class="ticketState">${c?couponLabel[c.state]:'入会即领'}</span>`}
    </div>`;
}
function ledger(){
  if(!data.ledger.length)return `<div class="empty">${icon('list')}<div><b>还没有积分变动</b><p>${data.member.joined?'到店消费后，这里会显示每笔积分的来源和余额。':'加入会员后，可在这里核对每一笔消费和退款。'}</p></div></div>`;
  return `<div class="entries">${data.ledger.map(l=>{
    const o=data.orders.find(x=>x.orderId===l.orderId);
    return `<div class="ledgerRow">
      <div><b>${ledgerLabel[l.type]}</b><small>${l.time}</small></div>
      <div><code>${l.orderId}</code><small>实付 ${money(o.paid)}${o.coupon?'　券抵 '+money(o.discount):''}</small></div>
      <div class="delta ${l.delta<0?'minus':''}">${l.delta>0?'+':''}${l.delta} 分</div>
      <div><span>${l.prior} → <b>${l.balance}</b></span><small>变动前后余额</small></div>
    </div>`;
  }).join('')}</div>`;
}

function show(title,body){
  modal.innerHTML=`<div class="sectionHead"><h2 id="dialogTitle">${title}</h2><button aria-label="关闭" class="close" data-act="close">${icon('cross')}</button></div>${body}<div id="dialogError" role="alert"></div>`;
  modal.dataset.generation=data.generation;modal.showModal();
}
function rules(){
  show('会员与到店提醒规则',`<div class="ruleText">
   <b>自愿加入</b><p>只用虚构身份和生日月份，不填手机号。新顾客默认当月生，可在入会前修改。入会不等于订阅。</p>
   <b>按实付金额积分</b><p>每笔券后实付满 1 元积 1 分，零头不跨单累积。例如消费 32.80 元，用券后实付 27.80 元，积 27 分。本演示积分只累计，不抵现。</p>
   <b>生日月满 25 减 5</b><p>每个生日月一张，入会即发，生日月已过则预发下一年。仅本人可在该月首日至末日使用一次，按北京时间核验。</p>
   <b>退款与取消</b><p>整单冲回原积分，退回已核销的券，原有效期不变。退款或取消的订单不计入复购。</p>
   <b>提醒由顾客决定</b><p>同意一个模拟渠道后方可发送。退订同步作废待发提醒，再次订阅也不会恢复。全程无真实消息。</p>
   <b>账本彼此隔离</b><p>演示账本含虚构样例。需保留的输入请放在练习账本。到店时双方选择同一账本，并核对会员编号。</p>
  </div>`);
}

function init(){
  document.addEventListener('click',e=>{
    const button=e.target.closest('[data-act]');
    if(!button||busy)return;
    const {act}=button.dataset;
    if(act==='close')return modal.close();
    if(act==='rules')return rules();
    if(act==='refresh')return refresh();
  });
  $('#book').addEventListener('change',e=>{
    if(busy)return;
    space=e.target.value;from='';to='';changeMember(get(space,preferredId()));
  });
  window.addEventListener('focus',checkSync);
  document.addEventListener('visibilitychange',checkSync);
  window.addEventListener('pageshow',checkSync);
  window.setInterval(checkSync,850);
  refresh();
}
