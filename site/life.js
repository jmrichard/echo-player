// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
'use strict';
/* One BBBUDS-derived board, mirrored into visible radio surfaces. Not a signal meter.
   Fixed 64x40 torus, 400ms ticks, bounded DPR, no network or identifying seeds. */
window.EchoLife=(()=>{
 const cols=64,rows=40,period=400,views=new Map();
 const motion=matchMedia('(prefers-reduced-motion: reduce)');
 let paused=motion.matches,grid=new Uint8Array(cols*rows),generation=0,timer=null,history=[],stableTicks=0,ticks=0,workMs=0,dead=false;
 let track=null,trackKey='',holdRemaining=0,lastClock=performance.now(),running=false,seedCount=0,clock=globalThis;
 function settle(){const now=performance.now();if(running&&holdRemaining>0)holdRemaining=Math.max(0,holdRemaining-(now-lastClock));lastClock=now;}
 function metadata(d){
  const title=EchoLifeCore.clean(d.title),artist=EchoLifeCore.clean(d.artist);
  if(!title||!artist||/^(live radio|connecting[.…]*|unknown|off air)$/i.test(title))return false;
  const key=EchoLifeCore.identity(title,artist);if(key===trackKey)return false;
  track={title,artist};trackKey=key;reseed();return true;
 }
 function clearTrack(){if(track){track=null;trackKey='';reseed();}}
 function reseed(hold=true){
  settle();seedCount++;
  if(track){grid=EchoLifeCore.textSeed(track.title,track.artist,cols,rows);holdRemaining=hold?11000:0;generation=0;history=[];stableTicks=0;drawAll();schedule();return;}
  holdRemaining=0;
  const bytes=new Uint32Array(4);crypto.getRandomValues(bytes);
  const matrix=EchoLifeCore.matrix(Array.from(bytes).join('-'),33);grid.fill(0);
  for(let y=0;y<33;y++)for(let x=0;x<33;x++)grid[(y+3)*cols+x+15]=Number(matrix[y][x]);
  // Begin evolving immediately, unlike the site's one-minute QR presentation hold.
  grid=EchoLifeCore.step(grid,cols,rows);generation=0;history=[];stableTicks=0;drawAll();
 }
 function visible(v){return v.canvas.isConnected&&!v.host.hidden&&v.inView&&!v.canvas.ownerDocument.hidden;}
 // Tick from the window that owns a visible board (the pop out when it is showing) so a
 // throttled or backgrounded opener tab cannot stall the pop out.
 function clockFor(){const shown=Array.from(views.values()).filter(visible);const v=shown.find(v=>v.canvas.ownerDocument!==document)||shown[0];return v?.win&&!v.win.closed&&typeof v.win.setTimeout==='function'?v.win:globalThis;}
 function cancel(){if(timer!==null){try{clock.clearTimeout(timer);}catch{}timer=null;}}
 function schedule(){settle();cancel();running=!dead&&!paused&&Array.from(views.values()).some(visible);if(running){clock=clockFor();timer=clock.setTimeout(tick,holdRemaining>0?Math.min(period,holdRemaining):period);}}
 function tick(){timer=null;settle();if(dead||paused||!Array.from(views.values()).some(visible)){schedule();return;}if(holdRemaining>0){schedule();return;}const t=performance.now();
  grid=EchoLifeCore.step(grid,cols,rows);generation++;ticks++;
  const hash=EchoLifeCore.hash(grid);stableTicks=history.includes(hash)?stableTicks+1:0;
  history.push(hash);if(history.length>16)history.shift();
  // Same hash-history/30-second stability principle as BBBUDS, including oscillators.
  if(stableTicks>=75||!grid.some(Boolean)||generation>=1500)reseed(false);else drawAll();
  workMs+=performance.now()-t;schedule();
 }
 function draw(v){
  if(!v.canvas.isConnected)return;
  const c=v.canvas,rect=c.getBoundingClientRect(),dpr=Math.min(2,c.ownerDocument.defaultView.devicePixelRatio||1);
  const width=Math.max(64,Math.round(rect.width*dpr)),height=Math.max(40,Math.round(rect.height*dpr));
  if(c.width!==width||c.height!==height){c.width=width;c.height=height;}
  const ctx=c.getContext('2d');if(!ctx)return;
  const dark=getComputedStyle(document.documentElement).colorScheme==='dark';
  ctx.fillStyle=dark?'#30291f':'#e9ddbd';ctx.fillRect(0,0,width,height);
  const inks=dark?['#f1e4c8']:['#362d20'];
  for(let y=0;y<rows;y++)for(let x=0;x<cols;x++)if(grid[y*cols+x]){
   ctx.fillStyle=inks[0];
   const x0=Math.floor(x*width/cols),y0=Math.floor(y*height/rows);
   ctx.fillRect(x0,y0,Math.max(1,Math.floor((x+1)*width/cols)-x0),Math.max(1,Math.floor((y+1)*height/rows)-y0));
  }
  const label=track?(holdRemaining>0?`${track.title} — ${track.artist}. Text seed held for 11 visible seconds, then Conway’s Game of Life.`:`Conway’s Game of Life evolving from ${track.title} — ${track.artist}.`):'Conway’s Game of Life, a decorative cellular pattern, not an audio visualizer';
  if(c.getAttribute('aria-label')!==label)c.setAttribute('aria-label',label);
  v.pause.textContent=paused?'Resume animation':'Pause animation';v.pause.setAttribute('aria-pressed',String(paused));
 }
 function drawAll(){for(const v of views.values())if(visible(v))draw(v);}
 function attach(host){
  if(views.has(host))return;const d=host.ownerDocument,win=d.defaultView||window;
  const canvas=d.createElement('canvas');canvas.className='life-canvas';canvas.setAttribute('role','img');canvas.setAttribute('aria-label',"Conway’s Game of Life, a decorative cellular pattern, not an audio visualizer");
  const controls=d.createElement('div');controls.className='life-controls';
  const pause=d.createElement('button');pause.type='button';pause.textContent='Pause animation';
  const seed=d.createElement('button');seed.type='button';seed.textContent='Reseed';
  controls.append(pause,seed);host.append(canvas,controls);const poster=host.querySelector('.life-poster');if(poster)poster.hidden=true;
  const v={host,canvas,pause,win,inView:false};views.set(host,v);
  // Observers come from the canvas's own window: an opener-window observer is not
  // reliably notified about a pop out or Picture-in-Picture document.
  const IO=win.IntersectionObserver||IntersectionObserver,RO=win.ResizeObserver||ResizeObserver;
  const io=new IO(entries=>{v.inView=entries[entries.length-1].isIntersecting;draw(v);schedule();});io.observe(canvas);
  const ro=new RO(()=>draw(v));ro.observe(canvas);
  const manualSeed=()=>reseed(),visibility=()=>schedule(),toggle=()=>{paused=!paused;drawAll();schedule();};
  d.addEventListener('visibilitychange',visibility);pause.addEventListener('click',toggle);seed.addEventListener('click',manualSeed);
  v.dispose=()=>{io.disconnect();ro.disconnect();d.removeEventListener('visibilitychange',visibility);pause.removeEventListener('click',toggle);seed.removeEventListener('click',manualSeed);canvas.remove();controls.remove();if(poster)poster.hidden=false;};draw(v);schedule();
 }
 function detach(host){const v=views.get(host);if(v){v.dispose();views.delete(host);schedule();}}
 function sync(){
  for(const [host] of views)if(!host.isConnected)detach(host);
  document.querySelectorAll('[data-life]').forEach(attach);
  const on=typeof liveMode!=='undefined'&&liveMode;
  const host=document.querySelector('#player-life');if(host){host.hidden=!on;if(on)attach(host);else detach(host);}
  if(on){document.querySelector('#artwork').hidden=true;document.querySelector('#art-fallback').hidden=true;}
  const caption=document.querySelector('.tv-card figcaption');if(caption)caption.textContent=on?'LIVE RADIO / CONWAY’S GAME OF LIFE · 1970':caption.dataset.label||'NOW-PLAYING CARD · NOT ALBUM ART';
  drawAll();schedule();
 }
 const theme=new MutationObserver(()=>drawAll());theme.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
 const system=matchMedia('(prefers-color-scheme: dark)'),themeChange=()=>drawAll();system.addEventListener('change',themeChange);
 const motionChange=()=>{paused=motion.matches;drawAll();schedule();};motion.addEventListener('change',motionChange);
 reseed();
 window.addEventListener('DOMContentLoaded',()=>{
  const host=document.createElement('div');host.id='player-life';host.className='life-art life-compact';host.hidden=true;
  document.querySelector('.tv-card').insertBefore(host,document.querySelector('.tv-card figcaption'));
  sync();
 });
 window.addEventListener('pagehide',()=>{dead=true;cancel();for(const [host] of views)detach(host);theme.disconnect();motion.removeEventListener('change',motionChange);system.removeEventListener('change',themeChange);});
 window.addEventListener('pageshow',e=>{if(e.persisted){dead=false;theme.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});system.addEventListener('change',themeChange);motion.addEventListener('change',motionChange);sync();}});
 return {sync,attach,detach,metadata,clearTrack,stats:()=>({holdRemaining,phase:holdRemaining>0?'title':'life',seedCount,trackKey,generation,ticks,workMs,paused,timer:timer!==null,views:views.size,hash:EchoLifeCore.hash(grid)})};
})();
