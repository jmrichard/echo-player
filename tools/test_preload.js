// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Roadmap P1.4: next-song grant prefetch and hidden preload, run in the real player.js in a VM.
   Covers flag off (no behavior change), meta and localStorage switches, handoff without a grant
   round trip, expiry fallback, shuffle and repeat planning, live mode and quiet 401s. */
'use strict';
const fs=require('fs'),vm=require('vm'),assert=require('assert');
const library=JSON.parse(fs.readFileSync('site/library.json'));
function harness({meta,stored}={}){
  const els={},issued=[],created=[];let plays=0,clock=Date.now(),status401=false,assigned=null;
  class El{constructor(tag){this.tag=tag;this.events={};this.paused=true;this.dataset={};this.classList={toggle(){}};}
    addEventListener(k,f,o){(this.events[k]??=[]).push({f,once:o?.once});}
    emit(k){const list=this.events[k]||[];this.events[k]=list.filter(x=>!x.once);for(const x of list)x.f();}
    setAttribute(k,v){this[k]=v;}getAttribute(k){return this[k];}removeAttribute(k){delete this[k];}
    play(){plays++;this.paused=false;return Promise.resolve();}pause(){this.paused=true;}load(){this.loads=(this.loads||0)+1;}after(n){this.sibling=n;}}
  if(meta!==undefined)els['meta[name="echo-preload-next"]']=Object.assign(new El('meta'),{content:meta});
  const context={console,URLSearchParams,Date:class extends Date{static now(){return clock}},
    location:{pathname:'/echo/',assign(u){assigned=u;}},
    document:{querySelector:s=>s.startsWith('meta[')?els[s]??null:els[s]??=new El(),querySelectorAll:()=>[],addEventListener(){},createElement:t=>{const n=new El(t);created.push(n);return n;}},
    window:{addEventListener(){},scrollTo(){}},navigator:{},sessionStorage:{getItem(){},setItem(){}},
    localStorage:{getItem:k=>k==='echo-preload-next'?stored??null:null,setItem(){}},
    Image:class{set src(x){this.path=x}get src(){return this.path}},
    fetch:async url=>{if(url==='/echo/library.json')return {ok:true,status:200,json:async()=>library};
      const q=new URLSearchParams(url.split('?')[1]);if(status401)return {ok:false,status:401,json:async()=>({})};
      issued.push(q.get('track'));return {ok:true,status:200,json:async()=>({url:`/echo/audio.php?track=${q.get('track')}&n=${issued.length}`,expires:Math.floor(clock/1000)+600,downloadsEnabled:false})};},
    Math:Object.assign(Object.create(Math),{random:()=>context.random}),random:0};
  vm.createContext(context);vm.runInContext(fs.readFileSync('site/player.js','utf8'),context);
  const run=s=>vm.runInContext(s,context),audio=els['#audio'];
  const flush=()=>new Promise(r=>setImmediate(r));
  const near=async(left=25)=>{audio.duration=100;audio.currentTime=100-left;audio.emit('timeupdate');await flush();};
  return {els,audio,run,flush,near,issued,created,get plays(){return plays},set random(v){context.random=v},
    tick(s){clock+=s*1000},set unauthorized(v){status401=v},get assigned(){return assigned}};
}
const T=library.albums[0].tracks.map(t=>t.id),result={};
(async()=>{
  // Flag off: no prefetch, no element, ended issues a grant as before.
  {const h=harness();await h.flush();h.run('select(library.albums[0],0,true)');await h.flush();assert.deepEqual(h.issued,[T[0]]);
   await h.near(5);assert.deepEqual(h.issued,[T[0]]);assert.equal(h.created.length,0);
   h.audio.emit('ended');await h.flush();assert.deepEqual(h.issued,[T[0],T[1]]);result.flag_off_unchanged=true;}
  // Meta on: one prefetch at T-30 s, hidden muted preloader, handoff with no new grant.
  {const h=harness({meta:'on'});await h.flush();h.run('select(library.albums[0],0,true)');await h.flush();
   await h.near(31);assert.equal(h.issued.length,1,'not before T-30 s');
   await h.near(30);await h.near(20);assert.deepEqual(h.issued,[T[0],T[1]],'exactly one prefetch');
   const pre=h.created[0];assert.equal(pre.tag,'audio');assert(pre.muted&&pre.hidden&&pre.preload==='auto');assert.equal(pre.id,'audio-next');
   assert.equal(h.audio.sibling,pre);assert(pre.src.includes('track='+T[1]));assert.equal(pre.loads,1);
   const url=pre.src,plays=h.plays;h.audio.emit('ended');await h.flush();
   assert.equal(h.run('current'),1);assert.equal(h.issued.length,2,'no grant round trip on handoff');assert.equal(h.audio.src,url);assert.equal(h.plays,plays+1);
   assert.equal(pre.getAttribute('src'),url,'buffer kept until the shell element can play');
   h.audio.emit('canplay');assert.equal(pre.getAttribute('src'),undefined);result.handoff_without_grant_round_trip=true;
   // Next song prefetches again.
   await h.near(10);assert.deepEqual(h.issued.slice(-1),[T[2]]);result.chained=true;
   // Expired prefetched grant falls back to a fresh grant.
   h.tick(600);h.audio.emit('ended');await h.flush();assert.equal(h.run('current'),2);assert.deepEqual(h.issued.slice(-1),[T[2]]);assert.equal(h.issued.length,4);result.expired_grant_falls_back=true;
   // A different manual pick drops the preload and issues normally.
   await h.near(10);assert.deepEqual(h.issued.slice(-1),[T[3]]);h.run('select(album,6,true)');await h.flush();
   assert.equal(pre.getAttribute('src'),undefined);assert.deepEqual(h.issued.slice(-1),[T[6]]);result.manual_pick_drops_preload=true;
   // Last song: nothing without Repeat, first song with Repeat.
   h.run('select(album,album.tracks.length-1,true)');await h.flush();const n=h.issued.length;await h.near(10);assert.equal(h.issued.length,n);
   h.els['#repeat'].checked=true;h.els['#repeat'].emit('change');await h.near(9);assert.deepEqual(h.issued.slice(-1),[T[0]]);
   h.audio.emit('ended');await h.flush();assert.equal(h.run('current'),0);assert.equal(h.issued.length,n+1);result.repeat_wraps_without_round_trip=true;
   // Shuffle: the planned pick is both prefetched and played.
   h.els['#shuffle'].checked=true;h.els['#shuffle'].emit('change');h.random=0.5;await h.near(10);const planned=h.issued.at(-1),count=h.issued.length;assert.notEqual(planned,T[1],'random 0.5 plans a non-adjacent song');
   h.random=0;h.audio.emit('ended');await h.flush();assert.equal(h.run('album.tracks[current].id'),planned);assert.equal(h.issued.length,count,'no grant round trip');
   assert(h.audio.src.includes('track='+planned));result.shuffle_plan_matches_skip=true;
   // Toggling Shuffle drops a pending preload.
   await h.near(10);assert(h.created[0].getAttribute('src'));h.els['#shuffle'].checked=false;h.els['#shuffle'].emit('change');assert.equal(h.created[0].getAttribute('src'),undefined);result.toggle_drops_preload=true;
   // Live controls (seek handlers off) drop the preload and stop prefetching.
   await h.near(10);assert(h.created[0].getAttribute('src'));h.run('sessionSeekable(false)');assert.equal(h.created[0].getAttribute('src'),undefined);
   const m=h.issued.length;await h.near(5);assert.equal(h.issued.length,m);h.run('sessionSeekable(true)');result.live_drops_and_skips=true;}
  // A 401 during prefetch never navigates mid-song.
  {const h=harness({meta:'on'});await h.flush();h.run('select(library.albums[0],0,true)');await h.flush();h.unauthorized=true;await h.near(10);
   assert.equal(h.assigned,null);assert.equal(h.created.length,0);result.quiet_401=true;}
  // localStorage overrides the meta both ways.
  {const h=harness({meta:'on',stored:'off'});await h.flush();h.run('select(library.albums[0],0,true)');await h.flush();await h.near(10);assert.equal(h.issued.length,1);}
  {const h=harness({stored:'on'});await h.flush();h.run('select(library.albums[0],0,true)');await h.flush();await h.near(10);assert.equal(h.issued.length,2);result.local_override=true;}
  console.log(result);
})().catch(e=>{console.error(e);process.exitCode=1;});
