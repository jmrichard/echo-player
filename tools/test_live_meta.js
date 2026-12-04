// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
// Harness: fake audio/textTracks; drives cuechange the way hls.js/Safari would.
const vm=require('vm'),fs=require('fs'),assert=require('assert');
const file=process.argv[2];let n=0;const ok=(c,m)=>{assert.ok(c,m);n++;};
class Track extends EventTarget{constructor(kind,label){super();this.kind=kind;this.label=label;this.mode='disabled';this.cues=[];this.activeCues=[];}}
class List extends EventTarget{constructor(){super();this.a=[];}[Symbol.iterator](){return this.a[Symbol.iterator]();}get length(){return this.a.length}add(t){this.a.push(t);const e=new Event('addtrack');e.track=t;this.dispatchEvent(e);}}
function make(){
  const el=()=>Object.assign(new EventTarget(),{textContent:'',hidden:false,disabled:false,value:'1',href:''});
  const els={};const $=s=>els[s]||(els[s]=el());
  const audio=Object.assign(new EventTarget(),{textTracks:new List(),currentTime:0,paused:false,controls:true,volume:1,pause(){},load(){},removeAttribute(){},play:async()=>{},canPlayType:()=>''});
  const events=[];const attrs=new Set();const ms={metadata:null};
  const ctx={$,audio,console,URL,Event,CustomEvent,EventTarget,setTimeout,clearTimeout,Date,
    location:{href:'https://music.example.org/echo/live/radio/',origin:'https://music.example.org',pathname:'/echo/live/radio/'},
    navigator:{userAgent:'node',mediaSession:ms},MediaMetadata:class{constructor(o){Object.assign(this,o)}},
    document:{addEventListener(){},documentElement:{toggleAttribute:(k,on)=>on?attrs.add(k):attrs.delete(k)}},
    fetch:async()=>({ok:false})};
  ctx.window=ctx;ctx.dispatchEvent=e=>{events.push(e.detail);return true;};
  ctx.album=null;ctx.current=-1;ctx.deliveryGeneration=0;ctx.deliveryBusy=false;ctx.deliveryExpires=0;ctx.cardGeneration=0;ctx.highlight=()=>{};
  vm.createContext(ctx);vm.runInContext(fs.readFileSync(file,'utf8'),ctx);
  return {ctx,audio,events,attrs,ms,run:s=>vm.runInContext(s,ctx)};
}
const cue=(id,start,end,data,key='X-TITLE')=>({id,startTime:start,endTime:end,value:{key,data},type:'com.apple.quicktime.HLS'});
const fire=(t)=>t.dispatchEvent(new Event('cuechange'));

// 1. Track added later (hls.js addTextTrack('metadata','id3')) is hooked; disabled -> hidden (Safari native).
let h=make();h.run("liveMode=true;liveGrant={art:'/echo/audio.php?station=radio&kind=art&n=art.png'};liveLast={title:'Song A',artist:'Band'}");
let t=new Track('metadata','id3');h.audio.textTracks.add(t);ok(t.mode==='hidden','track set hidden');
const sub=new Track('subtitles','x');h.audio.textTracks.add(sub);ok(sub.mode==='disabled','non-metadata track untouched');
// 2. Insert starts.
let c1=cue('ins-1',10,Infinity,'Ad Spot One');t.cues.push(c1);t.activeCues=[c1];h.audio.currentTime=10;fire(t);
ok(h.events.length===1&&h.events[0].active&&h.events[0].id==='ins-1'&&h.events[0].title==='Ad Spot One','start event');
ok(h.attrs.has('data-live-insert'),'html attr on');ok(h.ms.metadata.title==='Ad Spot One'&&h.ms.metadata.artist==='Lobster Radio','media session insert title');
ok(h.ms.metadata.artwork[0].src==='https://music.example.org/echo/audio.php?station=radio&kind=art&n=art.png'&&h.ms.metadata.artwork[0].type==='image/png','art absolute');
// 3. Duplicate cuechange is idempotent.
fire(t);ok(h.events.length===1,'no duplicate event');
// 4. ID3/other keys ignored; poll during insert does not overwrite session.
h.run("liveLast={title:'Song B',artist:'Band'}");ok(h.ms.metadata.title==='Ad Spot One','poll stand-in did not overwrite');
// 5. END-DATE arrives (hls.js sets endTime), cue leaves activeCues at end -> end event + restore.
c1.endTime=25;h.audio.currentTime=25;t.activeCues=[];fire(t);
ok(h.events.length===2&&h.events[1].active===false,'end event');ok(!h.attrs.has('data-live-insert'),'attr off');ok(h.ms.metadata.title==='Song B','restored program title');
// 6. Removal mid-insert (DATERANGE slid out of window) with known end: held until endTime via timeupdate.
let c2=cue('ins-2',40,80,'Long Insert');t.cues=[c2];t.activeCues=[c2];h.audio.currentTime=40;fire(t);ok(h.events.at(-1).active&&h.events.at(-1).id==='ins-2','long insert start');
t.cues=[];t.activeCues=[];h.audio.currentTime=71;fire(t);ok(h.events.at(-1).active&&h.events.length===3,'held after cue removal');
h.audio.currentTime=79.9;h.audio.dispatchEvent(new Event('timeupdate'));ok(h.events.length===3,'still held');
h.audio.currentTime=80;h.audio.dispatchEvent(new Event('timeupdate'));ok(h.events.at(-1).active===false,'ended at endTime by timeupdate');
// 7. Non X-TITLE / non-string / empty ignored.
t.activeCues=[cue('id3',90,91,{x:1},'PRIV'),cue('x',90,91,new ArrayBuffer(2)),cue('y',90,91,'')];h.audio.currentTime=90;fire(t);ok(h.events.at(-1).active===false&&h.events.length===4,'ignored foreign cues');
// 8. Overlap: latest start wins; back-to-back switch emits new start without end.
const a=cue('a',100,120,'First'),b=cue('b',110,130,'Second');t.activeCues=[a,b];h.audio.currentTime=110;fire(t);ok(h.events.at(-1).id==='b','latest start wins');
t.activeCues=[a];fire(t);ok(h.events.at(-1).id==='a','falls back to other active');
// 9. liveStop clears an open insert; after stop (liveMode false) cues are ignored.
h.run("liveStop(true)");ok(h.events.at(-1).active===false,'stop ends insert');
t.activeCues=[a];fire(t);ok(h.events.at(-1).active===false,'ignored when not live');
// 10. Removal with unknown end (Infinity) is not held forever.
h=make();h.run("liveMode=true");t=new Track('metadata','');h.audio.textTracks.add(t);const c3=cue('z',5,Infinity,'Open');t.activeCues=[c3];h.audio.currentTime=5;fire(t);t.activeCues=[];h.audio.currentTime=6;fire(t);ok(h.events.at(-1).active===false,'open-ended removed cue ends');
// 11. Title cap 120.
t.activeCues=[cue('L',7,8,'x'.repeat(300))];h.audio.currentTime=7;fire(t);ok(h.events.at(-1).title.length===120,'cap');
console.log('PASS',n,'assertions');
