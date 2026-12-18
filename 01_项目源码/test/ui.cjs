
'use strict';
// 双端浏览器回归。常规复测只输出到独立目录，不覆盖正式材料。
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {startPair}=require('../server');
const {localTime}=require('../business');
const root=path.resolve(__dirname,'../..');
const collect=process.argv.includes('--collect');
const results=collect?path.join(root,'03_自测与验收'):path.join(root,'_复测输出');
const images=collect?path.join(root,'04_提交材料','关键截图'):path.join(results,'截图');
fs.mkdirSync(results,{recursive:true});fs.mkdirSync(images,{recursive:true});
const trace={version:'2.0.0',started:localTime(),system:process.platform,node:process.version,runs:[]};
async function run(channel,width,height,shots) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'双端浏览器自测 '));
  const pair=await startPair({dir});
  const customer='http://127.0.0.1:'+pair.customerPort;
  const owner='http://127.0.0.1:'+pair.ownerPort;
  const browser=await chromium.launch({channel,headless:true});
  const record={browser:channel,version:browser.version(),width,height,checks:[],screenshots:[],requests:[],errors:[]};
  trace.runs.push(record);
  const context=await browser.newContext({viewport:{width,height},hasTouch:width<500,isMobile:width<500,locale:'zh-CN',deviceScaleFactor:1,acceptDownloads:true});
  context.setDefaultTimeout(8000);
  context.on('page',page=>page.on('pageerror',e=>record.errors.push(e.message)));
  record.browserInternal={};
  context.on('request',r=>{
    const u=new URL(r.url());
    if([customer,owner].includes(u.origin))return;
    // 导出 CSV 时部分浏览器会打开内建下载页面。单独统计浏览器内部资源，其他来源仍视作错误。
    const kind=u.protocol+'//'+u.host;
    if(['edge:','edge-untrusted:','chrome:','chrome-untrusted:'].includes(u.protocol)){
      record.browserInternal[kind]=(record.browserInternal[kind]||0)+1;
    }else record.errors.push('非本地请求 '+kind);
  });
  context.on('response',async res=>{
    if(res.request().method()!=='POST')return;
    try{
      const payload=res.request().postDataJSON(),result=await res.json();
      const url=new URL(res.url());delete payload.generation;
      record.requests.push({role:url.origin===customer?'customer':'owner',path:url.pathname,input:payload,status:res.status(),result});
    }catch(e){record.errors.push(e.message);}
  });
  const check=(name,got,expected)=>{assert.deepEqual(got,expected,name);record.checks.push({name,expected,got});};
  const click=(page,s)=>page.locator(s).first().click();
  const fill=(page,s,v)=>page.locator(s).fill(v);
  const text=(page,s)=>page.locator(s).first().innerText();
  const ready=async p=>{await p.locator('main:not([inert]) h1').waitFor();};
  const wait=async (p,s)=>{await p.locator(s).first().waitFor();await ready(p);};
  const waitText=async (p,selector,value)=>{
    await p.waitForFunction(([sel,expected])=>document.querySelector(sel)?.innerText.includes(expected),[selector,value]);await ready(p);
  };
  const snapshot=async(p,name)=>{
    if(!shots)return;
    await p.waitForFunction(()=>document.querySelector('#toast').hidden);
    await p.evaluate(()=>document.fonts.ready);await p.evaluate(()=>window.scrollTo(0,0));
    await p.screenshot({path:path.join(images,name+'.png'),fullPage:true});record.screenshots.push(name+'.png');
  };
  const metrics=async(p,name)=>{
    const info=await p.evaluate(()=>[innerWidth,document.documentElement.scrollWidth,
       [...document.querySelectorAll('button:not([hidden])')].filter(b=>b.getBoundingClientRect().right>innerWidth+.1).length]);
    check(name+' 无横向溢出',info[1]<=info[0]&&info[2]===0,true);
  };
  const state=async (base=owner,id='G001',space='demo')=>(await fetch(base+'/api/state?space='+space+'&memberId='+id)).json();
  let c,o;
  try{
    const entry=await context.newPage();
    await entry.goto(owner+'/entry');await entry.locator('#ownerEntry').waitFor();await metrics(entry,'双端选择');
    for(const [id,base] of [['customerEntry',customer],['ownerEntry',owner]]){
      const popup=context.waitForEvent('page');await click(entry,'#'+id);
      const page=await popup;await ready(page);
      check(id+' 正确打开原端口',page.url(),base+'/');
      if(base===customer)c=page;else o=page;
    }
    const nav=async(hash,selector)=>{await click(o,'nav a[href="#'+hash+'"]');await wait(o,selector);};
    const select=async id=>{
      await o.locator('#identity').selectOption(id);
      await o.waitForFunction(id=>document.querySelector('#identity')?.value===id&&!document.querySelector('main').inert,id);
    };
    const settle=async(orderId,amount,use,twice=false)=>{
      await fill(o,'#amount',amount);await fill(o,'#order',orderId);if(use)await click(o,'[data-act=use]');
      if(twice)await o.locator('#settle').dblclick();else await click(o,'#settle');
      await wait(o,'.statusBox');
    };
    const refund=async id=>{
      await click(o,'[data-act="refund"][data-order="'+id+'"]');await click(o,'[data-act=approve]');
      await wait(o,'.orderRow:has(code:text("'+id+'")) .badge:not(.green)');
    };
    const switchIdentity=async (id,existing)=>{
      if(!await c.locator('#modal').isVisible())await click(c,'[data-act=simulation]');
      await fill(c,'#switchId',id);await click(c,'#switchGuest button');
      if(existing)await waitText(c,'#memberId',id.toUpperCase());
      else await waitText(c,'#dialogError','未找到该顾客');
    };
    await wait(c,'[data-act=join]');await wait(o,'#amount');
    check('顾客视角无全店入口或重置',await c.locator('#identity,#reset,#orderForm,#navigation,.reportHero,[data-act=send]').count(),0);
    check('店主视角无代客入会、建客、订阅或退订',await o.locator('[data-act=guest],[data-act=join],[data-act=subscribe],[data-act=unsubscribe]').count(),0);
    check('店主默认可直接使用收银台',await o.locator('#identity').inputValue(),'M005');
    await metrics(c,'顾客首页');await metrics(o,'店主默认收银页');
    await snapshot(c,'01_顾客一步入会');
    await switchIdentity('Q-MISSING-0204',false);
    check('不存在的虚构编号仍留在原身份，弹窗报告未找到',await text(c,'#memberId'),'G001');
    await switchIdentity('m005',true);await wait(c,'.balance');
    check('可切换既有虚构编号并核对积分',await text(c,'.balance'),'26');
    await switchIdentity('G001',true);await wait(c,'[data-act=join]');
    await select('G001');await wait(o,'.prejoin');
    await click(o,'[data-act=lookup]');await fill(o,'#lookupQuery','小满');
    await click(c,'[data-act=join]');await wait(c,'.balance');
    await wait(o,'[data-act=select][data-id=G001] .badge.green');
    check('入会同步到查找弹窗且查询内容不丢失',await o.locator('#lookupQuery').inputValue(),'小满');
    await fill(o,'#lookupQuery','g001');await click(o,'[data-act=select][data-id=G001]');await wait(o,'#amount');
    let s=await state();
    check('顾客单击入会不附加授权',[!!s.member.joined,s.member.channel,s.coupons[0].state,s.messages.length],[true,'','ready',0]);
    await nav('remind','.channel');await click(o,'[data-act="send"][data-channel="wechat"]');await wait(o,'.jobRow');
    check('未授权拒发',(await state()).messages[0].state,'blocked');
    await nav('cash','#orderForm');
    await fill(o,'#amount','32.80');await fill(o,'#order','TX-5781');await click(o,'[data-act=use]');
    const coupon=(await state()).coupons[0].code;
    const focusNode=await o.locator('#amount').elementHandle();
    await click(c,'[data-act="subscribe"][data-channel="wechat"]');await wait(c,'[data-act=unsubscribe]');
    await waitText(o,'.syncConsent','微信已授权');
    check('对端授权同步后，原输入节点和金额、单号、券号均保留',
      [await focusNode.evaluate(n=>n.isConnected),await o.locator('#amount').inputValue(),await o.locator('#order').inputValue(),await o.locator('#coupon').inputValue()],
      [true,'32.80','TX-5781',coupon]);
    await nav('remind','.channel');
    for(const [op,ch,num] of [['send','sms',2],['send','wechat',3],['queue','wechat',4]]){
      await click(o,'[data-act="'+op+'"][data-channel="'+ch+'"]');await wait(o,'.jobRow:nth-of-type('+(num+1)+')');
    }
    check('只模拟已同意渠道，另一渠道拦截、待发未执行',(await state()).messages.map(j=>j.state),['queued','sent','blocked','blocked']);
    await click(c,'[data-act=unsubscribe]');await wait(c,'.historyLink');await waitText(o,'.jobRow','排队后已退订');
    await c.reload();await wait(c,'.historyLink');
    s=await state();check('退订一次即生效，刷新后仍有效，店主同步拦截',[s.member.channel,...s.messages.map(j=>j.state)],['','blocked','sent','blocked','blocked']);
    await metrics(o,'店主提醒记录');await snapshot(o,'02_授权与退订拦截');
    await nav('cash','#amount');await o.locator('#settle').dblclick();await wait(o,'[data-act=next]');
    await waitText(c,'.balance','27');
    s=await state();check('双击核销仅一笔，顾客端同步券和积分',[s.orders.length,s.orders[0].paid,s.member.points,s.coupons[0].usedBy,await text(c,'.ticketState')],[1,2780,27,'TX-5781','已核销']);
    await click(o,'[data-act=next]');await settle('TX-5782','40.00',true);await wait(o,'.statusBox.warn');
    check('重复券失败提示',(await text(o,'.statusBox.warn')).includes('不能重复使用'),true);
    check('失败后订单不变',(await state()).orders,s.orders);
    await snapshot(o,'04_生日券核销与防重');
    await fill(o,'#coupon','');await settle('TX-5782','16.70',false);await wait(o,'[data-act=next]');
    await waitText(c,'.balance','43');check('顾客端显示第二笔积分',await text(c,'.balance'),'43');
    await refund('TX-5782');await waitText(c,'.balance','27');
    check('顾客端退款后流水可核对',(await state(customer)).ledger.map(l=>[l.prior,l.delta,l.balance]),[[43,-16,27],[27,16,43],[0,27,27]]);
    await snapshot(c,'03_积分流水');
    await nav('report','.gauge');
    await fill(o,'input[name=from]','2024-03-01');await fill(o,'input[name=to]','2024-03-11');
    const dateNode=await o.locator('input[name=from]').elementHandle(),reportNode=await o.locator('.reportHero').elementHandle();
    await click(c,'[data-act=subscribe][data-channel=sms]');await wait(c,'[data-act=unsubscribe]');
    await o.waitForFunction(el=>!el.isConnected,reportNode);
    check('变更刷新不替换时间输入控件，保留未提交日期',
      [await dateNode.evaluate(n=>n.isConnected),await o.locator('input[name=from]').inputValue(),await o.locator('input[name=to]').inputValue()],
      [true,'2024-03-01','2024-03-11']);
    await click(o,'#rangeForm button');await wait(o,'.reportList .empty');
    check('零分母不显示百分比',await text(o,'.metricMain h2'),'暂无有效消费');
    await c.locator('#book').selectOption('own');await wait(c,'[data-act=join]');
    await o.locator('#book').selectOption('own');await o.locator('#reset').waitFor({state:'hidden'});
    await nav('cash','.prejoin');
    await click(c,'[data-act=guest]');
    const alias=shots?'青团团':'麦小喜';
    await fill(c,'#newGuest input',alias);await click(c,'#newGuest button');await waitText(c,'h1',alias);
    const id=await text(c,'#memberId');
    check('创建新身份默认不入会',!!(await state(customer,id,'own')).member.joined,false);
    await click(c,'[data-act=join]');await wait(c,'.balance');
    await click(o,'[data-act=lookup]');await fill(o,'#lookupQuery',alias);
    await wait(o,'[data-act=select][data-id="'+id+'"] .badge.green');
    await click(o,'[data-act=select][data-id="'+id+'"]');await wait(o,'#orderForm');
    await settle('OWN-D','28.99',true);await wait(o,'[data-act=next]');await waitText(c,'.balance','23');
    await o.locator('#book').selectOption('demo');await wait(o,'#reset:not([hidden])');
    await click(o,'#reset');await click(o,'[data-act=approve]');await wait(o,'#amount');
    check('店主重置演示账本后练习账本仍保留积分',(await state(customer,id,'own')).member.points,23);
    await c.locator('#book').selectOption('demo');await wait(c,'[data-act=join]');
    check('同步恢复演示身份',await text(c,'#memberId'),'G001');
    await nav('report','.gauge');check('演示默认近30天',await text(o,'.gauge b'),'40%');
    await nav('cash','#orderForm');await select('M005');
    await settle('TX-7791','37.50',false);await wait(o,'[data-act=next]');
    await nav('report','.gauge');check('单次会员再消费变为5/10',await text(o,'.gauge b'),'50%');
    await nav('cash','[data-act=next]');await click(o,'[data-act=next]');
    await settle('TX-7791','37.50',false);await wait(o,'.statusBox.warn');
    check('重放同一单后统计不变',(await state()).report.rate,50);
    await refund('TX-7791');await nav('report','.gauge');await click(o,'.excluded summary');
    check('全退后复购率与分母还原',[await text(o,'.gauge b'),await o.locator('.reportItem').count(),await o.locator('.excluded .trace').count()],['40%',10,3]);
    await metrics(o,'店主复购看板');await snapshot(o,'05_复购率与明细');
    const downloadPromise=o.waitForEvent('download');await click(o,'[data-act=export]');
    const csv=fs.readFileSync(await (await downloadPromise).path(),'utf8');
    check('导出17笔交易含排除原因',[csv.split('\r\n').length,csv.includes('TX-7791'),csv.includes('已全退')],[18,true,true]);
    if(shots)fs.writeFileSync(path.join(results,'复购核对_实测导出.csv'),csv);
    for(const w of [320,360,390,768,1024,1440]){
      for(const [pg,label] of [[entry,'双端入口'],[c,'顾客卡'],[o,'店主看板']]){
        await pg.setViewportSize({width:w,height:860});await metrics(pg,label+' '+w+'px');
      }
    }
    console.log('Browser internals',record.browserInternal,'Errors',[...new Set(record.errors)]);
    check('无站外请求或脚本异常',record.errors.length,0);
    record.finished=localTime();
    console.log(channel,record.checks.length,'checks passed',record.screenshots.length,'screenshots');
  }catch(e){
    for(const p of [c,o])if(p)console.error((await p.locator('body').innerText()).slice(0,1300));
    throw e;
  }finally{
    await browser.close();await pair.close();
    for(const name of ['demo.sqlite','practice.sqlite']){const f=path.join(dir,name);if(fs.existsSync(f))fs.unlinkSync(f);}
    fs.rmdirSync(dir);
  }
}
(async()=>{
  await run('chrome',1400,940,true);
  await run('msedge',390,844,false);
  trace.finished=localTime();
  fs.writeFileSync(path.join(results,'浏览器实测.json'),JSON.stringify(trace,null,2)+'\n');
})().catch(e=>{console.error(e);process.exitCode=1;});
