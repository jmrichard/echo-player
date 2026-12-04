// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
'use strict';
const fs=require('fs'),vm=require('vm'),assert=require('assert'),core=require('../site/life-core.js');
let now=0,nextId=0,timers=new Map(),listeners={};
const node=()=>({isConnected:true,hidden:false,attrs:{},getBoundingClientRect:()=>({width:384,height:240}),getContext:()=>({fillRect(){}}),setAttribute(k,v){this.attrs[k]=v},getAttribute(k){return this.attrs[k]},append(){},remove(){},addEventListener(k,f){this[k]=f},removeEventListener(){},querySelector(){return null}});
const doc={hidden:false,documentElement:node(),defaultView:{devicePixelRatio:1},createElement:()=>{const n=node();n.ownerDocument=doc;return n},addEventListener(k,f){listeners[k]=f},removeEventListener(){},querySelectorAll:()=>[],querySelector:()=>null};
const host=node();host.ownerDocument=doc;
const context={EchoLifeCore:core,Uint8Array,Uint32Array,Map,performance:{now:()=>now},crypto:require('crypto').webcrypto,document:doc,getComputedStyle:()=>({colorScheme:'light'}),matchMedia:()=>({matches:false,addEventListener(){},removeEventListener(){}}),MutationObserver:class{observe(){}disconnect(){}},IntersectionObserver:class{constructor(f){this.f=f}observe(){this.f([{isIntersecting:true}])}disconnect(){}},ResizeObserver:class{observe(){}disconnect(){}},setTimeout:(f,ms)=>{const id=++nextId;timers.set(id,{f,at:now+ms});return id},clearTimeout:id=>timers.delete(id),window:{addEventListener(){}}};
vm.runInNewContext(fs.readFileSync(require('path').join(__dirname,'../site/life.js'),'utf8'),context);const life=context.window.EchoLife;life.attach(host);
function advance(ms){const end=now+ms;for(;;){const tasks=[...timers].sort((a,b)=>a[1].at-b[1].at);if(!tasks.length||tasks[0][1].at>end)break;const [id,t]=tasks[0];now=t.at;timers.delete(id);t.f();}now=end;}
assert(!life.metadata({title:'Live Radio',artist:'radio.example.org'}));assert(!life.metadata({title:'Connecting…',artist:'Station'}));
assert(life.metadata({title:'Blue Moon',artist:'Billie Holiday'}));const seed=core.textSeed('Blue Moon','Billie Holiday'),first=life.stats();assert.equal(first.hash,core.hash(seed));assert.equal(first.phase,'title');advance(10999);assert.equal(life.stats().hash,first.hash);assert.equal(life.stats().generation,0);advance(1);assert.equal(life.stats().generation,1);assert.equal(life.stats().hash,core.hash(core.step(seed,64,40)));assert.equal(life.stats().seedCount,first.seedCount);
assert(!life.metadata({title:'  BLUE   MOON ',artist:'billie holiday',timestamp:123}));assert.equal(life.stats().seedCount,first.seedCount);
assert(life.metadata({title:'Autumn Leaves',artist:'Cannonball Adderley'}));assert.equal(life.stats().phase,'title');assert.notEqual(life.stats().hash,first.hash);
advance(1000);doc.hidden=true;listeners.visibilitychange();const remaining=life.stats().holdRemaining;advance(30000);assert.equal(life.stats().holdRemaining,remaining);assert(life.metadata({title:'New Song',artist:'New Artist'}));assert.equal(life.stats().holdRemaining,11000);advance(30000);doc.hidden=false;listeners.visibilitychange();advance(10999);assert.equal(life.stats().generation,0);advance(1);assert.equal(life.stats().generation,1);
assert.equal(core.identity(' Café ','Artist'),core.identity('cafe\u0301','ARTIST'));assert.deepEqual(core.textSeed('Beyoncé','Sigur Rós'),core.textSeed('Beyonce','Sigur Ros'));
const long=core.textSeed('A very long title with unsafe <script> and 🎶 and 漢字','An artist whose full name remains outside the canvas');assert.equal(long.length,2560);assert(long.some(Boolean));assert(!long.slice(0,64).some(Boolean));assert.notEqual(core.hash(core.textSeed('Title','Artist A')),core.hash(core.textSeed('Title','Artist B')));
// Scaling: 5x7 whenever the full text fits, compact 3x5 before any ellipsis, 5x7 ellipsis never.
const lay=(t,a)=>core.textLayout(t,a),txt=l=>l.blocks.map(b=>b.map(x=>x.join('')));
assert.equal(lay('Blue Moon','Billie Holiday').font.name,'5x7');
assert.deepEqual(txt(lay('Hello, Goodbye (Remastered 2009)','The Beatles')),[['HELLO,','GOODBYE'],['THE','BEATLES']]);
assert.deepEqual(txt(lay('Mr. Brightside - 2004 Remaster','The Killers'))[0],['MR.','BRIGHTSIDE']);
const mid=lay('Everybody Wants to Rule the World','Tears for Fears');assert.equal(mid.font.name,'3x5');assert(!mid.clipped);assert.deepEqual(txt(mid),[['EVERYBODY WANTS','TO RULE THE','WORLD'],['TEARS FOR FEARS']]);
const huge=lay('A very long title with unsafe <script> and 🎶 and 漢字','An artist whose full name remains outside the canvas');assert.equal(huge.font.name,'3x5');assert(huge.clipped);assert(huge.blocks[1].length>=1);
for(const l of [mid,huge])for(const b of l.blocks)for(const line of b)assert(line.length<=l.limit);
assert.deepEqual(txt(lay('Ølstue 🎵 Café','Sigur Rós'))[0],['OLSTUE','CAFE']);assert.deepEqual(core.textSeed('Hello 🎵','X'),core.textSeed('Hello','X'));
for(const [t,a] of [['Everybody Wants to Rule the World','Tears for Fears'],['A very long title with unsafe <script> and 🎶 and 漢字','An artist whose full name remains outside the canvas']]){const g=core.textSeed(t,a);assert(!g.slice(0,64).some(Boolean));assert(!g.slice(39*64).some(Boolean));}
assert.equal(core.identity('Hello, Goodbye (Remastered 2009)','The Beatles')===core.identity('Hello, Goodbye','The Beatles'),false);
assert.equal(lay('Hello','Adele').font.name,'10x14');assert.equal(lay('Hello','Adele & Co').font.name,'5x7');
assert.deepEqual(txt(lay('Live Radio','radio.example.org'))[1],['RADIO.','EXAMPLE.','ORG']);
// A board in another window ticks from that window's clock and observers.
let popTimers=0;const popDoc={...doc,hidden:false,addEventListener(){},removeEventListener(){}};
popDoc.defaultView={devicePixelRatio:1,closed:false,setTimeout:(f,ms)=>{popTimers++;return context.setTimeout(f,ms)},clearTimeout:id=>context.clearTimeout(id),IntersectionObserver:context.IntersectionObserver,ResizeObserver:context.ResizeObserver};
popDoc.createElement=()=>{const n=node();n.ownerDocument=popDoc;return n};const popHost=node();popHost.ownerDocument=popDoc;
life.attach(popHost);const before=popTimers;advance(2000);assert(popTimers>before,'pop out clock used');life.detach(popHost);const after=popTimers;advance(2000);assert.equal(popTimers,after);
life.detach(host);assert.equal(life.stats().views,0);assert(!life.stats().timer);console.log('Text Life: deterministic glyphs, Unicode/long fallback, content identity, exact 10999/11000ms same-board step, no random transition, hidden countdown/latest metadata, 10x14/5x7/3x5 scaling, punctuation word breaks, punctuation/emoji/edition display, pop out clock, detach passed');
