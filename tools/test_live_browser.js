// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Real isolated Chromium rendering; builtin Node CDP, no packages or speakers. */
'use strict';
const fs=require('fs'),os=require('os'),path=require('path'),cp=require('child_process'),assert=require('assert');
const P=path.resolve(__dirname,'..'),scratch=process.env.TMPDIR||path.join(os.homedir(),'.hermes/cache/scratch');
const profile=fs.mkdtempSync(path.join(scratch,'echo-retro-browser-'));
const chrome=cp.spawn(process.env.CHROME_BIN||path.join(os.homedir(),'.hermes/tools/chromium-1208/chrome-linux64/chrome'),['--headless=new','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-dev-shm-usage','--mute-audio','about:blank'],{stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));let ws;const pending=new Map();let seq=0;const results=[];
async function send(method,params={}){const id=++seq;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method))},15000);pending.set(id,{resolve:r=>{clearTimeout(timer);resolve(r)},reject});ws.send(JSON.stringify({id,method,params}))})}
async function js(expression){const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value}
async function nav(route){await send('Page.navigate',{url:'http://127.0.0.1:8769'+route});for(let n=0;n<200;n++){await sleep(20);if(await js('document.readyState==="complete"&&!!document.querySelector("#theme")&&location.pathname==='+JSON.stringify(route)))return;}throw Error('Navigation timeout '+route)}
async function shot(name){const r=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(P,'evidence',name),Buffer.from(r.data,'base64'))}
async function internal(route){await js(`(()=>{const a=document.createElement('a');a.href=${JSON.stringify(route)};document.body.append(a);a.click();a.remove()})()`);for(let n=0;n<200;n++){await sleep(10);if(await js('location.pathname==='+JSON.stringify(route)))return;}throw Error('Internal navigation timeout')}
(async()=>{try{
 let port;for(let n=0;n<200;n++){try{port=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0];break}catch{}await sleep(30)}assert(port,'Chromium started');
 const pages=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();const page=pages.find(p=>p.type==='page');ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j});ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result)}};
 await send('Page.enable');await send('Runtime.enable');

 await nav('/echo/live/radio/');assert(await js('!audio.getAttribute("src")&&!liveMode'));
 await js(`window.originalAudio=audio;window.fakePaused=true;Object.defineProperty(audio,'paused',{get:()=>fakePaused});audio.play=()=>{fakePaused=false;audio.dispatchEvent(new Event('play'));return Promise.resolve()};audio.pause=()=>{fakePaused=true;audio.dispatchEvent(new Event('pause'))};document.querySelector('[data-live-play]').click()`);
 for(let n=0;n<150;n++){if(await js('liveHls&&document.querySelector("#title").textContent==="Fixture live title"'))break;await sleep(30)}
 console.log(await js('({liveMode,hls:!!liveHls,title:document.querySelector("#title").textContent,status:document.querySelector("#status").textContent,native:audio.canPlayType("application/vnd.apple.mpegurl"),supported:Hls.isSupported(),controls:audio.controls})'));assert(await js('liveMode&&liveHls instanceof Hls&&!audio.controls&&document.querySelector("#shuffle").disabled&&document.querySelector("#download").hidden'));
 await sleep(1200);assert(await js('liveHls.levels.length===1'));const live=await js('({levels:liveHls.levels.length,src:audio.src,metadata:document.querySelector("#title").textContent})');assert(live.src.startsWith('blob:'));
 await internal('/echo/docs/');assert(await js('audio===originalAudio&&liveMode&&!!liveHls'));
 await internal('/echo/');await js('history.back()');await sleep(180);assert(await js('audio===originalAudio&&liveMode&&!!liveHls'));await js('history.forward()');await sleep(180);assert(await js('audio===originalAudio&&liveMode&&!!liveHls'));await js('document.querySelector("[data-play]").click()');await sleep(250);assert(await js('!liveMode&&!liveHls&&audio===originalAudio&&audio.controls&&!document.querySelector("#shuffle").disabled'));
 await js('document.querySelector("[data-live-play]").click()');await sleep(350);assert(await js('liveMode&&!!liveHls&&audio===originalAudio'));await js('document.querySelector("#play").click()');assert(await js('!liveHls&&liveMode&&!audio.getAttribute("src")'));
 const summary={realChromium:true,realVendoredHls:true,blobMediaSource:true,liveMetadata:true,singleAudioAcrossHistory:true,albumSwitchDestroysHls:true,livePauseDisconnects:true,noAutoplay:true,speakerPlayback:false,fixtureMedia:true};fs.writeFileSync(path.join(P,'evidence/live-browser.json'),JSON.stringify(summary,null,2));console.log(JSON.stringify(summary));
 }finally{if(ws)ws.close();chrome.kill('SIGTERM');await sleep(300);fs.rmSync(profile,{recursive:true,force:true})}})().catch(e=>{console.error(e);process.exitCode=1});
