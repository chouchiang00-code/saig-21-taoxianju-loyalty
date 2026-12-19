'use strict';

const http=require('node:http');
const net=require('node:net');
const fs=require('node:fs');
const path=require('node:path');
const {openBooks,BusinessError,localTime}=require('./business');

const {randomUUID,createHash}=require('node:crypto');
const databaseId=dir=>createHash('sha256').update(path.resolve(dir)).digest('hex').slice(0,24);
const {version}=require('./package.json');
const {createAdvisor}=require('./advisor');
const {buildPortrait}=require('./insights');
const roles={
  customer:new Set(['guest','checkout','join','subscribe','unsubscribe','roeOpt','roeWish','reserve','cancelReserve']),
  owner:new Set(['ask','purchase','refund','cancel','send','queue','dispatch','reset','price','supply','roeQueue','roeDispatch','roePlan','menuSave','menuEnable','presetSave','presetRemove'])
};
const loopback='127.0.0.1';
const publicDir=path.join(__dirname,'public');
const common={
  '/style.css':['style.css','text/css'],
  '/shared.js':['shared.js','text/javascript'],
  '/noodles.svg':['noodles.svg','image/svg+xml'],
  '/mark.svg':['mark.svg','image/svg+xml']
};
function fail(code,message,status=400){throw new BusinessError(code,message,status);}
async function readJSON(req){
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))fail('FORMAT','需要 JSON 请求。',415);
  const chunks=[];let n=0;
  for await (const chunk of req){ n+=chunk.length;if(n>8192)fail('LENGTH','请求过长。',413);chunks.push(chunk); }
  let data;
  try {data=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{fail('JSON','无法识别输入。');}
  if(!data || Array.isArray(data) || typeof data!=='object')fail('JSON','需要对象格式。');
  return data;
}
// 只在绑定失败时检查同一端口。直连 IPv4 回环，不使用系统代理，不跟随跳转。
function healthOn(port) {
  if(!Number.isInteger(port)||port<1||port>65535)return Promise.resolve(false);
  return new Promise(resolve=>{
    const agent=new http.Agent({keepAlive:false,proxyEnv:{}});
    agent.createConnection=()=>net.createConnection({host:'127.0.0.1',port,family:4});
    let done=false,request;
    const finish=ok=>{
      if(done)return;
      done=true;clearTimeout(deadline);
      request?.destroy();agent.destroy();resolve(ok);
    };
    // 总时限覆盖连接、响应头及读取正文，持续慢速发送也不会延长时限。
    const deadline=setTimeout(()=>finish(false),1400);
    request=http.get({hostname:'127.0.0.1',port,agent,path:'/api/health',
      headers:{Accept:'application/json',Connection:'close'},maxHeaderSize:8192},res=>{
      if(res.statusCode!==200 || !/^application\/json(?:\s*;|$)/i.test(res.headers['content-type']||''))return finish(false);
      let bytes=0;const chunks=[];
      res.on('data',chunk=>{
        bytes+=chunk.length;
        if(bytes>4096)return finish(false);
        chunks.push(chunk);
      });
      res.on('end',()=>{
        try{
          const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
          finish(body?.service==='tao21' && body?.ok===true?body:false);
        }catch{finish(false);}
      });
      res.on('error',()=>finish(false));
      res.on('aborted',()=>finish(false));
    });
    request.on('error',()=>finish(false));
  });
}
function openBrowser(url){
  if(!process.argv.includes('--open')||process.env.TAO21_NO_OPEN==='1'||process.platform!=='win32')return true;
  // 地址只允许本程序用经验证的数字端口拼出的回环网址。等待系统打开命令真正退出。
  if(!/^http:\/\/127\.0\.0\.1:\d{1,5}\/(?:entry)?$/.test(url))return false;
  const cmd=path.join(process.env.SystemRoot,'System32','cmd.exe');
  const result=require('node:child_process').spawnSync(cmd,['/d','/s','/c','start "" "'+url+'"'],{
    windowsHide:true,windowsVerbatimArguments:true,stdio:'pipe',timeout:8000
  });
  if(result.error || result.status!==0){
    console.error('自动打开浏览器失败，工作台仍在运行。请将下面的网址复制到浏览器地址栏：\n'+url);
    return false;
  }
  console.log('若浏览器没有显示页面，请手动打开 '+url);
  return true;
}

