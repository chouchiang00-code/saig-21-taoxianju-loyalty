
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http');
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const {spawn}=require('node:child_process');
const {startPair,matchingPair,findPair,healthOn}=require('../server');
const src=path.resolve(__dirname,'..'),root=path.resolve(src,'..');
const win=process.platform==='win32';

async function listen(server,fn){
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,'127.0.0.1',resolve);
  });
  try{return await fn(server.address().port);}
  finally{
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
  }
}
function reply(res,body,status=200,headers={}){
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8',...headers});res.end(JSON.stringify(body));
}
function temp(t,stop){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'陶仙居 双端验证 '));
  t.after(async()=>{
    if(stop)await stop();
    for(const name of ['demo.sqlite','practice.sqlite','capture.cjs']){
      const f=path.join(dir,name);if(fs.existsSync(f))fs.unlinkSync(f);
    }
    fs.rmdirSync(dir);
  });
  return dir;
}
async function pairFor(t){
  let p;
  const dir=temp(t,async()=>{if(p)await p.close();});
  p=await startPair({dir});
  return {...p,dir};
}
const customer=p=>'http://127.0.0.1:'+p.customerPort;
const owner=p=>'http://127.0.0.1:'+p.ownerPort;
async function get(url){return (await fetch(url)).json();}
async function post(base,action,body,headers={}){
  const response=await fetch(base+'/api/'+action,{method:'POST',
    headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
  return {status:response.status,...await response.json()};
}
function runLauncher(pair,dir,{script='',env={},args=[],cwd=src,expectConflict=false}={}){
  return new Promise((resolve,reject)=>{
    const command=script?'cmd.exe':process.execPath;
    const options=script?['/d','/c',script,...args]:['server.js',...args];
    const ps=spawn(command,options,{cwd,windowsHide:true,stdio:['pipe','pipe','pipe'],
      env:{...process.env,TAO21_PORT:String(pair.customerPort),TAO21_OWNER_PORT:String(pair.ownerPort),
        TAO21_NO_OPEN:'1',TAO21_DATA_DIR:dir,...env}});
    const buffers=[];ps.stdout.on('data',b=>buffers.push(b));ps.stderr.on('data',b=>buffers.push(b));
    if(!script||expectConflict)ps.stdin.end();
    const limit=setTimeout(()=>{ps.kill();reject(new Error('重复启动超时'));},9000);
    ps.on('error',reject);
    ps.on('close',code=>{clearTimeout(limit);resolve({code,text:Buffer.concat(buffers).toString('utf8')});});
  });
}
test('17 监听器角色和端口成对，入口只从店主端提供，静态资源按角色取用',async t=>{
  const p=await pairFor(t);const a=await healthOn(p.customerPort),b=await healthOn(p.ownerPort);
  assert.equal(a.role,'customer');assert.equal(b.role,'owner');assert.equal(a.instance,b.instance);
  assert.notEqual(a.customerPort,b.ownerPort);assert.equal(matchingPair(a,b,p.customerPort,p.ownerPort),true);
  assert.equal(matchingPair(b,a,p.customerPort,p.ownerPort),false);
  assert.equal(matchingPair(a,{...b,instance:'another'},p.customerPort,p.ownerPort),false);
  assert.equal(matchingPair(a,{...b,ok:'true'},p.customerPort,p.ownerPort),false);
  for(const route of ['/entry','/owner.js','/owner.html','/business.js','/.local/demo.sqlite'])assert.equal((await fetch(customer(p)+route)).status,404);
  const entry=await(await fetch(owner(p)+'/entry')).text();
  assert.ok(entry.includes(customer(p)+'/'));assert.ok(entry.includes(owner(p)+'/'));
  const c=await(await fetch(customer(p)+'/app.js')).text(),o=await(await fetch(owner(p)+'/app.js')).text();
  assert.ok(c.includes("mutate('join'")&&!c.includes("mutate('purchase'"));
  assert.ok(!o.includes("mutate('join'")&&o.includes("mutate('purchase'"));
});
test('18 顾客端不能写账、发提醒、查询全店数据或重置，店主不能入会或更改授权',async t=>{
  const p=await pairFor(t),c=customer(p),o=owner(p),input={memberId:'G001',channel:'wechat',consent:true,confirm:true};
  const before=await get(o+'/api/state');
  for(const op of ['purchase','refund','cancel','queue','send','dispatch','reset']){
    assert.equal((await post(c,op,input)).status,403);
    assert.equal((await post(c,op,{...input,role:'owner'})).status,403);
  }
  for(const op of ['guest','join','subscribe','unsubscribe']){
    assert.equal((await post(o,op,input)).status,403);
    assert.equal((await post(o,op,{...input,role:'customer'})).status,403);
  }
  for(const key of ['report','members','messages','orders'])assert.equal((await fetch(c+'/api/'+key)).status,403);
  assert.equal((await fetch(c+'/api/state?role=owner')).status,403);
  assert.deepEqual(await get(o+'/api/state'),before);
  const personal=await get(c+'/api/state?memberId=M003');
  for(const key of ['report','members','messages','content'])assert.equal(Object.hasOwn(personal,key),false);
  assert.ok(personal.orders.every(order=>order.memberId==='M003'));
  assert.ok(personal.ledger.every(order=>order.memberId==='M003'));
});
test('19 拒绝另一端的 Origin、Referer、Fetch Metadata 和伪造 Host',async t=>{
  const p=await pairFor(t),c=customer(p),o=owner(p);
  for(const h of [{Origin:o},{Origin:'null'},{Referer:o+'/'},{'Sec-Fetch-Site':'same-site'}]){
    assert.equal((await post(c,'join',{memberId:'G001'},h)).status,403);
  }
  const result=await new Promise((resolve,reject)=>{
    const q=http.request({hostname:'127.0.0.1',port:p.customerPort,path:'/api/join',method:'POST',
      headers:{Host:'127.0.0.1:'+p.ownerPort,'Content-Type':'application/json'}},res=>{res.resume();resolve(res.statusCode);});
    q.on('error',reject);q.end('{"memberId":"G001"}');
  });
  assert.equal(result,403);assert.equal((await get(c+'/api/state')).member.joined,null);
  assert.equal((await post(c,'join',{memberId:'G001'},{Origin:c})).ok,true);
});
test('20 跨端同步交易、撤销、订阅和退订，两个账本互不影响',async t=>{
  const p=await pairFor(t),c=customer(p),o=owner(p);
  const before=await get(c+'/api/version?space=own');
  const {memberId}=await post(c,'guest',{name:'南叶子'});
  const member={memberId},path='/api/state?memberId='+memberId;
  const join=await post(c,'join',member);assert.ok(join.coupon);
  const personal=await get(c+path);assert.equal((await get(o+path)).member.channel,'');
  const r=await post(o,'purchase',{...member,orderId:'NEW-30',amount:'28.60',coupon:join.coupon});
  assert.equal(r.points,23);
  assert.notEqual((await get(c+'/api/version')).revision,personal.revision);
  assert.equal((await get(c+path)).member.points,23);
  await post(o,'refund',{...member,orderId:r.orderId});assert.equal((await get(c+path)).member.points,0);
  member.generation=personal.generation;
  await post(c,'subscribe',{...member,channel:'sms',consent:true,expectedRevision:personal.member.revision});
  const pending=await post(o,'queue',{...member,channel:'sms',requestId:'test-case-20'});
  assert.equal(pending.state,'queued');assert.equal((await post(c,'unsubscribe',{...member,expectedRevision:1})).blocked,1);
  assert.equal((await get(o+path)).messages[0].state,'blocked');
  assert.equal((await post(o,'dispatch',{...member,job:pending.job})).state,'blocked');
  assert.deepEqual(await get(c+'/api/version?space=own'),before);
});
test('21 两端任一被其他程序占用，不创建账本、不误复用、不关闭对方',async t=>{
  const root=temp(t);const dir=path.join(root,'不应创建');
  await listen(http.createServer((req,res)=>reply(res,{ok:true,service:'not-tao21'})),async busy=>{
    const available=await listen(http.createServer(),async port=>port);
    for(const ports of [{customerPort:busy,ownerPort:available},{customerPort:available,ownerPort:busy}]){
      const result=await runLauncher(ports,dir,{script:win?'一键启动.cmd':'',expectConflict:true});
      assert.equal(result.code,1,result.text);assert.match(result.text,/无法确认属于同一套/);
      assert.equal(fs.existsSync(dir),false);assert.equal((await get('http://127.0.0.1:'+busy+'/api/health')).service,'not-tao21');
      assert.equal(await healthOn(available),false);
    }
  });
});
test('22 错配两个正常实例、交换端口、使用相同端口，均拒绝复用',async t=>{
  const a=await pairFor(t),b=await pairFor(t);const dir=path.join(a.dir,'无新写入');
  for(const ports of [
    {customerPort:a.customerPort,ownerPort:b.ownerPort},
    {customerPort:a.ownerPort,ownerPort:a.customerPort},
    {customerPort:a.customerPort,ownerPort:a.customerPort}
  ]){
    const result=await runLauncher(ports,dir);
    assert.equal(result.code,1,result.text);assert.equal(fs.existsSync(dir),false);
  }
  assert.ok(await findPair(a.customerPort,a.ownerPort));assert.ok(await findPair(b.customerPort,b.ownerPort));
});
test('23 环境代理不可接收健康检查，连接不跟随重定向',async t=>{
  const p=await pairFor(t);let hits=0;
  await listen(http.createServer((req,res)=>{hits++;reply(res,{ok:true});}),async proxy=>{
    const proxyURL='http://127.0.0.1:'+proxy;
    const a=await runLauncher(p,p.dir,{args:['--open'],env:{
      NODE_USE_ENV_PROXY:'1',HTTP_PROXY:proxyURL,HTTPS_PROXY:proxyURL,NO_PROXY:'',
      http_proxy:proxyURL,https_proxy:proxyURL,no_proxy:''
    }});
    assert.equal(a.code,0,a.text);assert.equal(hits,0);
    await listen(http.createServer((req,res)=>reply(res,{service:'tao21',ok:true},302,{Location:proxyURL+'/api/health'})),async port=>{
      assert.equal(await healthOn(port),false);
    });
    assert.equal(hits,0);
  });
});
test('24 拒绝错类型、错误状态码、错误服务名、超长响应和非 JSON',async()=>{
  const cases=[
    r=>reply(r,{ok:'true',service:'tao21'}),
    r=>reply(r,{ok:false,service:'tao21'}),
    r=>reply(r,{ok:1,service:'tao21'}),
    r=>reply(r,{ok:true,service:'tao21'},503),
    r=>reply(r,{ok:true,service:'tao210'}),
    r=>reply(r,{ok:true,service:'tao21',extra:'a'.repeat(4100)}),
    r=>reply(r,{ok:true,service:'tao21'},200,{'Content-Type':'text/html'}),
    r=>{r.writeHead(200,{'Content-Type':'application/json'});r.end('not json');}
  ];
  for(const send of cases)await listen(http.createServer((req,res)=>send(res)),async port=>assert.equal(await healthOn(port),false));
});
test('25 持续小流量响应受 1.4 秒总超时约束',async()=>{
  await listen(http.createServer((req,res)=>{
    res.writeHead(200,{'Content-Type':'application/json'});res.write('{');
    const timer=setInterval(()=>res.write(' '),80);res.on('close',()=>clearInterval(timer));
  }),async port=>{
    const start=Date.now();assert.equal(await healthOn(port),false);
    const duration=Date.now()-start;
    assert.ok(duration>=1100&&duration<3500,'总耗时 '+duration+'ms');
  });
});
test('相同端口的其他账本不能被误复用，也不能创建请求目录',async t=>{
  const p=await pairFor(t),other=path.join(p.dir,'另一账本');
  const result=await runLauncher(p,other);
  assert.equal(result.code,1);
  assert.equal(fs.existsSync(other),false);
  assert.equal(await findPair(p.customerPort,p.ownerPort,other),false);
  assert.equal(await findPair(p.customerPort,p.ownerPort,p.dir),true);
});
test('26 Windows 两目录共六个批处理均复用同一套双端服务，成功不暂停',{skip:!win},async t=>{
  const p=await pairFor(t),dir=path.join(p.dir,'不能创建');
  const initial=await get(owner(p)+'/api/state');
  const locations=fs.existsSync(path.join(root,'一键启动.cmd'))?[src,root]:[src];
  for(const cwd of locations)for(const [script,href] of [['一键启动.cmd',owner(p)+'/entry'],['顾客端.cmd',customer(p)+'/'],['店主端.cmd',owner(p)+'/']]){
    const r=await runLauncher(p,p.dir,{cwd,script});
    assert.equal(r.code,0,r.text);assert.ok(r.text.includes(href),r.text);
    assert.equal(fs.existsSync(dir),false);
  }
  assert.deepEqual(await get(owner(p)+'/api/state'),initial);
});
test('27 Windows 复用后浏览器目标参数、静默开关和失败回退分支',{skip:!win},async t=>{
  const p=await pairFor(t),hook=path.join(p.dir,'capture.cjs'),dir=path.join(p.dir,'不能创建');
  // 仅拦截测试子进程内的浏览器系统调用，双端启动与健康检查照常执行。
  fs.writeFileSync(hook,[
    "const child=require('node:child_process');",
    "child.spawnSync=(cmd,args,opts)=>{",
    "  console.log('OPEN_ARGS='+JSON.stringify([cmd,...args,opts.windowsHide,opts.windowsVerbatimArguments,opts.timeout]));",
    "  return {status:process.env.FAIL_OPEN==='1'?1:0};",
    "};"
  ].join('\n'));
  const hookOptions='--require "'+hook.replaceAll('\\','/')+'"';
  for(const [target,href] of [['entry',owner(p)+'/entry'],['customer',customer(p)+'/'],['owner',owner(p)+'/']]){
    for(const [silent,bad] of [['0','0'],['1','0'],['0','1']]){
      const a=await runLauncher(p,p.dir,{args:['--open','--target',target],env:{NODE_OPTIONS:hookOptions,TAO21_NO_OPEN:silent,FAIL_OPEN:bad}});
      const calls=a.text.split(/\r?\n/).filter(x=>x.startsWith('OPEN_ARGS=')).map(x=>JSON.parse(x.slice(10)));
      const expected=silent==='0'?[[path.join(process.env.SystemRoot,'System32','cmd.exe'),'/d','/s','/c','start "" "'+href+'"',true,true,8000]]:[];
      assert.deepEqual(calls,expected);assert.equal(a.code,bad==='1'?2:0,a.text);assert.ok(a.text.includes(href));
      if(bad==='1')assert.match(a.text,/自动打开浏览器失败/);
    }
  }
  assert.equal(fs.existsSync(dir),false);
});
