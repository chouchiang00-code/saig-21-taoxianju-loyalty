'use strict';
// 三套本机程序可各自启动。仅专用联动启动器显式传入账本目录。所有金额单位为分。
const fs=require('node:fs'),path=require('node:path'),{DatabaseSync}=require('node:sqlite'),{randomUUID}=require('node:crypto');
const defaults=[['roe','鱼籽炸酱面','碗',1800],['fish','财鱼烧梅','份',1200],['dry','热干面','碗',600],['beef','牛肉炸酱面','碗',1600],['rice','香菇烧麦','份',800],['drink','桂花米酒','杯',500]];
const now=()=>new Date(Date.now()+28800000).toISOString().slice(0,19).replace('T',' ');
function must(v,message,code='LINK_INPUT'){if(!v)throw Object.assign(Error(message),{status:409,code})}
const num=(v,min=1,max=1e9)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
function clean(v,len,empty=false){
  must(typeof v==='string'&&v.trim().length<=len&&(empty||v.trim())&&!/[<>\p{Cc}]/u.test(v),'请核对联动菜名、单位或说明');
  return v.trim();
}
function openLink(source,dir=process.env.TAO_LINK_DIR,attached){
  source=String(source);must(['17','18','21','view'].includes(source),'来源不可识别');
  if(!dir)return {enabled:false,close(){},menu:()=>[],plans:()=>[],sales:()=>[]};
  fs.mkdirSync(dir,{recursive:true});
  const file=path.resolve(dir,'陶仙居联动.sqlite'),db=attached||new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout=5000');
  if(attached)db.prepare('ATTACH DATABASE ? AS txg').run(file);
  const schema=attached?'txg.':'main.';
  const stmt=s=>db.prepare(s.replaceAll('$db.',schema));
  const rows=(s,...args)=>stmt(s).all(...args).map(x=>JSON.parse(x.data));
  function atomic(fn){
    if(db.isTransaction)return fn();
    db.exec('BEGIN IMMEDIATE');
    try{const v=fn();db.exec('COMMIT');return v}catch(e){db.exec('ROLLBACK');throw e}
  }
  atomic(()=>{
    for(const tbl of ['tx_menu','tx_sales','tx_plans'])stmt('CREATE TABLE IF NOT EXISTS $db.'+tbl+' (key TEXT PRIMARY KEY,data TEXT NOT NULL)').run();
    for(const [id,label,unit,price] of defaults)stmt('INSERT OR IGNORE INTO $db.tx_menu VALUES(?,?)').run(id,JSON.stringify({id,label,unit,price,note:'',enabled:true,status:'open',supplier:'',revision:1}));
  });
  function put(table,key,x){stmt('INSERT INTO $db.'+table+' VALUES(?,?) ON CONFLICT(key) DO UPDATE SET data=excluded.data').run(key,JSON.stringify(x));return x}
  function menu(){
    const day=now().slice(0,10);
    return rows('SELECT data FROM $db.tx_menu ORDER BY rowid').map(x=>x.day&&x.day!==day?{...x,status:'waiting',supplier:'',statusLabel:'',statusNote:''}:x);
  }
  function save(p){
    return atomic(()=>{
      must(source==='17'||source==='21','只有菜单管理端可以改菜品');
      const list=menu(),old=list.find(i=>i.id===p.id);
      must(old?p.revision===old.revision:!p.id&&p.revision===0,'菜单已更新，请刷新后再确认','STALE');
      must(old||list.length<40,'上限为40道菜，含已下架');
      const x={enabled:true,status:'waiting',note:'',supplier:'',...old,...p},id=old?.id||'D-'+randomUUID().replaceAll('-','');
      const label=clean(x.label,24),unit=clean(x.unit,6),note=clean(x.note,60,true);
      must(!list.some(v=>v.id!==id&&v.label.normalize('NFKC').toLowerCase()===label.normalize('NFKC').toLowerCase()),'有重名菜品');
      must(num(x.price,1,9999999)&&typeof x.enabled==='boolean','请核对单价与上架状态');
      const status=x.enabled?x.status:'waiting',supplier=status==='agency'?clean(x.supplier,24):'';
      must(['open','agency','sold','preorder','waiting'].includes(status),'供应状态无效');
      if(status==='agency')must(/^[\p{L}\p{N} ·、_（）()\-]{1,24}$/u.test(supplier)&&!/\d{7}/.test(supplier),'请输入虚构供货方');
      const custom=source==='21'||old?.status===status;
      const statusLabel=custom?clean(x.statusLabel||'',16,true):'',statusNote=custom?clean(x.statusNote||'',60,true):'';
      // 更换销售单位后，不能把旧建议的份数套到新单位上。
      if(old&&old.unit!==unit)stmt('DELETE FROM $db.tx_plans WHERE key=?').run(id);
      return put('tx_menu',id,{id,label,unit,price:x.price,note,enabled:x.enabled,status,supplier,statusLabel,statusNote,day:now().slice(0,10),revision:(old?.revision||0)+1});
    });
  }
  function sale(p){
    return atomic(()=>{
      must(source!=='view'&&typeof p.id==='string'&&p.id.trim()&&p.id.length<=96,'订单号不完整');
      const key=source+'/'+p.id,old=rows('SELECT data FROM $db.tx_sales WHERE key=?',key)[0];
      must(['paid','refunded','cancelled'].includes(p.status)&&num(p.paid),'请核对成交状态及实收金额');
      const memberId=source==='18'?'':p.memberId||'';
      must(source!=='17'||['','M001','M002'].includes(memberId),'请选择演示会员或散客');
      must(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(p.time),'时间格式应为北京时间年月日 时分秒');
      must(Array.isArray(p.lines)&&p.lines.length&&p.lines.length<=80,'缺少菜品明细');
      const lines=p.lines.map(v=>{
        must(num(v.qty,1,99999)&&num(v.price,0),'数量或金额无效');
        return {id:clean(v.id,80),label:clean(v.label,64),qty:v.qty,unit:clean(v.unit,6),price:v.price};
      });
      if(source==='17')must(p.paid===lines.reduce((a,b)=>a+b.price*b.qty,0),'扫码单的金额与菜品不符');
      const x={source,id:p.id,time:p.time,memberId,lines,paid:p.paid,status:p.status};
      if(old){
        must(old.paid===p.paid&&old.memberId===memberId&&JSON.stringify(old.lines)===JSON.stringify(lines),'同一订单的明细不可更改','LINK_CONFLICT');
        if(old.status===p.status||p.status==='paid')return old;
        must(old.status==='paid','订单已关闭');x.time=old.time;
      }
      if(x.status!=='paid')x.closedAt=now();
      return put('tx_sales',key,x);
    });
  }
  function plan({id,day,qty,reason}){
    must(source==='18'&&menu().some(x=>x.id===id)&&num(qty,0,100000)&&/^\d{4}-\d\d-\d\d$/.test(day),'请核对备料菜品、日期和数量');
    return put('tx_plans',id,{id,day,qty,reason:clean(reason,1000,true),at:now()});
  }
  return {enabled:true,menu,save,sale,plan,sales:()=>rows('SELECT data FROM $db.tx_sales ORDER BY rowid'),plans:()=>rows('SELECT data FROM $db.tx_plans ORDER BY rowid'),close(){if(!attached)db.close()}};
}
module.exports={openLink};
