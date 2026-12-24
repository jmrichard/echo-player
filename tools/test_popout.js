// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Real Chromium API/popup + mocked media, never speakers. Node builtin CDP. */
'use strict';
const fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process'),assert=require('assert');
const P=path.resolve(__dirname,'..'),scratch=process.env.TMPDIR||path.join(os.homedir(),'.hermes/cache/scratch');
const profile=fs.mkdtempSync(path.join(scratch,'echo-popout-'));
const chrome=cp.spawn(process.env.CHROME_BIN||path.join(os.homedir(),'.hermes/tools/chromium-1208/chrome-linux64/chrome'),['--headless=new','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-dev-shm-usage','--mute-audio','about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));let ws;const pending=new Map();let seq=0;const errors=[],results=[];
async function send(method,params={}){const id=++seq;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method))},20000);pending.set(id,{resolve:r=>{clearTimeout(timer);resolve(r)},reject});ws.send(JSON.stringify({id,method,params}))})}
async function js(expression,gesture=false){let r;try{r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:gesture});}catch(e){throw Error(e.message+' IN '+expression.slice(0,160))}if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails)+' IN '+expression.slice(0,160));return r.result.value}
async function until(expr){for(let i=0;i<150;i++){if(await js(expr))return;await sleep(20)}throw Error('Timeout '+expr)}
async function nav(){await send('Page.navigate',{url:'http://127.0.0.1:8769/echo/albums/demo-sessions/'});await until('!!document.querySelector("#popout")&&!!library');}
async function open(){await js('document.querySelector("#popout").click()',true);await sleep(120);}
async function shot(name){const r=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(P,'evidence',name),Buffer.from(r.data,'base64'))}
const mock=`window.originalAudio=audio;window.fakeTime=37;window.fakePaused=true;window.playCalls=0;audio.preload='none';Object.defineProperty(audio,'currentTime',{get:()=>fakeTime,set:v=>fakeTime=v});Object.defineProperty(audio,'duration',{get:()=>180});Object.defineProperty(audio,'buffered',{get:()=>({length:1,end:()=>60})});Object.defineProperty(audio,'paused',{get:()=>fakePaused});audio.play=()=>{playCalls++;fakePaused=false;audio.dispatchEvent(new Event('play'));return Promise.resolve()};audio.pause=()=>{fakePaused=true;audio.dispatchEvent(new Event('pause'))};window.realOpen=window.open.bind(window);window.open=(...args)=>(window.aux=realOpen(...args));audio.volume=.37;`;
async function unchanged(){assert(await js('audio===originalAudio&&audio.currentTime===37&&document.querySelectorAll("audio").length===1&&aux.document.querySelectorAll("audio,video").length===0&&audio.src===savedSource&&document.querySelector("#artwork").src===savedArt'));}
(async()=>{try{
 let port;for(let n=0;n<200;n++){try{port=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0];break}catch{}await sleep(30)}assert(port,'Chromium started');
 const pages=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();ws=new WebSocket(pages.find(p=>p.type==='page').webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.method==='Runtime.exceptionThrown')errors.push(m.params.exceptionDetails.text);if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result)}};
 await send('Page.enable');await send('Runtime.enable');
 await nav();await js(mock);
 const native=await js(`(async()=>{const available=!!window.documentPictureInPicture?.requestWindow;if(!available)return {available:false};try{window.aux=await documentPictureInPicture.requestWindow({width:360,height:480});aux.close();return {available:true,requestSucceeded:true}}catch(e){return {available:true,requestSucceeded:false,error:e.name+': '+e.message}}})()`,true);
 // Drive actual UI through native API if this headless browser permits it.
 if(native.requestSucceeded){await open();await js('window.aux=documentPictureInPicture.window;void 0');assert(await js('aux.document.body.classList.contains("echo-mini")&&aux.document.querySelectorAll("audio").length===0'));await js('aux.close()');await sleep(100);}
 for(const mode of (native.requestSucceeded?['native-document-pip','fallback','mock-document-pip']:['fallback','mock-document-pip'])){
  await nav();await js(mock);
  if(mode==='native-document-pip')await js(`window.nativeRequest=documentPictureInPicture.requestWindow.bind(documentPictureInPicture);Object.defineProperty(window,'documentPictureInPicture',{value:{requestWindow:async options=>{window.aux=await nativeRequest(options);return window.aux}},configurable:true});void 0`);
  else await js(mode==='fallback'?`Object.defineProperty(window,'documentPictureInPicture',{value:undefined,configurable:true});void 0`:`Object.defineProperty(window,'documentPictureInPicture',{value:{requestWindow:async options=>{window.requestOptions=options;return window.open('about:blank','echo-test-pip','popup,width=360,height=480')}},configurable:true});void 0`);
  await js('select(library.albums[0],0,false)');await until('!!audio.getAttribute("src")&&!document.querySelector("#artwork").hidden');await js('window.savedSource=audio.src;window.savedArt=document.querySelector("#artwork").src');
  await open();await until('!!window.aux&&aux.document.querySelector(".mini-transport")');await unchanged();assert(await js('fakePaused&&playCalls===0&&aux.document.querySelector("input[aria-label=Volume]").value==="0.37"'));
  await open();assert(await js('document.querySelector("#popout").getAttribute("aria-expanded")==="true"'));await unchanged();
  await js('aux.document.querySelector("[aria-label=Play]").click()');assert(await js('!fakePaused&&playCalls===1'));await js('aux.document.querySelector("[aria-label=Pause]").click()');assert(await js('fakePaused'));
  await js(`let v=aux.document.querySelector('[aria-label=Volume]');v.value='.63';v.dispatchEvent(new Event('input'));`);assert(await js('audio.volume===.63'));await js('audio.volume=.37;audio.dispatchEvent(new Event("volumechange"))');assert(await js('aux.document.querySelector("[aria-label=Volume]").value==="0.37"'));
  await js('aux.document.querySelector(".mini-volume button").click()');assert(await js('audio.muted'));await js('audio.muted=false');
  await js('fakePaused=false;audio.dispatchEvent(new Event("play"));aux.close()');await open();await unchanged();assert(await js('!fakePaused&&playCalls===1'));
  await js('aux.document.querySelector("[aria-label=Next]").click()');await until('current===1&&!deliveryBusy');assert(await js('audio===originalAudio&&aux.document.querySelector("h1").textContent===document.querySelector("#title").textContent'));
  // The fake clock says 37 s, so Previous first restarts the song; near the start it goes back one.
  await js('aux.document.querySelector("[aria-label=Previous]").click()');assert(await js('current===1&&fakeTime===0'));
  await js('aux.document.querySelector("[aria-label=Previous]").click()');await until('current===0&&!deliveryBusy');await sleep(80);await js('fakeTime=37;window.savedSource=audio.src;window.savedArt=document.querySelector("#artwork").src');
  await js(`var s=aux.document.querySelector('[aria-label="Playback position"]');s.value='58';s.dispatchEvent(new Event('input'));`);assert(await js('audio.currentTime===58'));await js('fakeTime=37');
  for(const route of ['/echo/docs/','/echo/style/','/echo/albums/demo-sessions/tracks/01-opening-tone/','/echo/']){await js(`navigate(${JSON.stringify(route)},true)`);await unchanged();}
  await js('history.back()');await sleep(150);await unchanged();await js('history.forward()');await sleep(150);await unchanged();
  for(const width of [360,1280]){await send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false});for(const [choice,system] of [['light','light'],['dark','dark'],['system','light'],['system','dark']]){
   await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:system}]});await js(`var t=document.querySelector('#theme');t.value=${JSON.stringify(choice)};t.dispatchEvent(new Event('change'));`);await sleep(40);
   const r=await js(`({mainOverflow:document.documentElement.scrollWidth>innerWidth,popupOverflow:aux.document.documentElement.scrollWidth>aux.innerWidth,main:getComputedStyle(document.body).backgroundColor,popup:aux.getComputedStyle(aux.document.body).backgroundColor,focus:aux.document.activeElement.getAttribute('aria-label'),buttons:[...aux.document.querySelectorAll('button')].map(b=>b.getAttribute('aria-label')||b.textContent),width:aux.innerWidth})`);assert(!r.mainOverflow&&!r.popupOverflow,JSON.stringify(r));assert.equal(r.main,r.popup);results.push({mode,width,choice,system,...r});
   if(width===360&&choice==='light')await shot('popout-main-'+mode+'.png');
  }}
  if(mode==='fallback'){
   // Screenshot the actual popup target through its own CDP connection.
   const targets=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();const target=targets.find(p=>p.type==='page'&&p.id!==pages.find(q=>q.type==='page').id);assert(target,'Auxiliary target exists');if(target){const c=new WebSocket(target.webSocketDebuggerUrl);await new Promise(r=>c.onopen=r);const image=await new Promise(r=>{c.onmessage=e=>{let m=JSON.parse(e.data);if(m.id===1)r(m.result)};c.send(JSON.stringify({id:1,method:'Page.captureScreenshot',params:{format:'png'}}))});fs.writeFileSync(path.join(P,'evidence/popout-miniwindow.png'),Buffer.from(image.data,'base64'));c.close();}
  }
  // Live projection uses existing transport; no additional HLS instance/request.
  await js(`liveMode=true;album=null;document.querySelector('#position').textContent='LIVE';document.querySelector('#title').textContent='<img src=x onerror=alert(1)> Live';audio.dispatchEvent(new Event('timeupdate'));`);await sleep(30);assert(await js(`aux.document.querySelector('.mini-progress').hidden&&[...aux.document.querySelectorAll('.mini-transport button')].filter(b=>b.disabled).length===2&&!aux.document.querySelector('h1 img')&&aux.document.querySelector('h1').textContent.startsWith('<img')`));
  await js('liveMode=false;album=library.albums[0]');
  // Native close + repeated reopening should release every owned listener/timer.
  for(let i=0;i<4;i++){await js('aux.close()');await sleep(60);assert(await js('document.querySelector("#popout").getAttribute("aria-expanded")==="false"'));await open();await unchanged();}
  await js('aux.document.querySelector(".mini-heading button").click()');assert(await js('aux.closed&&document.querySelector("#popout").getAttribute("aria-expanded")==="false"'));
  if(mode==='native-document-pip')continue;
  // Unavailable D-PiP asks for a fresh gesture; blocked fallback is visible.
  if(mode==='mock-document-pip')await js(`Object.defineProperty(window,'documentPictureInPicture',{value:{requestWindow:async()=>{throw new Error('Unavailable')}},configurable:true});void 0`);
  await js('window.open=()=>null');await open();if(mode==='mock-document-pip'){assert(await js('document.querySelector("#popout-help").textContent.includes("again")'));await open();}
  assert(await js('document.querySelector("#popout-help").textContent.includes("blocked")'));
 }
 // Separate lifecycle proof: owner pagehide closes a real fallback popup.
 await nav();await js(mock);await js(`Object.defineProperty(window,'documentPictureInPicture',{value:undefined,configurable:true});void 0`);await open();await js('window.dispatchEvent(new PageTransitionEvent("pagehide"))');assert(await js('aux.closed'));
 assert.deepEqual(errors,[]);const result={nativeDocumentPiP:native,renders:results.length,results,actualFallbackPopup:true,mockDocumentPiP:true,oneAudioIdentity37sSourceAndArt:true,pausedOpeningNoPlay:true,playPauseVolumeMuteSeek:true,liveNoSeekOrSkip:true,metadataTextOnly:true,historyNavigation:true,reopenCloseFocusAndBlocked:true,ownerPagehideClosesPopup:true,speakerPlayback:false,uncaughtErrors:errors};fs.writeFileSync(path.join(P,'evidence/popout-browser.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({...result,results:undefined},null,2));
 }finally{if(ws)ws.close();chrome.kill('SIGTERM');await sleep(500);if(chrome.exitCode===null)chrome.kill('SIGKILL');fs.rmSync(profile,{recursive:true,force:true,maxRetries:10,retryDelay:100})}})().catch(e=>{console.error(e);process.exitCode=1});