function matchingPair(a,b,customerPort,ownerPort) {
  return !!a && !!b && a.ok===true && b.ok===true && a.service==='tao21' && b.service==='tao21'
    && a.version===version && b.version===version && (a.mode==='linked')===!!process.env.TAO_LINK_DIR && a.role==='customer' && b.role==='owner' && !!a.instance && typeof a.instance==='string' && a.instance===b.instance
    && a.customerPort===customerPort && b.customerPort===customerPort
    && a.ownerPort===ownerPort && b.ownerPort===ownerPort;
}
async function findPair(customerPort,ownerPort,dir){
  const [a,b]=await Promise.all([healthOn(customerPort),healthOn(ownerPort)]);
  return matchingPair(a,b,customerPort,ownerPort)&&(!dir||a.store===databaseId(dir)&&b.store===a.store);
}
function resources(role){
  const entry=[role+'.html','text/html'];
  return {...common,'/':entry,'/index.html':entry,'/app.js':[role+'.js','text/javascript'],
    ...(role==='owner'?{'/entry':['entry.html','text/html'],'/portrait.js':['portrait.js','text/javascript'],
      '/portrait.css':['portrait.css','text/css']}:{'/customer.css':['customer.css','text/css']})};
}
function token(ctx,book){
  // 同进程写入和旧版进程写入都能被发现；刷新标记不含会员数据或交易详情。
  const key=[ctx.instance,book.now().slice(0,10),book.one('SELECT total_changes() AS n').n,book.one('PRAGMA data_version').data_version,book.bus?book.one('PRAGMA txg.data_version').data_version:0].join(':');
  return createHash('sha256').update(key).digest('hex').slice(0,24);
}
function makeListener(role,ctx) {
  const assets=resources(role);
  return http.createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    function json(status,body){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(body));}
    try{
      if(!ctx.books)fail('STARTING','双端尚未就绪。',503);
      // 角色由实际监听器决定。请求头、请求参数或用户填写的角色均不能改变角色。
      const host=req.headers.host, port=req.socket.localPort;
      if(![loopback+':'+port,'localhost:'+port].includes(host))fail('HOST','请求地址与本机端口不一致。',403);
      const origin='http://'+host;
      if(!req.url.startsWith('/') || req.url.startsWith('//'))fail('ROUTE','请求地址无效。',400);
      const url=new URL(req.url,origin);
      if(url.origin!==origin)fail('ORIGIN','请由本机页面访问。',403);
      const api=url.pathname.startsWith('/api/');
      if((req.headers.origin && req.headers.origin!==origin)
          || (api && req.headers['sec-fetch-site'] && !['none','same-origin'].includes(req.headers['sec-fetch-site']))
          || (api && req.headers.referer && !req.headers.referer.startsWith(origin+'/')))
        fail('ORIGIN','禁止跨端访问本机接口。',403);
      if(req.method==='GET' && Object.hasOwn(assets,url.pathname)){
        const [name,mime]=assets[url.pathname];
        let data=fs.readFileSync(path.join(publicDir,name));
        if(ctx.linked&&name==='shared.js')data="window.TAO_LINKED=true;\n"+data.toString('utf8');
        if(ctx.linked&&name==='entry.html')data=data.toString('utf8').replace(/<div class="demoLine">.*?<\/div>/,'<div class="demoLine"><b>三题联动</b><span>选择联动账本，扫码成交与门店结账汇入同一本流水。会员 M001 南星、M002 禾苗仅供模拟。</span></div>');
        if(name==='entry.html')data=data.toString('utf8').replaceAll('__CUSTOMER_PORT__',String(ctx.customerPort)).replaceAll('__OWNER_PORT__',String(ctx.ownerPort));
        res.writeHead(200,{'Content-Type':mime+'; charset=utf-8'});res.end(data);return;
      }
      if(!api)fail('ROUTE','未找到页面。',404);
      const op=url.pathname.slice(5);
      if(req.method==='GET'&&op==='health'){
        const {customerPort,ownerPort,instance}=ctx;
        return json(200,{ok:true,service:'tao21',version,role,mode:ctx.linked?'linked':'local',customerPort,ownerPort,instance,store:ctx.store});
      }
      const read=req.method==='GET'&&['state','version'].includes(op);
      if(!read && !roles[role].has(op)){
        if(roles.customer.has(op)||roles.owner.has(op)||['members','messages','report','orders'].includes(op)){
          fail('ROLE','该操作不属于当前端。',403);
        }
        fail('ROUTE','未找到接口。',404);
      }
      if(!read && req.method!=='POST')fail('METHOD','不支持该操作。',405);
      const p=read?Object.fromEntries(url.searchParams):await readJSON(req);
      if((p.role!==undefined && p.role!==role) || (url.searchParams.has('role')&&url.searchParams.get('role')!==role))
        fail('ROLE','角色由本机服务端口决定。',403);
      const space=p.space??'demo';
      if(!['demo','own','mini','fish'].includes(space))fail('SPACE','请选择有效账本。');
      const book=ctx.books[space];
      if(book.bus)book.transaction(book.inbound);
      if(op==='version')return json(200,{ok:true,revision:token(ctx,book)});
      if(op==='ask'){
        if(typeof p.question!=='string'||!p.question.trim()||p.question.length>180)
          fail('QUESTION','请用 1 至 180 个字描述想了解的问题。');
        const state=book.state({memberId:p.memberId,from:p.from,to:p.to});
        const revision=token(ctx,book);
        if(p.generation!==state.generation || p.revision!==revision)
          fail('STALE','账本已更新，请按最新画像重新提问。',409);
        const result=await ctx.advisor.ask(state,p.question.trim(),p.model!==false);
        if(ctx.books===null||revision!==token(ctx,book))
          fail('STALE','分析期间账本有变化，请按最新画像重新提问。',409);
        return json(200,{ok:true,...result,revision});
      }
      if(read){
        const state=role==='customer'?book.profile({memberId:p.memberId}):book.state(p);
        if(role==='owner'){state.portrait=buildPortrait(state);if(book.bus)state.link=book.linkInfo();}
        return json(200,{ok:true,role,...state,revision:token(ctx,book)});
      }
      if((['subscribe','unsubscribe','queue','send','price','reset','dispatch','supply','roeQueue','roeDispatch','roeWish','roeOpt','reserve','cancelReserve','menuSave','menuEnable','presetSave','presetRemove'].includes(op)||
        (op==='checkout'&&p.reservationId!==undefined))&&!p.generation)
        fail('STALE','请从最新账本重新操作。',409);
      if(['subscribe','unsubscribe'].includes(op)&&!Number.isSafeInteger(p.expectedRevision))
        fail('STALE','请核对当前授权记录后再更改提醒。',409);
      if(['queue','send'].includes(op)&&!p.requestId)fail('REQUEST','请提供提醒操作号。');
      return json(200,{ok:true,...book.mutate(op,p)});
    }catch(e){
      if(e instanceof BusinessError||e.status===409)return json(e.status,{ok:false,code:e.code,message:e.message});
      console.error('本地服务异常',e.code||e.name);
      json(500,{ok:false,code:'LOCAL_ERROR',message:'本地账本暂时无法操作，请检查数据目录权限并重试。'});
    }
  });
}
function bind(server,port){
  return new Promise((resolve,reject)=>{
    const failure=e=>reject(e);
    server.once('error',failure);
    server.listen(port,loopback,()=>{
      server.off('error',failure);
      resolve(server.address().port);
    });
  });
}
function stop(server){
  if(!server.listening)return Promise.resolve();
  return new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
}
async function startPair({customerPort=0,ownerPort=0,dir=path.join(__dirname,'.local'),clock,advisor=createAdvisor()}={}){
  if(customerPort!==0 && customerPort===ownerPort)throw new Error('顾客端和店主端需要两个不同的端口。');
  const ctx={instance:randomUUID(),advisor};
  const customer=makeListener('customer',ctx),owner=makeListener('owner',ctx);
  let closed=false;
  async function close(){
    if(closed)return;closed=true;
    const books=ctx.books;ctx.books=null;ctx.advisor.close();
    await Promise.all([stop(customer),stop(owner)]);
    if(books){for(const b of Object.values(books))b.close();}
  }
  try{
    ctx.customerPort=await bind(customer,customerPort);
    ctx.ownerPort=await bind(owner,ownerPort);
    // 两个端口均绑定成功才打开数据库，半对、冲突或复用都不会创建任何账本。
    ctx.linked=!!process.env.TAO_LINK_DIR;
    const folder=ctx.linked?path.join(process.env.TAO_LINK_DIR,'21'):dir;
    ctx.store=databaseId(folder);ctx.books=openBooks(folder,clock);
    if(ctx.linked)require('./sync.cjs').connect(ctx.books.own,process.env.TAO_LINK_DIR);
    return {customer,owner,customerPort:ctx.customerPort,ownerPort:ctx.ownerPort,instance:ctx.instance,close};
  }catch(e){await close();throw e;}
}
async function launch(){
  const option=(key,fallback)=>process.argv.includes(key)?process.argv[process.argv.indexOf(key)+1]:fallback;
  let customerPort=Number(option('--port',process.env.TAO21_PORT||9129));
  let ownerPort=Number(option('--owner-port',process.env.TAO21_OWNER_PORT||9229));
  const auto=!process.argv.includes('--port')&&!process.argv.includes('--owner-port')&&!process.env.TAO21_PORT&&!process.env.TAO21_OWNER_PORT;
  const target=option('--target','entry');
  if(!['entry','customer','owner'].includes(target))throw new Error('入口须为 entry、customer 或 owner。');
  if(![customerPort,ownerPort].every(n=>Number.isInteger(n)&&n>0&&n<=65535))throw new Error('端口须为 1 至 65535 的整数。');
  if(customerPort===ownerPort)throw new Error('顾客端和店主端需要两个不同的端口。');
  const dir=path.resolve(option('--data',process.env.TAO21_DATA_DIR||path.join(__dirname,'.local')));
  let pair,urls;
  while(!pair){
  urls={customer:'http://127.0.0.1:'+customerPort+'/',owner:'http://127.0.0.1:'+ownerPort+'/',entry:'http://127.0.0.1:'+ownerPort+'/entry'};
  try {pair=await startPair({customerPort,ownerPort,dir});}
  catch(e){
    if(!['EADDRINUSE','EACCES'].includes(e.code))throw e;
    if(await findPair(customerPort,ownerPort,process.env.TAO_LINK_DIR?path.join(process.env.TAO_LINK_DIR,'21'):dir)){
      console.log('已复用正在运行的陶仙居双端工作台和原有账本。 '+urls[target]);
      process.exitCode=openBrowser(urls[target])?0:2;
      return;
    }
    if(!auto||ownerPort>65335)throw new Error('端口 '+customerPort+' 或 '+ownerPort+' 已占用，无法确认属于同一套双端服务和账本。请指定另一组空闲端口。');
    customerPort=customerPort===9129?9321:customerPort+200;ownerPort=customerPort+100;
  }
  }
  console.log('陶仙居 · 双端复购助手\n顾客端 '+urls.customer+'\n店主端 '+urls.owner+'\n选择入口 '+urls.entry+'\n本地虚构演示 | 按 Ctrl+C 关闭双端');
  openBrowser(urls[target]);
  const start=localTime();
  if(start.slice(0,10)==='2026-12-19' && start.slice(11)<'18:00:00'){
    const end=Date.parse(start.slice(0,10)+'T18:00:00+08:00');
    const timer=setTimeout(()=>{console.log('当日赛时结束，关闭双端演示。');pair.close();},Math.max(1,end-Date.now()));
    timer.unref();
  }
  process.on('SIGINT',()=>pair.close());
  process.on('SIGTERM',()=>pair.close());
}
if(require.main===module)launch().catch(e=>{console.error('启动失败。'+(e.code||e.message));process.exitCode=1;});
module.exports={startPair,findPair,matchingPair,healthOn};
