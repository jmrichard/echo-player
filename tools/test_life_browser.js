// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Actual Chromium canvas, accessibility/motion/visibility, popup and album regression. */
'use strict';
const fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process'),assert=require('assert');
const P=path.resolve(__dirname,'..'),profile=fs.mkdtempSync(path.join(process.env.TMPDIR,'echo-life-'));
const chrome=cp.spawn(process.env.CHROME_BIN||path.join(os.homedir(),'.hermes/tools/chromium-1208/chrome-linux64/chrome'),['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--disable-background-networking','--mute-audio','about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));let ws,seq=0;const pending=new Map(),errors=[],results=[];
async function send(method,params={}){return new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});}
async function js(expression,userGesture=false){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,userGesture});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value;}
async function until(e){for(let i=0;i<150;i++){if(await js(e))return;await sleep(20);}throw Error('Timeout '+e);}
async function nav(url='/echo/live/radio/'){await send('Page.navigate',{url:'http://127.0.0.1:8769'+url});await until('document.readyState==="complete"&&!!window.EchoLife&&!!document.querySelector("#popout")');}
async function shot(name){const r=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(P,'evidence',name),Buffer.from(r.data,'base64'));}
const mock=`window.originalAudio=audio;window.plays=0;audio.play=()=>{plays++;return Promise.resolve()};audio.pause=()=>{};audio.load=()=>{};window.Hls=class {static isSupported(){return true};static Events={ERROR:'error',MANIFEST_PARSED:'parsed'};on(){}loadSource(){}attachMedia(){}destroy(){}};`;
(async()=>{try{
 let port;for(let i=0;i<200;i++){try{port=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0];break;}catch{}await sleep(30);}
 const pages=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();ws=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails);if(m.id){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result);}};
 await send('Page.enable');await send('Runtime.enable');
 for(const width of [360,390,1280,1440])for(const [choice,system]of [['light','light'],['dark','dark'],['system','light'],['system','dark']]){
  await send('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:false});
  await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:system}]});await nav();await js(`document.querySelector('#theme').value=${JSON.stringify(choice)};document.querySelector('#theme').dispatchEvent(new Event('change'))`);
  await until('EchoLife.stats().timer');const a=await js('EchoLife.stats()');await sleep(850);const b=await js('EchoLife.stats()');assert(b.ticks>a.ticks);assert.notEqual(b.hash,a.hash);
  assert(await js('audio.getAttribute("src")===null&&document.querySelectorAll("audio").length===1&&document.documentElement.scrollWidth<=innerWidth'),JSON.stringify(await js('({width:innerWidth,scroll:document.documentElement.scrollWidth,source:audio.getAttribute("src"),wide:Array.from(document.querySelectorAll("body *")).filter(e=>e.getBoundingClientRect().right>innerWidth).map(e=>[e.tagName,e.className,e.getBoundingClientRect().width]).slice(0,20)})')));
  await js(mock+'liveStart()');await until('document.querySelector("#title").textContent==="Fixture live title"');assert(await js('!document.querySelector("#player-life").hidden&&document.querySelector("#artwork").hidden&&audio===originalAudio&&plays===0'));
  await js('document.querySelector("#player-life").scrollIntoView()');await sleep(100);assert(await js('document.querySelector("#player-life canvas").getBoundingClientRect().width>50&&getComputedStyle(document.querySelector(".tv-card")).display!=="none"'));
  if([360,1280].includes(width)&&choice!=='system')await shot(`life-player-${width}-${choice}.png`);
  results.push({width,choice,system,canvasChanges:true,noOverflow:true,oneAudio:true,meanBoardWorkMs:b.workMs/b.ticks});
 }
 // Exercise the real controller's 75-tick stability/reseed path with frozen and period-two step doubles.
 // Core evolution itself is tested separately. Only this isolated test accelerates 400ms timers.
 const stability=[];
 for(const oscillate of [false,true]){
  await nav();await js(`window.originalStep=EchoLifeCore.step;window.originalTimeout=window.setTimeout;window.originalRandom=crypto.getRandomValues.bind(crypto);window.seedCalls=0;crypto.getRandomValues=a=>{seedCalls++;return originalRandom(a)};window.setTimeout=(f,ms,...args)=>originalTimeout(f,ms===400?1:ms,...args);window.phase=0;window.fixedA=null;window.fixedB=null;EchoLifeCore.step=(g)=>{if(!fixedA){fixedA=Uint8Array.from(g);fixedB=Uint8Array.from(g);fixedB[0]^=1;}return ${oscillate?'(++phase%2)?fixedA:fixedB':'fixedA'};};EchoLife.sync();`);
  await until('window.seedCalls>0');const r=await js('({ticks:EchoLife.stats().ticks,generation:EchoLife.stats().generation,reseeds:seedCalls})');assert(r.ticks>=75&&r.reseeds>0);stability.push({period:oscillate?2:1,...r});
  await js('window.setTimeout=originalTimeout;EchoLifeCore.step=originalStep;crypto.getRandomValues=originalRandom;EchoLife.sync()');
 }
 await nav();await js(mock);await js('document.querySelector(".life-controls button").click()');const stopped=await js('EchoLife.stats()');await sleep(900);assert.equal((await js('EchoLife.stats()')).ticks,stopped.ticks);assert(await js('plays===0'));
 await js('document.querySelector(".life-controls button:nth-child(2)").click()');assert.notEqual((await js('EchoLife.stats()')).hash,stopped.hash);
 await js('document.querySelector(".life-controls button").click()');await until('EchoLife.stats().timer');
 await js('liveStart()');await until('document.querySelector("#title").textContent==="Fixture live title"');
 await js('document.querySelector("#player-life").scrollIntoView()');await sleep(100);
 const native=await js('!!window.documentPictureInPicture?.requestWindow');
 if(native){await js('document.querySelector("#popout").click()',true);await until('!!documentPictureInPicture.window?.document.querySelector("canvas")');assert(await js('documentPictureInPicture.window.document.querySelectorAll("audio,video").length===0&&plays===0'));await js('documentPictureInPicture.window.close()');await sleep(100);}
 await js(`Object.defineProperty(window,'documentPictureInPicture',{value:undefined,configurable:true});window.realOpen=window.open.bind(window);window.open=(...a)=>(window.aux=realOpen(...a));document.querySelector('#popout').click()`,true);await until('!!window.aux&&!!aux.document.querySelector("canvas")');await sleep(150);
 assert(await js('aux.document.querySelectorAll("audio,video").length===0&&audio===originalAudio&&plays===0&&aux.document.querySelector("h1").textContent==="Fixture live title"'));
 await js('aux.document.querySelector(".life-controls button").click()');assert(await js('EchoLife.stats().paused'));const mirror=await js(`(()=>{const a=document.querySelector('#player-life canvas'),b=aux.document.querySelector('canvas');return {main:a.toDataURL().length,aux:b.toDataURL().length,views:EchoLife.stats().views,sameCells:(()=>{function cells(c){const ctx=c.getContext('2d'),bg=ctx.getImageData(0,0,1,1).data,out=[];for(let y=0;y<40;y++)for(let x=0;x<64;x++){const p=ctx.getImageData(Math.floor(x*c.width/64),Math.floor(y*c.height/40),1,1).data;out.push(p[0]!==bg[0]||p[1]!==bg[1]||p[2]!==bg[2]);}return JSON.stringify(out);}return cells(a)===cells(b)})()}})()`);assert(mirror.main>100&&mirror.aux>100&&mirror.sameCells,JSON.stringify(mirror));
 const targets=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json(),target=targets.find(p=>p.type==='page'&&p.id!==pages.find(q=>q.type==='page').id);
 assert(target);const popupSocket=new WebSocket(target.webSocketDebuggerUrl);await new Promise(r=>popupSocket.onopen=r);const image=await new Promise(r=>{popupSocket.onmessage=e=>{const m=JSON.parse(e.data);if(m.id===1)r(m.result)};popupSocket.send(JSON.stringify({id:1,method:'Page.captureScreenshot',params:{format:'png'}}));});fs.writeFileSync(path.join(P,'evidence/life-miniwindow.png'),Buffer.from(image.data,'base64'));popupSocket.close();await js('aux.close()');await until('EchoLife.stats().views===2');
 // Offscreen and background suspension are independent of audio transport.
 await js('liveStop();navigate("/echo/docs/",true)');await until('location.pathname==="/echo/docs/"&&EchoLife.stats().views===0');assert(await js('!EchoLife.stats().timer'));const inactive=await js('EchoLife.stats().ticks');await sleep(900);assert.equal(await js('EchoLife.stats().ticks'),inactive);
 await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});await nav();assert(await js('EchoLife.stats().paused&&!EchoLife.stats().timer'));await js('document.querySelector(".life-controls button").click()');await until('EchoLife.stats().timer');
 // Browser-hidden document stops a real timer, not merely a draw.
 await js(`Object.defineProperty(document,'hidden',{value:true,configurable:true});document.dispatchEvent(new Event('visibilitychange'))`);assert(await js('!EchoLife.stats().timer'));await js(`delete document.hidden;document.dispatchEvent(new Event('visibilitychange'))`);await until('EchoLife.stats().timer');
 await nav('/echo/albums/demo-sessions/');await until('!!library');await js(mock+'select(library.albums[0],0,false)');await until('!document.querySelector("#artwork").hidden');assert(await js('document.querySelector("#player-life").hidden&&EchoLife.stats().views===0&&!EchoLife.stats().timer&&document.querySelectorAll(".tracks li").length===21'));
 await nav();await js(`document.querySelector('#theme').value='light';document.querySelector('#theme').dispatchEvent(new Event('change'))`);await send('Emulation.setDeviceMetricsOverride',{width:1280,height:1000,deviceScaleFactor:1,mobile:false});await shot('life-radio-1280-light.png');
 await js('window.dispatchEvent(new PageTransitionEvent("pagehide"))');assert(await js('EchoLife.stats().views===0&&!EchoLife.stats().timer'));await js('window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true}))');await until('EchoLife.stats().views===1');
 assert.deepEqual(errors,[]);const summary={stability,renders:results,checks:results.length,pausedReseed:true,reducedMotionOptIn:true,hiddenSuspension:true,navigationCleanup:true,albumCardsUnchanged:true,popupMirror:mirror,playCalls:0,nativeDocumentPiPLife:native,meanBoardWorkMs:results.reduce((sum,r)=>sum+r.meanBoardWorkMs,0)/results.length,errors};fs.writeFileSync(path.join(P,'evidence/life-browser.json'),JSON.stringify(summary,null,2));console.log(JSON.stringify(summary,null,2));
 }finally{if(ws)ws.close();chrome.kill('SIGTERM');await sleep(500);if(chrome.exitCode===null)chrome.kill('SIGKILL');fs.rmSync(profile,{recursive:true,force:true,maxRetries:10,retryDelay:100});}})().catch(e=>{console.error(e);process.exitCode=1});
