// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
'use strict';
/* Only #content is replaced. The shell and its single audio survive navigation. */
const audio=document.querySelector('#audio'),$=s=>document.querySelector(s);
let library,album,current=-1,cardGeneration=0,navigationGeneration=0;
/* A 401 means the sign-in ended (session mode): go to sign-in and come back to this page. */
const signIn=r=>{if(r.status!==401)return false;location.assign('/echo/login/?next='+encodeURIComponent(location.pathname+location.search));return true;};
/* A playlist holds songs from several albums, so each of its tracks names the album it came from. */
const home=(a,t)=>t?.from||a.id,playing=el=>!!album&&el.dataset.album===home(album,album.tracks[current]);
const time=n=>`${Math.floor(n/60)}:${String(Math.floor(n%60)).padStart(2,'0')}`;
function highlight(){document.querySelectorAll('[data-track]').forEach(el=>{const on=playing(el)&&el.dataset.track===album.tracks[current]?.id;el.classList.toggle('active',!!on);if(on)el.setAttribute('aria-current','true');else el.removeAttribute('aria-current');});songButtons();}
/* loadingSong is true from a play request until sound starts. The controls treat it like playing, so a
   second press cancels the request instead of starting another. */
let loadingSong=false;const active=()=>loadingSong||!audio.paused,liveOn=()=>typeof liveMode!=='undefined'&&liveMode;
function say(text){const s=$('#status');if(s.textContent!==text)s.textContent=text;}
function paintState(){$('#play').textContent=active()?'Pause':'Play';if(liveOn()||current>=0)$('#playback-state').textContent=loadingSong?'LOADING…':audio.paused?'PAUSED':'PLAYING';songButtons();}
function songLoading(on){if(loadingSong===on)return;loadingSong=on;paintState();}
function isCurrent(b){return !liveOn()&&playing(b)&&b.dataset.play===album.tracks[current]?.id;}
/* Every Play button for the current song becomes its Pause button. Labels come from the page. */
function songButtons(){document.querySelectorAll('[data-play]').forEach(b=>{const on=isCurrent(b)&&active(),name=b.getAttribute('aria-label');b.dataset.label??=b.textContent;const text=on?'Pause':b.dataset.label;if(b.textContent!==text)b.textContent=text;if(name)b.setAttribute('aria-label',name.replace(/^(Play|Pause) /,on?'Pause ':'Play '));});}
function pauseSong(){if(loadingSong){++deliveryGeneration;deliveryBusy=false;songLoading(false);say('');}audio.pause();}
/* The shell survives navigation, so the current page is marked here rather than in each page. */
function markNav(){document.querySelectorAll('nav[aria-label="Primary"] a').forEach(a=>{const path=new URL(a.href,location.href).pathname,here=location.pathname;if(path===here)a.setAttribute('aria-current','page');else if(path==='/echo/'&&here.startsWith('/echo/albums/'))a.setAttribute('aria-current','true');else a.removeAttribute('aria-current');});}
/* The song's own artwork first, then the catalog's now-playing cards, then the listener's album or playlist artwork. */
const LISTENER_ART=/^\/echo\/listener\.php\?art=[a-f0-9]{32}$/;
function artworkOf(t){const cards=(t.cards||[]).filter(v=>/^\/echo\/artwork\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.png$/.test(v.path)),own=(path,label)=>LISTENER_ART.test(path||'')?[{path,label}]:[];return own(t.art,'SONG ARTWORK').concat(cards).concat(own(album?.art,'ALBUM ARTWORK'));}
function caption(v){const c=$('.tv-card figcaption');if(!c)return;c.dataset.label=v?.label||'NOW-PLAYING CARD · NOT ALBUM ART';c.textContent=c.dataset.label;}
function card(t){const gen=++cardGeneration,candidates=artworkOf(t);caption(null);$('#artwork').hidden=true;$('#art-fallback').hidden=false;$('#art-fallback').textContent=t.title;if(!candidates.length)return;const start=candidates[0].label==='SONG ARTWORK'?0:Math.floor(Math.random()*candidates.filter(v=>!v.label).length);function attempt(n){if(gen!==cardGeneration||n===candidates.length)return;const pick=candidates[(start+n)%candidates.length];const img=new Image();img.onload=()=>{if(gen!==cardGeneration)return;$('#artwork').src=img.src;caption(pick);$('#artwork').alt=`${pick.label?'Artwork':'Now-playing card'}: ${t.title}`;$('#artwork').hidden=false;$('#art-fallback').hidden=true;};img.onerror=()=>attempt(n+1);img.src=pick.path;}attempt(0);}
let deliveryGeneration=0,deliveryExpires=0,deliveryRetries=0,deliveryBusy=false;
async function authorize(purpose='stream',a=album,t=a.tracks[current],quiet=false) {const q=new URLSearchParams({action:'issue',album:home(a,t),track:t.id,purpose});const r=await fetch('/echo/audio.php?'+q,{credentials:'same-origin',cache:'no-store'});if(quiet&&r.status===401)throw Error('Signed out');if(signIn(r))throw Error('Signed out');if(!r.ok)throw Error('Authorization failed');const data=await r.json();if(!data.url.startsWith('/echo/audio.php?'))throw Error('Invalid delivery');return data;}
function useGrant(data,gen,play,resume=0){deliveryExpires=data.expires;audio.src=data.url;if(resume>0)audio.addEventListener('loadedmetadata',()=>{if(gen===deliveryGeneration)audio.currentTime=resume;},{once:true});if(play)start();const button=$('#download');if(button)button.hidden=!data.downloadsEnabled;}
async function loadAudio(play=false,resume=0) {const gen=++deliveryGeneration;deliveryBusy=true;if(play)songLoading(true);try {const data=await authorize();if(gen!==deliveryGeneration)return;useGrant(data,gen,play,resume);}catch {if(gen===deliveryGeneration){songLoading(false);say('Audio authorization failed. Check login and press Play.');}}finally {if(gen===deliveryGeneration)deliveryBusy=false;}}
/* Roadmap P1.4, off unless enabled: 30 s before a song ends, fetch the next song's grant and buffer it
   in a hidden second <audio>. If that song is then selected while its grant is valid, the shell element
   takes the same URL: no grant round trip, and the browser's media cache is already warm. The shell
   element is reused rather than swapped because player.js, live.js and the pop-out hold listeners on it.
   Enabled by config player.preload_next (meta echo-preload-next) or localStorage echo-preload-next=on|off. */
