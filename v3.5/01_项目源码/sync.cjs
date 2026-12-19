'use strict';
const {openLink}=require('./link.cjs');
const {createHash}=require('node:crypto');
// 在 #21 自己的事务内附加共享账本。普通演示、三人账本不接入。
function connect(b,dir){
 const bus=openLink('21',dir,b.db);
 b.bus=bus;
 b.db.exec(`CREATE TABLE IF NOT EXISTS links (id TEXT PRIMARY KEY,name TEXT UNIQUE,stamp TEXT);
   CREATE TABLE IF NOT EXISTS imports (ticket TEXT PRIMARY KEY,source TEXT,origin TEXT);
   CREATE TABLE IF NOT EXISTS parts(ticket TEXT,dish TEXT,qty INTEGER,PRIMARY KEY(ticket,dish));`);
 const link=(id)=>b.one('SELECT * FROM links WHERE id=?',id);
 const byName=name=>b.one('SELECT * FROM links WHERE name=?',name);
 const stamp=x=>x.revision+'/'+x.status;
 function store(x,name){
   b.run('INSERT INTO links VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET stamp=excluded.stamp',x.id,name,stamp(x));
 }
 b.transaction(()=>{
   const t=b.now();
   for(const [id,name] of [['M001','南星'],['M002','禾苗'],['SG00','联动散客']]){
     if(b.one('SELECT id FROM members WHERE id=?',id))continue;
     b.run('INSERT INTO members(id,name,birthday) VALUES(?,?,?)',id,name,Number(t.slice(5,7)));
     if(id!=='SG00')b.join({memberId:id},t);
   }
 });
 function inbound(){
   const t=b.now(),day=t.slice(0,10);
   for(const x of bus.menu()){
     const old=link(x.id);
     if(old?.stamp===stamp(x))continue;
     const name=old?.name||(x.id==='roe'?'鱼籽炸酱面':'ITEM-'+x.id);
     const prev=b.menuNow().find(i=>i.name===name);
     const item={name,label:x.label,price:x.price,unit:x.unit,note:x.note,enabled:x.enabled,menuRevision:(prev?.menuRevision||0)+1};
     b.saveItem(item);
     b.run('INSERT INTO priceList(dish,price,updated) VALUES(?,?,?) ON CONFLICT(dish) DO UPDATE SET price=excluded.price,updated=excluded.updated',name,x.price,t);
     const prevStatus=b.roe.supply(day,name,item);
     if(!item.enabled||prev?.enabled===false)b.roe.setAvailability(name,item.enabled,t);
     if(item.enabled&&(x.status!==prevStatus.status||x.supplier!==prevStatus.supplier||prev?.enabled===false)){
       b.roe.changeSupply({dish:name,status:x.status,supplier:x.supplier,expectedRevision:b.roe.supply(day,name,item).revision},t);
     }
     store(x,name);
   }
   for(const row of bus.sales()){
     if(row.source==='21')continue;
     const short=/^[a-z0-9_-]{1,30}$/i.test(row.id)?row.id.toUpperCase():createHash('sha256').update(row.id).digest('hex').slice(0,26).toUpperCase();
     const ticket=/^TX17-[0-9a-f-]{36}$/i.test(row.id)&&row.source==='17'?row.id:row.source==='18'&&/^[a-f0-9-]{36}$/i.test(row.id)?'T18-'+row.id:'T'+row.source+'-'+short,memberId=row.memberId||'SG00',guest=!row.memberId;
     const old=b.one('SELECT * FROM orders WHERE orderId=?',ticket);
     if(!old){
       const m=b.find(memberId),points=guest?0:Math.floor(row.paid/100);
       const first=link(row.lines[0].id),label=row.lines.map(i=>i.label+' × '+i.qty+i.unit).join('、');
       b.run('INSERT INTO imports VALUES(?,?,?)',ticket,row.source,row.id);
       for(const l of row.lines){
         const k=link(l.id);
         if(k)b.run('INSERT INTO parts VALUES(?,?,?) ON CONFLICT(ticket,dish) DO UPDATE SET qty=qty+excluded.qty',ticket,k.name,l.qty);
       }
       b.run("INSERT INTO orders(orderId,memberId,time,gross,discount,paid,points,coupon,status,guest,dish,taste,supplier,label,unit) VALUES(?,?,?,?,?,?,?,NULL,'paid',?,?,?,'',?,?)",
           ticket,memberId,row.time,row.paid,0,row.paid,points,+guest,row.lines.length===1?(first?.name||''):'','',label,'单');
       if(!guest)b.logPoints(m,ticket,'paid',points,row.time);
     }
     if(row.status!=='paid'&&(!old||old.status==='paid'))b.reverse({memberId,orderId:ticket},row.status,row.closedAt||t,true);
   }
 }
 function outbound(op,p,result){
   if(['menuSave','menuEnable','price','supply'].includes(op)){
     const name=result.item?.name||result.dish||p.dish;
     const item=b.menuItem(name,undefined,true),r=b.roe.supply(b.now().slice(0,10),name,item);
     const id=byName(name)?.id,revision=id?bus.menu().find(x=>x.id===id).revision:0;
     const x=bus.save({...item,id,revision,status:r.status==='pending'?'open':r.status,supplier:r.supplier,statusLabel:r.presetId?r.statusLabel:'',statusNote:r.statusNote||''});
     store(x,name);
   }
   if(['purchase','checkout','refund','cancel'].includes(op)){
     const o=b.one('SELECT * FROM orders WHERE orderId=?',result.orderId);
     const first=bus.sales().find(x=>x.source==='21'&&x.id===o.orderId);
     const lines=first?.lines||[{id:byName(o.dish)?.id||'cash',label:o.label||'门店收银',qty:1,unit:o.unit||'单',price:o.gross}];
     bus.sale({id:o.orderId,time:o.time,memberId:o.guest?'':o.memberId,paid:o.paid,lines,status:o.status});
   }
 }
 b.inbound=inbound;b.outbound=outbound;
 b.linkInfo=()=>({plans:bus.plans().map(p=>({...p,dish:link(p.id)?.name})),sales:bus.sales().slice(-30).reverse()});
 b.transaction(inbound);
}
module.exports={connect};
