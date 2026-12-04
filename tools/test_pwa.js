// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* PWA shell: manifest, app-shell service worker, install prompt and Media Session, in VMs. */
'use strict';
const fs=require('fs'),vm=require('vm'),assert=require('assert'),path=require('path'),{execFileSync}=require('child_process');
const site=p=>path.join('site',p.replace(/^\/echo\//,''));
const png=p=>{const b=fs.readFileSync(p);assert.equal(b.toString('latin1',1,4),'PNG',p);const chunks=[];for(let o=8;o<b.length;){const n=b.readUInt32BE(o),t=b.toString('latin1',o+4,o+8);chunks.push(t);o+=12+n;}return {w:b.readUInt32BE(16),h:b.readUInt32BE(20),chunks};};
const result={};

/* 1. Manifest: valid, scoped to /echo/, generic naming, icons exist with true sizes and no metadata chunks. */
const manifest=JSON.parse(fs.readFileSync('site/app.webmanifest','utf8'));
for(const k of ['id','name','short_name','start_url','scope','display','icons'])assert(manifest[k],k);
assert.equal(manifest.scope,'/echo/');assert(manifest.start_url.startsWith(manifest.scope));assert.equal(manifest.display,'standalone');
const purposes=new Set();
for(const icon of [...manifest.icons,{src:'/echo/icons/apple-touch-icon.png',sizes:'180x180'}]){const {w,h,chunks}=png(site(icon.src));assert.equal(`${w}x${h}`,icon.sizes,icon.src);assert.deepEqual(chunks.filter(c=>!['IHDR','IDAT','IEND','PLTE'].includes(c)),[],icon.src+' carries metadata chunks');if(icon.purpose)purposes.add(icon.purpose);}
assert(purposes.has('any')&&purposes.has('maskable'));assert(manifest.icons.some(i=>i.sizes==='192x192')&&manifest.icons.some(i=>i.sizes==='512x512'));
result.manifest_valid=true;

/* 2. Every generated page links the manifest with credentials (Basic auth) and loads pwa.js. */
const pages=JSON.parse(fs.readFileSync('site/pages.json','utf8')).pages;assert(pages.length>0);
for(const p of pages){const html=fs.readFileSync(path.join('site',p.html),'utf8');assert(html.includes('<link rel="manifest" href="/echo/app.webmanifest" crossorigin="use-credentials">'),p.html);assert(html.includes('<script defer src="/echo/pwa.js"></script>'),p.html);assert(html.includes('<button id="install" type="button" hidden>Install app</button>'),p.html);}
result.pages_link_manifest=pages.length;

/* 3. Service worker in a VM: precaches only shell files, never intercepts audio, catalog or pages. */
assert.doesNotThrow(()=>execFileSync('python3',['tools/pwa.py','--check']),'sw.js VERSION is stale: run python3 tools/pwa.py');
const swSource=fs.readFileSync('site/sw.js','utf8');
const listeners={},stores=new Map(),fetched=[];let network=async url=>({status:200,type:'basic',url,clone(){return {copy:url};}}),claimed=false,skipped=false;
const caches={open:async name=>{if(!stores.has(name))stores.set(name,new Map());const m=stores.get(name);return {addAll:async reqs=>{for(const r of reqs){assert.equal(r.cache,'reload');m.set(r.url,'pre:'+r.url);}},put:async(k,v)=>m.set(k,v)};},keys:async()=>[...stores.keys()],delete:async k=>stores.delete(k),match:async(k,{cacheName})=>stores.get(cacheName)?.get(k)};
const origin='https://music.example.org';
const swContext={URL,Set,Promise,caches,Request:class{constructor(url,o){this.url=url;Object.assign(this,o);}},fetch:async r=>{fetched.push(r.url);return network(r.url);},self:{location:{origin},addEventListener:(k,f)=>listeners[k]=f,skipWaiting:async()=>{skipped=true;},clients:{claim:async()=>{claimed=true;}}}};
vm.createContext(swContext);vm.runInContext(swSource,swContext);
const SHELL=vm.runInContext('SHELL',swContext),CACHE=vm.runInContext('CACHE',swContext);
for(const url of SHELL)assert(fs.existsSync(site(url)),url);
assert(!SHELL.some(u=>/audio\.php|library\.json|manifest\.json|\/media\/|\/artwork\/|\/covers\/|\/og\/|\.html$|\/$/.test(u)),'shell must not hold audio, catalog, pages or artwork');
const wait=[];const ev=extra=>Object.assign({waitUntil:p=>wait.push(p)},extra);
(async()=>{
  stores.set('echo-shell-old',new Map([['x','y']]));stores.set('unrelated',new Map());
  listeners.install(ev());await Promise.all(wait.splice(0));assert(skipped);assert.equal(stores.get(CACHE).size,SHELL.length);
  listeners.activate(ev());await Promise.all(wait.splice(0));assert(claimed);assert(!stores.has('echo-shell-old'));assert(stores.has('unrelated'));
  const respond=async(url,method='GET')=>{let p=null;listeners.fetch(ev({request:{url:origin+url,method},respondWith:x=>{p=x;}}));return p&&await p;};
  for(const url of ['/echo/audio.php?action=issue&album=a&track=t','/echo/audio.php?station=radio&kind=playlist','/echo/library.json','/echo/','/echo/albums/demo-sessions/','/echo/artwork/01.png','/echo/player.js?v=1','/elsewhere/player.js'])assert.equal(await respond(url),null,url+' must not be intercepted');
  let p=null;listeners.fetch(ev({request:{url:'https://cdn.example.net/echo/player.js',method:'GET'},respondWith:x=>{p=x;}}));assert.equal(p,null);
  assert.equal(await respond('/echo/player.js','POST'),null);
  // Online: network-first, refreshes the cache with complete 200s only.
  let r=await respond('/echo/player.js');assert.equal(r.status,200);await Promise.all(wait.splice(0));assert.deepEqual(stores.get(CACHE).get('/echo/player.js'),{copy:origin+'/echo/player.js'});
  network=async url=>({status:401,type:'basic',url,clone(){return {copy:'challenge'};}});r=await respond('/echo/style.css');assert.equal(r.status,401);await Promise.all(wait.splice(0));assert.equal(stores.get(CACHE).get('/echo/style.css'),'pre:/echo/style.css','a 401 must never replace the cached shell');
  // Offline: falls back to the cached shell; unknown entries still fail as a network error.
  network=async()=>{throw TypeError('offline');};r=await respond('/echo/player.js');assert.deepEqual(r,{copy:origin+'/echo/player.js'});
  stores.get(CACHE).delete('/echo/theme.js');await assert.rejects(respond('/echo/theme.js'),TypeError);
  result.service_worker_shell_only=true;

  /* 4. Install prompt: hidden until beforeinstallprompt, one prompt per event, hidden after install. */
  const win={},doc={},button={hidden:true,closest:s=>s==='#install'?button:null};let prompts=0,registered=null,defaulted=false;
  const pwaContext={window:Object.assign(win,{isSecureContext:true,addEventListener:(k,f)=>win['on'+k]=f}),document:Object.assign(doc,{querySelector:s=>s==='#install'?button:null,addEventListener:(k,f)=>doc['on'+k]=f}),navigator:{serviceWorker:{register:async(u,o)=>{registered=[u,o.scope];}}}};
  vm.createContext(pwaContext);vm.runInContext(fs.readFileSync('site/pwa.js','utf8'),pwaContext);
  win.onload();await new Promise(r=>setImmediate(r));assert.deepEqual(registered,['/echo/sw.js','/echo/']);
  await doc.onclick({target:button});assert.equal(prompts,0);
  win.onbeforeinstallprompt({preventDefault(){defaulted=true;},prompt:async()=>{prompts++;}});assert(defaulted);assert.equal(button.hidden,false);
  await doc.onclick({target:button});await doc.onclick({target:button});assert.equal(prompts,1);assert(button.hidden);
  win.onbeforeinstallprompt({preventDefault(){},prompt:async()=>{prompts++;}});win.onappinstalled();assert(button.hidden);await doc.onclick({target:button});assert.equal(prompts,1);
  result.install_prompt=true;

  /* 5. Media Session in the real player VM: stop, seek actions, position state, live drops seeking. */
  const library=JSON.parse(fs.readFileSync('site/library.json'));const els={},handlers={},positions=[];
  class El{constructor(){this.events={};this.paused=true;this.dataset={};this.classList={toggle(){}};this.playbackRate=1;this.currentTime=0;this.duration=NaN;}addEventListener(k,f){(this.events[k]??=[]).push(f);}emit(k){for(const f of this.events[k]||[])f();}setAttribute(k,v){this[k]=v;}getAttribute(k){return this[k];}removeAttribute(k){delete this[k];}play(){this.paused=false;return Promise.resolve();}pause(){this.paused=true;}}
  const mediaSession={setActionHandler:(a,f)=>{handlers[a]=f;},setPositionState:s=>positions.push(s)};
  const ctx={console,URL,URLSearchParams,Date,setTimeout,clearTimeout,CustomEvent:class{constructor(t,o){this.type=t;Object.assign(this,o);}},document:{querySelector:s=>els[s]??=new El(),querySelectorAll:()=>[],addEventListener(){}},window:{addEventListener(){},scrollTo(){},dispatchEvent(){}},navigator:{mediaSession},MediaMetadata:class{constructor(m){Object.assign(this,m);}},location:{origin},sessionStorage:{getItem(){},setItem(){}},Image:class{},fetch:async url=>({ok:true,json:async()=>url==='/echo/library.json'?library:{url:'/echo/audio.php?mock=1',expires:Math.floor(Date.now()/1000)+600,downloadsEnabled:false}})};
  vm.createContext(ctx);vm.runInContext(fs.readFileSync('site/player.js','utf8'),ctx);
  for(const a of ['play','pause','stop','previoustrack','nexttrack','seekto','seekbackward','seekforward'])assert.equal(typeof handlers[a],'function',a);
  const audio=els['#audio'],run=s=>vm.runInContext(s,ctx);await new Promise(r=>setImmediate(r));
  handlers.seekto({seekTime:5});assert.equal(audio.currentTime,0,'no seek before a track is selected');
  run('select(library.albums[0],0,true)');await new Promise(r=>setImmediate(r));audio.duration=30;audio.currentTime=4;audio.emit('loadedmetadata');
  assert.deepEqual({...positions.at(-1)},{duration:30,playbackRate:1,position:4});
  handlers.seekforward({});assert.equal(audio.currentTime,14);handlers.seekbackward({seekOffset:20});assert.equal(audio.currentTime,0);
  handlers.seekto({seekTime:99});assert.equal(audio.currentTime,30);assert.equal(positions.at(-1).position,30);
  let fast=null;audio.fastSeek=t=>{fast=t;};handlers.seekto({seekTime:12,fastSeek:true});assert.equal(fast,12);delete audio.fastSeek;
  audio.playbackRate=0;audio.currentTime=8;audio.emit('ratechange');assert.equal(positions.at(-1).playbackRate,1,'playbackRate 0 is invalid for setPositionState');audio.playbackRate=1;
  audio.paused=false;handlers.stop();assert(audio.paused);assert.equal(audio.currentTime,0);
  audio.duration=Infinity;audio.emit('durationchange');assert.equal(positions.at(-1),undefined,'unbounded duration clears position state');
  // Live: live.js disables the seek actions and stop disconnects.
  audio.textTracks=Object.assign([],{addEventListener(){}});audio.load=()=>{};ctx.Hls=undefined;
  vm.runInContext(fs.readFileSync('site/live.js','utf8'),ctx);run('liveControls(true);liveMode=true');
  for(const a of ['seekto','seekbackward','seekforward'])assert.equal(handlers[a],null,a+' must be off in live mode');
  audio.duration=30;audio.emit('seeked');assert.equal(positions.at(-1),undefined);
  handlers.stop();assert.match(els['#status'].textContent,/Live stopped/);
  run('liveStop(true)');assert.equal(typeof handlers.seekto,'function','seek returns after live ends');
  result.media_session=true;
  fs.mkdirSync('evidence',{recursive:true});fs.writeFileSync('evidence/pwa-tests.json',JSON.stringify(result,null,2));console.log(result);
})().catch(e=>{console.error(e);process.exitCode=1;});