const PRELOAD_LEAD=30;let preloader=null,nextGrant=null,preloadGeneration=0,preloadKey='',shufflePlan=null;
function preloadEnabled(){try{const o=localStorage.getItem('echo-preload-next');if(o==='on'||o==='off')return o==='on';}catch{}return document.querySelector('meta[name="echo-preload-next"]')?.content==='on';}
/* Index that ended would play next, or -1. Shuffle picks once per song so the prefetch matches the skip. */
function upcoming(){if(!album)return -1;const len=album.tracks.length;if($('#shuffle').checked&&len>1){if(shufflePlan===null)shufflePlan=(current+1+Math.floor(Math.random()*(len-1)))%len;return shufflePlan;}const n=current+1;return n<len?n:$('#repeat').checked?0:-1;}
function dropPreload(){preloadGeneration++;nextGrant=null;preloadKey='';shufflePlan=null;if(preloader?.getAttribute('src')){preloader.removeAttribute('src');try{preloader.load();}catch{}}}
async function preloadNext(){if(!album||current<0)return;const key=album.id+'\n'+current;if(preloadKey===key)return;preloadKey=key;const i=upcoming();if(i<0)return;const a=album,t=a.tracks[i],gen=++preloadGeneration;try{const data=await authorize('stream',a,t,true);if(gen!==preloadGeneration)return;nextGrant={album:home(a,t),track:t.id,...data};if(!preloader){preloader=document.createElement('audio');preloader.id='audio-next';preloader.preload='auto';preloader.muted=true;preloader.hidden=true;preloader.setAttribute('aria-hidden','true');audio.after?.(preloader);}preloader.src=data.url;preloader.load?.();}catch{}}
audio.addEventListener('timeupdate',()=>{if(!preloadEnabled()||sessionLive||(typeof liveMode!=='undefined'&&liveMode)||current<0)return;const d=audio.duration;if(Number.isFinite(d)&&d>0&&d-(audio.currentTime||0)<=PRELOAD_LEAD)preloadNext();});
function select(a,i,play=false,resume=0){if(typeof liveStop==='function')liveStop();const t=a.tracks[i],ready=nextGrant&&nextGrant.album===home(a,t)&&nextGrant.track===t.id&&Date.now()/1000<nextGrant.expires-5?nextGrant:null;album=a;current=i;deliveryRetries=0;deliveryExpires=0;if($('#download'))$('#download').hidden=true;audio.pause();audio.removeAttribute('src');
if(ready){const gen=++deliveryGeneration,held=preloadGeneration;deliveryBusy=false;useGrant(ready,gen,play,resume);nextGrant=null;preloadKey='';shufflePlan=null;/* Release the buffer once the shell element has its own data. */audio.addEventListener('canplay',()=>{if(held===preloadGeneration)dropPreload();},{once:true});}else{dropPreload();loadAudio(play,resume);}$('#title').textContent=t.title;$('#artist').textContent=t.artist;$('#position').textContent=`${a.title} / ${i+1} of ${a.tracks.length}`;$('#current-details').href=t.url;card(t);loadingSong=play;if(play)say(`Loading “${t.title}”…`);else say('');highlight();paintState();if('mediaSession'in navigator&&typeof MediaMetadata!=='undefined'){navigator.mediaSession.metadata=new MediaMetadata({title:t.title,artist:t.artist,album:t.albumTitle||a.title,artwork:sessionArt(a,t).map(x=>({...x,src:new URL(x.src,location.origin).href}))});}}
function sessionArt(a,t){const c=t.cover||a.cover,own=[t.art,c?null:a.art].find(p=>LISTENER_ART.test(p||''));return own?[{src:own,sizes:'640x640',type:'image/jpeg'}]:c?c.sizes||[{src:c.src,type:'image/jpeg'}]:[];}
function start(){if(typeof liveMode!=='undefined'&&liveMode){liveStart();return;}if(audio.ended&&album&&current===album.tracks.length-1){select(album,0,true);return;}if(!audio.getAttribute('src')){if(!deliveryBusy)loadAudio(true);return;}if(deliveryExpires&&Date.now()/1000>=deliveryExpires-5){loadAudio(true,audio.currentTime||0);return;}audio.play().catch(e=>{if(e?.name==='AbortError')return;songLoading(false);say('Playback needs permission. Press Play to try again.');});}
function toggle(){if(typeof liveMode!=='undefined'&&liveMode){liveToggle();return;}if(location.pathname==='/echo/live/radio/'&&current<0){liveStart();return;}if(current<0){if(library?.albums.length)select(library.albums[0],0,true);}else if(active())pauseSong();else start();}
const RESTART_AFTER=3;
function step(delta,ended=false){if(typeof liveMode!=='undefined'&&liveMode)return;if(!album)return;/* Previous restarts a song that is under way, and never wraps back past the first song unless Repeat is on. */if(delta<0&&((audio.currentTime||0)>RESTART_AFTER||current===0&&!$('#repeat').checked&&!$('#shuffle').checked)){if(audio.getAttribute('src')){audio.currentTime=0;sessionPosition();}start();return;}let n=current+delta;if($('#shuffle').checked&&album.tracks.length>1){n=delta>0&&shufflePlan!==null?shufflePlan:(current+1+Math.floor(Math.random()*(album.tracks.length-1)))%album.tracks.length;}if(n>=album.tracks.length&&ended&&!$('#repeat').checked){say('Album finished. Play starts it again.');return;}select(album,(n+album.tracks.length)%album.tracks.length,true);}
$('#play').addEventListener('click',toggle);$('#previous').addEventListener('click',()=>step(-1));$('#next').addEventListener('click',()=>step(1));audio.addEventListener('ended',()=>step(1,true));
for(const ev of ['play','pause','ended'])audio.addEventListener(ev,()=>{paintState();if(audio.paused&&$('#status').textContent.startsWith('Now playing: '))say('');if('mediaSession'in navigator)navigator.mediaSession.playbackState=audio.paused?'paused':'playing';});
audio.addEventListener('waiting',()=>{if(!liveOn()&&current>=0&&!audio.paused)songLoading(true);});
audio.addEventListener('playing',()=>{if(liveOn()||current<0)return;songLoading(false);const t=album.tracks[current];say(`Now playing: ${t.title} by ${t.artist}`);});
function refreshAudio(){if(current<0||deliveryBusy||deliveryRetries>=1)return false;deliveryRetries++;loadAudio(active(),audio.currentTime||0);return true;}
audio.addEventListener('error',()=>{if(typeof liveMode!=='undefined'&&liveMode){liveStop(false);liveStatus('Live connection unavailable. Press Play to reconnect.');return;}if(!refreshAudio()){songLoading(false);say('Audio could not load. Check login, then press Play to retry.');}});
audio.addEventListener('seeking',()=>{if(deliveryExpires&&Date.now()/1000>=deliveryExpires-5)refreshAudio();});
$('#download')?.addEventListener('click',async()=>{try{const data=await authorize('download');const link=document.createElement('a');link.href=data.url;link.download='';document.body.appendChild(link);link.click();link.remove();}catch{$('#status').textContent='Downloads are not enabled for this song.';}});
for(const id of ['shuffle','repeat']){try{$('#'+id).checked=sessionStorage.getItem('echo-'+id)==='true';}catch{}$('#'+id).addEventListener('change',()=>{try{sessionStorage.setItem('echo-'+id,String($('#'+id).checked));}catch{}dropPreload();});}
/* Media Session (https://w3c.github.io/mediasession/): lock screen, notification and hardware keys.
   Songs get seek, skip and position; live radio clears position and drops the seek actions. */
