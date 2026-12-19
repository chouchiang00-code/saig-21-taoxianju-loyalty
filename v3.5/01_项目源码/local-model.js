'use strict';
// 模型只在店主提问时启动。独立监听回环接口，不更改用户的 Ollama 实例或全局配置。
const {spawn}=require('node:child_process');
const http=require('node:http');
const net=require('node:net');
const path=require('node:path');
const fs=require('node:fs');
const {setTimeout:delay}=require('node:timers/promises');
const host='127.0.0.1';
function freePort(){
  return new Promise((resolve,reject)=>{
    const listener=net.createServer();
    listener.once('error',reject);
    listener.listen(0,host,()=>{
      const port=listener.address().port;
      listener.close(()=>resolve(port));
    });
  });
}
function call(port,endpoint,body,timeout){
  return new Promise((resolve,reject)=>{
    // 使用直连，不读取系统代理，不跟随重定向。
    const agent=new http.Agent({keepAlive:false,proxyEnv:{}});
    agent.createConnection=()=>net.createConnection({host,port,family:4});
    const request=http.request({hostname:host,port,agent,path:endpoint,method:body?'POST':'GET',
      headers:{'Content-Type':'application/json',Connection:'close'}},res=>{
      if(res.statusCode!==200){res.resume();reject(new Error('MODEL_HTTP'));return;}
      const chunks=[];let bytes=0;
      res.on('data',chunk=>{
        bytes+=chunk.length;
        if(bytes>65536)return request.destroy(new Error('MODEL_BODY'));
        chunks.push(chunk);
      });
      res.on('error',reject);
      res.on('end',()=>{
        try{resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));}
        catch{reject(new Error('MODEL_JSON'));}
      });
    });
    const timer=setTimeout(()=>request.destroy(new Error('MODEL_TIMEOUT')),timeout);
    request.on('close',()=>{clearTimeout(timer);agent.destroy();});
    request.on('error',reject);
    request.end(body?JSON.stringify(body):undefined);
  });
}
function localModel(){
  let child,port,model,closed=false;
  async function start(){
    if(closed||process.env.TAO21_AI==='off')throw new Error('MODEL_OFF');
    if(child&&model)return;
    const exe=process.platform==='win32'?path.join(process.env.LOCALAPPDATA||'','Programs','Ollama','ollama.exe'):'ollama';
    const bin=fs.existsSync(exe)?exe:'ollama';
    const requested=process.env.TAO21_MODEL||'qwen2.5:3b-instruct-q4_K_M';
    if(!/^[a-z0-9._-]+:[a-z0-9._-]+$/i.test(requested)||/cloud/i.test(requested))throw new Error('MODEL_NAME');
    port=await freePort();
    if(closed)throw new Error('MODEL_OFF');
    const proc=child=spawn(bin,['serve'],{windowsHide:true,stdio:'ignore',
      env:{...process.env,OLLAMA_HOST:host+':'+port,OLLAMA_NO_CLOUD:'1',OLLAMA_KEEP_ALIVE:'2m',OLLAMA_NUM_PARALLEL:'1'}});
    const stopped=()=>{if(child===proc){child=null;model=null;}};
    proc.on('error',stopped);proc.on('exit',stopped);
    for(let i=0;i<35&&child===proc;i++){
      await delay(100);
      if(child!==proc)break;
      const tags=await call(port,'/api/tags',null,650).catch(()=>null);
      if(!tags)continue;
      const installed=tags.models?.find(m=>m.name.toLowerCase()===requested.toLowerCase()&&!m.remote_host&&!m.remote_model);
      if(!installed)break;
      model=installed.name;
      return;
    }
    if(child===proc){proc.kill();stopped();}
    throw new Error('MODEL_UNAVAILABLE');
  }
  return {
    async generate(messages,format){
      await start();
      const response=await call(port,'/api/chat',{model,stream:false,format,messages,keep_alive:'2m',
        options:{temperature:0,num_ctx:3072,num_predict:180,seed:21}},32000);
      if(!response.done||!response.message?.content)throw new Error('MODEL_EMPTY');
      return {model,plan:JSON.parse(response.message.content)};
    },
    close(){closed=true;if(child)child.kill();child=null;model=null;}
  };
}
module.exports={localModel};
