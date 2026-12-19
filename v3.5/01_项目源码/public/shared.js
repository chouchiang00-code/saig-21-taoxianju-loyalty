'use strict';
const $=s=>document.querySelector(s);
const screenEl=$('#screen'), modal=$('#modal');
const safe=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money=cents=>'¥'+(cents/100).toFixed(2);
const date=s=>s?.slice(0,10).replaceAll('-','.')||'';
const tick=s=>s?.slice(5,19).replace('-','/')||'';
const orderId=()=> 'TX-'+crypto.getRandomValues(new Uint32Array(1))[0].toString(16).toUpperCase().padStart(8,'0');
const shiftDay=(d,n)=>new Date(Date.parse(d+'T00:00:00Z')+n*86400e3).toISOString().slice(0,10);
const linkMode=!!window.TAO_LINKED,storagePrefix=linkMode?'txLink/':'tx21/';
const get=(key,fallback)=>{try{return localStorage.getItem(storagePrefix+key)||fallback;}catch{return fallback;}};
const save=(key,value)=>{try{localStorage.setItem(storagePrefix+key,value);}catch{}};
const saleLabel={pending:'常规点单',waiting:'待售',preorder:'预售',open:'在售',agency:'代售',sold:'售罄'};
const readyForSale=r=>r.enabled!==false&&(r.status==='open'||r.status==='agency');
const itemTitle=(r)=>r?.label||r?.dish||r?.name||'';
const dishTitle=name=>itemTitle(data.offerings[name])||name;
const statusTitle=r=>!r.enabled?'已下架':(r.presetId||r.statusLabel&&r.statusLabel!==saleLabel[r.status])?
  r.statusLabel+' · '+saleLabel[r.status]:saleLabel[r.status];
const singleUnit=r=>'1 '+(r?.unit||'份');
const canOrder=r=>r.enabled!==false&&(r.status==='pending'||readyForSale(r));
const currentReservation=r=>r?.reservation?.state==='reserved'?r.reservation:null;
const supplierNote=o=>o?.supplier?`<small class="supplierName">代售 · ${safe(o.supplier)}</small>`:'';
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
const preferredId=()=>linkMode&&space==='own'||['mini','fish'].includes(space)?'M001':owner&&space==='demo'?'M005':'G001';
let space=linkMode?'own':['own','mini','fish'].includes(get('space'))?get('space'):'demo',memberId=get(space,preferredId());
const pendingReminders=new Map();
let data,busy=false,loading=false,checking=false,timer,version=0,from='',to='',draft=null,notice=null;
// 只移动菜单内层滚动条，保留店主正在查看的页面位置。
function restoreMenuScroll(box,target,top=0,show=true){
  if(!box)return;
  box.scrollTop=top;
  if(!show||!target)return;
  const bounds=box.getBoundingClientRect(),row=target.getBoundingClientRect();
  if(row.top<bounds.top)box.scrollTop+=row.top-bounds.top;
  else if(row.bottom>bounds.bottom)box.scrollTop+=row.bottom-bounds.bottom;
}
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
    const isReminder=['queue','send'].includes(action);
    const key=[generation,memberId,action,values.channel].join('/');
    if(isReminder){
      if(!pendingReminders.has(key))pendingReminders.set(key,crypto.randomUUID());
      values.requestId=pendingReminders.get(key);
    }
    if(['subscribe','unsubscribe'].includes(action))values.expectedRevision=data.member.revision;
    if(action==='unsubscribe'&&!values.channel){
      values.roeRevision=data.roe.preferenceRevision;
      values.offeringRevisions=Object.fromEntries(Object.entries(data.offerings).map(([dish,r])=>[dish,r.preferenceRevision]));
    }
    const result=await api(action,{space,memberId,generation,...values});
    if(isReminder)pendingReminders.delete(key);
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
    else if(['checkout','reserve','cancelReserve'].includes(action))await refresh();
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
   <b>仅消费与补入会</b><p>仅消费不入会、不开启提醒、不累计积分。已入会顾客选「本单仅消费」不会改变现有授权或会员资格。之后用同一顾客编号补入会，过去的散客订单保留在明细里，不补算积分，不计入会员画像和复购率。</p>
   <b>按实付金额积分</b><p>每笔券后实付满 1 元积 1 分，零头不跨单累积。例如消费 32.80 元，用券后实付 27.80 元，积 27 分。本演示积分只累计，不抵现。</p>
   <b>生日月满 25 减 5</b><p>每个生日月一张，入会即发，生日月已过则预发下一年。仅本人可在该月首日至末日使用一次，按北京时间核验。</p>
   <b>退款与取消</b><p>整单冲回原积分，退回已核销的券，原有效期不变。退款或取消的订单不计入复购。</p>
   <b>预订与消费分开</b><p>预售只登记今日一份，可取消，不收费、不积分。转为在售或代售后，核对价格再结账。代售只展示虚构供货方，不做真实结算。</p><b>提醒由顾客决定</b><p>微信、短信分别授权，均可不选。退订某个渠道时只作废该渠道的待发提醒，也可一键全部退订。开售提醒按菜品单独授权，每道菜每天至多提醒一次，可单独退订或一键全部退订。想吃只记录当天意向。模拟提醒不会实际发送。</p>
   <b>画像与问答</b><p>只统计所选日期内有效的会员消费。点单记录是推荐参考，不能代表顾客的固定喜好。问答在本机处理，不能发消息或修改账本。</p>
   <b>账本彼此隔离</b><p>演示账本含虚构样例。开售演示和三人抽测是独立的临时账本，关闭服务后清空。要保留自己的操作，请选练习账本。双方选择同一账本并核对会员编号。菜单价格为可调整的演示假设。</p>
  </div>`);
}

function init(){
  if(linkMode)$('#book option[value=own]').textContent='联动账本';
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