/* Live state arrives through sessionSeekable(), called by liveControls(), so no hot function looks up a
   binding that live.js declares later (V8 can keep a stale "undeclared" lookup for such functions). */
let sessionLive=false;const isLive=()=>sessionLive,SEEK_OFFSET=10;
function sessionAction(action,handler){try{navigator.mediaSession.setActionHandler(action,handler);}catch{}}
function sessionPosition(){if(!('mediaSession'in navigator)||typeof navigator.mediaSession.setPositionState!=='function')return;try{const d=audio.duration;if(isLive()||current<0||!Number.isFinite(d)||d<=0){navigator.mediaSession.setPositionState();return;}navigator.mediaSession.setPositionState({duration:d,playbackRate:audio.playbackRate||1,position:Math.min(Math.max(audio.currentTime||0,0),d)});}catch{}}
function seekTo(seconds,fast=false){if(isLive()||current<0||!Number.isFinite(audio.duration)||!Number.isFinite(seconds))return;const t=Math.min(Math.max(seconds,0),audio.duration);if(fast&&typeof audio.fastSeek==='function')audio.fastSeek(t);else audio.currentTime=t;sessionPosition();}
function stopPlayback(){if(isLive()){liveStop(false);liveStatus('Live stopped. Play reconnects at the live edge.');}else if(current>=0){pauseSong();seekTo(0);}sessionPosition();}
function sessionSeekable(on){sessionLive=!on;if(!on)dropPreload();if(!('mediaSession'in navigator))return;sessionAction('seekto',on?d=>seekTo(d?.seekTime,!!d?.fastSeek):null);sessionAction('seekbackward',on?d=>seekTo((audio.currentTime||0)-(d?.seekOffset||SEEK_OFFSET)):null);sessionAction('seekforward',on?d=>seekTo((audio.currentTime||0)+(d?.seekOffset||SEEK_OFFSET)):null);sessionPosition();}
if('mediaSession'in navigator){for(const [action,handler] of Object.entries({play:start,pause:()=>{if(typeof liveMode!=='undefined'&&liveMode){liveStop(false);liveStatus('Live paused. Play reconnects at the live edge.');}else pauseSong();},stop:stopPlayback,previoustrack:()=>step(-1),nexttrack:()=>step(1)}))sessionAction(action,handler);sessionSeekable(true);}
for(const ev of ['loadedmetadata','durationchange','ratechange','seeked','play','pause','emptied'])audio.addEventListener(ev,sessionPosition);
function filter(){const q=($('#search')?.value||'').trim().toLowerCase();let count=0;document.querySelectorAll('[data-search]').forEach(el=>{el.hidden=!el.dataset.search.includes(q);if(!el.hidden)count++;});if($('#search-status'))$('#search-status').textContent=!q?'':count?`${count} result${count===1?'':'s'}`:`No results for “${$('#search').value.trim()}”.`;if($('#search-clear'))$('#search-clear').hidden=!q||count>0;}
document.addEventListener('input',e=>{if(e.target.id==='search')filter();});
async function navigate(url,push){const gen=++navigationGeneration;try{const r=await fetch(url,{credentials:'same-origin'});if(signIn(r))return;if(!r.ok)throw Error('Navigation failed');const doc=new DOMParser().parseFromString(await r.text(),'text/html'),content=doc.querySelector('#content');if(!content)throw Error('Missing page');if(gen!==navigationGeneration)return;$('#content').replaceChildren(...content.childNodes);document.title=doc.title;for(const selector of ['link[rel="canonical"]','meta[name="description"]','meta[property^="og:"]','meta[name^="twitter:"]']){document.head.querySelectorAll(selector).forEach(el=>el.remove());doc.head.querySelectorAll(selector).forEach(el=>document.head.appendChild(el.cloneNode(true)));}if(push)history.pushState({},'',url);highlight();markNav();filter();window.EchoLife?.sync();window.EchoListener?.sync();$('#content').focus({preventScroll:true});window.scrollTo(0,0);}catch{if(gen===navigationGeneration){$('#status').textContent='Page could not load; playback is unchanged. Retry the link.';}}}
document.addEventListener('click',e=>{if(e.target.closest('#search-clear')){$('#search').value='';filter();$('#search').focus();return;}const b=e.target.closest('[data-play]');if(b){if(isCurrent(b)&&!audio.ended){toggle();return;}const a=window.EchoListener?.queue(b)||library?.albums.find(a=>a.id===b.dataset.album);if(a){const i=a.tracks.findIndex(t=>t.id===b.dataset.play&&home(a,t)===b.dataset.album);if(i>=0)select(a,i,true,Number(b.dataset.at)||0);}return;}const a=e.target.closest('a');if(!a||e.defaultPrevented||e.button!==0||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey||a.target||a.hasAttribute('download'))return;const u=new URL(a.href,location.href);if(u.origin===location.origin&&/^\/echo\/(?:$|albums\/|live\/radio\/$|docs\/$|style\/$|me\/$|listeners\/$)/.test(u.pathname)&&!u.hash){e.preventDefault();navigate(u.href,true);}});
window.addEventListener('popstate',()=>navigate(location.href,false));
document.addEventListener('keydown',e=>{if(e.target.closest('input:not([type=checkbox]),textarea,select,[contenteditable]'))return;if(e.code==='Space'&&!e.target.closest('input,button,a,summary')){e.preventDefault();toggle();}if(e.altKey&&['ArrowLeft','ArrowRight'].includes(e.code)){e.preventDefault();step(e.code==='ArrowLeft'?-1:1);}});
fetch('/echo/library.json',{credentials:'same-origin'}).then(r=>{if(signIn(r))return new Promise(()=>{});if(!r.ok)throw Error();return r.json();}).then(data=>{if(data.schemaVersion!==1)throw Error();library=data;highlight();}).catch(()=>{$('#status').textContent='Library could not load. Reload and check your login.';});

/* The auxiliary document owns controls only, NEVER audio or a delivery grant.
   Direct same-origin callbacks use the original transport/refresh/live machinery. */
window.addEventListener('DOMContentLoaded',()=>{
  const shell=$('.player'),button=document.createElement('button');
  button.id='popout';button.type='button';button.textContent='↗ Pop out player';
  button.setAttribute('aria-label','Pop out player');button.setAttribute('aria-expanded','false');
  shell.querySelector('.buttons').append(button);
  const help=document.createElement('p');help.className='popout-help';help.id='popout-help';
  help.textContent='Pop out player: floating Picture-in-Picture on supported desktop browsers, or a separate miniwindow. Keep this Echo tab open.';
  shell.append(help);button.setAttribute('aria-describedby',help.id);
  let popup=null,opening=false,dispose=null,useFallback=false;
  function release(){if(dispose){const f=dispose;dispose=null;f();}popup=null;button.setAttribute('aria-expanded','false');button.textContent='↗ Pop out player';}
  function close(){const w=popup;release();if(w&&!w.closed)w.close();}
  function mount(w,kind){
    popup=w;const d=w.document;d.documentElement.lang='en';
    d.head.replaceChildren();d.body.replaceChildren();d.body.className='echo-mini';d.title='Echo · Pop out player';
    const css=d.createElement('link');css.rel='stylesheet';css.href=new URL('/echo/style.css',location.origin).href;d.head.append(css);
    const viewport=d.createElement('meta');viewport.name='viewport';viewport.content='width=device-width,initial-scale=1';d.head.append(viewport);
    // Build only trusted elements. Track/live metadata is always text, not HTML.
    function el(tag,text,parent=d.body){const n=d.createElement(tag);if(text!==undefined)n.textContent=text;parent.append(n);return n;}
    const top=el('div');top.className='mini-heading';el('strong','ECHO / '+kind,top);
    const exit=el('button','Close',top);exit.type='button';exit.addEventListener('click',close);
    const image=el('img');image.className='mini-art';image.alt='';image.hidden=true;
    const fallback=el('div');fallback.className='mini-fallback';
    const life=el('figure');life.className='life-art life-compact mini-life';life.hidden=true;
    el('figcaption','Conway’s Game of Life · 1970',life);
    const title=el('h1'),artist=el('p'),position=el('p');artist.className=position.className='mini-meta';
    const controls=el('div');controls.className='mini-transport';
    function control(label,action){const n=el('button',label,controls);n.type='button';n.setAttribute('aria-label',label);n.addEventListener('click',action);return n;}
    const previous=control('Previous',()=>step(-1)),play=control('Play',toggle),next=control('Next',()=>step(1));play.className='primary';
    const timeline=el('label','Position');timeline.className='mini-progress';const seek=el('input',undefined,timeline);seek.type='range';seek.min='0';seek.step='1';seek.setAttribute('aria-label','Playback position');const progress=el('span',undefined,timeline);
    seek.addEventListener('input',()=>{if(!(typeof liveMode!=='undefined'&&liveMode)&&Number.isFinite(audio.duration))audio.currentTime=Number(seek.value);});
    const volumeLabel=el('label','Volume');volumeLabel.className='mini-volume';const volume=el('input',undefined,volumeLabel);volume.type='range';volume.min='0';volume.max='1';volume.step='0.01';volume.setAttribute('aria-label','Volume');volume.addEventListener('input',()=>{audio.volume=Number(volume.value);});
    const mute=el('button','Mute',volumeLabel);mute.type='button';mute.addEventListener('click',()=>{audio.muted=!audio.muted;});
    d.body.append(top,title,controls,volumeLabel,artist,position,timeline,life,image,fallback); // Controls and volume precede artwork, subtitle and help.
    const status=el('p');status.className='mini-meta';status.setAttribute('role','status');
    const note=el('p','Keep the Echo tab open. Closing it closes this player.');note.className='mini-note';
    let lastArt='',lastFit='';
    // Grow the window to fit its content (no scrolling) when the layout changes: mount,
    // live/library switch or a new title. Never on every timeupdate, so a user resize sticks.
    function fit(){try{if(w.closed)return;const extra=Math.max(0,w.outerHeight-w.innerHeight),cs=w.getComputedStyle(d.body),last=d.body.lastElementChild,want=Math.ceil((last?last.getBoundingClientRect().bottom+parseFloat(w.getComputedStyle(last).marginBottom):0)+w.scrollY+parseFloat(cs.paddingBottom)+parseFloat(cs.marginBottom))+extra,max=(w.screen?.availHeight||want)-Math.max(0,(w.screenY||0)-(w.screen?.availTop||0));const h=Math.min(want,max);if(Math.abs(h-w.outerHeight)>2)w.resizeTo(w.outerWidth,h);}catch{}}
    function render(){
      if(w.closed){release();return;}
      const live=typeof liveMode!=='undefined'&&liveMode;
      title.textContent=$('#title').textContent;artist.textContent=$('#artist').textContent;
      position.textContent=$('#position').textContent;status.textContent=$('#status').textContent;
      play.textContent=active()?'Pause':'Play';play.setAttribute('aria-label',play.textContent);
      previous.disabled=next.disabled=live||!album;
      const art=$('#artwork');let src='';
      if(!art.hidden){try{const u=new URL(art.src,location.href);if(u.origin===location.origin&&(/^\/echo\/artwork\/[A-Za-z0-9_./-]+\.png$/.test(u.pathname)||LISTENER_ART.test(u.pathname+u.search)||u.pathname==='/echo/audio.php'&&u.searchParams.get('station')==='radio'&&u.searchParams.get('kind')==='art'))src=u.href;}catch{}}
      if(lastArt!==src){lastArt=src;if(src)image.src=src;else image.removeAttribute('src');}
      image.hidden=live||!src;image.alt=art.alt;fallback.hidden=live||!!src;fallback.textContent=$('#art-fallback').textContent;
      life.hidden=!live;if(live)window.EchoLife?.attach(life);else window.EchoLife?.detach(life);
      const finite=!live&&Number.isFinite(audio.duration)&&audio.duration>0;
      timeline.hidden=live;seek.disabled=!finite;seek.max=finite?String(audio.duration):'1';seek.value=finite?String(audio.currentTime):'0';
      let buffered=0;try{if(audio.buffered.length)buffered=audio.buffered.end(audio.buffered.length-1);}catch{}
      progress.textContent=finite?`${time(audio.currentTime)} / ${time(audio.duration)} · buffered ${time(buffered)}`:'Waiting for track duration';
      volume.value=String(audio.volume);mute.textContent=audio.muted?'Unmute':'Mute';mute.setAttribute('aria-pressed',String(audio.muted));
      // Resolve System in the owner window; no inline styles or weaker CSP.
      d.documentElement.dataset.theme=getComputedStyle(document.documentElement).colorScheme==='dark'?'dark':'light';
      const layout=live+'|'+title.textContent+'|'+artist.textContent;if(layout!==lastFit){lastFit=layout;w.requestAnimationFrame(()=>w.requestAnimationFrame(fit));}
    }
    const events=['play','pause','ended','timeupdate','durationchange','loadedmetadata','progress','volumechange','waiting','playing','error','emptied'];
    events.forEach(e=>audio.addEventListener(e,render));
    const observer=new MutationObserver(render);observer.observe(shell,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['src','hidden','disabled']});
    const themeObserver=new MutationObserver(render);themeObserver.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
    const system=window.matchMedia('(prefers-color-scheme: dark)');system.addEventListener('change',render);
    const timer=setInterval(()=>{if(w.closed)release();},500);
    const gone=()=>{if(popup===w)release();};w.addEventListener('pagehide',gone,{once:true});
    dispose=()=>{window.EchoLife?.detach(life);events.forEach(e=>audio.removeEventListener(e,render));observer.disconnect();themeObserver.disconnect();system.removeEventListener('change',render);clearInterval(timer);w.removeEventListener('pagehide',gone);};
    button.setAttribute('aria-expanded','true');button.textContent='↗ Focus pop out player';render();play.focus();
  }
  // Live mode adds the Life board; start tall enough that fit() rarely has to grow it.
  const liveHeight=()=>typeof liveMode!=='undefined'&&liveMode?Math.min(720,screen.availHeight||720):480;
  button.addEventListener('click',async()=>{
    if(popup&&!popup.closed){popup.focus();return;}if(opening)return;opening=true;
    try{
      if(!useFallback&&window.isSecureContext&&window.documentPictureInPicture?.requestWindow){
        try{const w=await window.documentPictureInPicture.requestWindow({width:360,height:liveHeight()});mount(w,'PICTURE-IN-PICTURE');}
        catch{close();useFallback=true;help.textContent='Picture-in-Picture is unavailable. Click Pop out player again to open a separate miniwindow. Keep the Echo tab open.';}
      }else{
        const w=window.open('about:blank','echo-player','popup=yes,width=360,height='+liveHeight()+',resizable=yes,scrollbars=yes');
        if(!w){help.textContent='Miniwindow blocked. Allow popups for this site, then click Pop out player again. Keep the Echo tab open.';return;}
        mount(w,'MINIWINDOW');
      }
    }catch{close();help.textContent='The player window could not open. Try again; playback in this tab is unchanged.';}
    finally{opening=false;}
  });
  window.addEventListener('pagehide',close);
});
{const nav=$('nav[aria-label="Primary"]');if(typeof nav?.querySelector==='function'&&!nav.querySelector('a[href="/echo/login/"]')){const a=document.createElement('a');a.href='/echo/login/';a.textContent='Account';nav.append(' ',a);}}
markNav();
