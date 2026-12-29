// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Listener pages: My Echo, playlists, own songs and the opt-in Listeners list. Talks to
   /echo/listener.php, which answers 404 when the server has no accounts; then nothing is added here.
   Names and titles come from other people, so everything is built as text nodes, never as HTML. */
'use strict';
window.EchoListener=(()=>{
const API='/echo/listener.php',ME='/echo/me/',PEOPLE='/echo/listeners/',LISTED=ME+'?view=list',ID=/^[0-9a-f]{32}$/;
let me=null,loading=null,generation=0,toast=null;
const lists=new Map(); // what a Play button in one of these pages plays from

/* DOM and server helpers */
function h(tag,props={},...kids){
  const n=document.createElement(tag);
  for(const [k,v] of Object.entries(props)){if(v===undefined||v===null||v===false)continue;if(k.startsWith('on'))n.addEventListener(k.slice(2),v);else if(k==='text')n.textContent=v;else n.setAttribute(k,v===true?'':String(v));}
  n.append(...kids.flat(9).filter(k=>k!==null&&k!==undefined&&k!==false));return n;
}
const button=(text,onclick,props={})=>h('button',{type:'button',onclick,'data-key':props['aria-label']||text,...props},text);
const plural=(n,word)=>`${n} ${word}${n===1?'':'s'}`,clock=s=>time(Math.round(s||0)),artUrl=a=>a?API+'?art='+a:null;
function note(text){
  if(!toast){toast=h('p',{class:'listener-note',role:'status',hidden:true});document.body.append(toast);}
  toast.textContent=text;toast.hidden=!text;clearTimeout(note.timer);if(text)note.timer=setTimeout(()=>{toast.hidden=true;},8000);
}
const ERRORS={name:'Use at least two letters or numbers, up to 24 characters.','account-name':'Pick a name that is not your sign-in name.',taken:'Another listener has that name, or one very like it.',blocked:'The host has turned off listing for this account.',
  limit:'You have reached the limit. Remove something first.','not-listed':'First let other listeners see your page.','share-off':'The host has not turned on sharing for songs and artwork.',refused:'The host did not approve this, so it cannot be shared.','own-songs':'An album holds only songs you added yourself.',
  'uploads-off':'The host has not turned on adding songs.',size:'That file is too large.',audio:'Echo could not read that as a song. Use an MP3, M4A, WAV or FLAC file.',image:'Echo could not read that picture. Use a JPEG, PNG or WebP file.',busy:'Echo is busy with another file. Try again in a minute.',length:'That song is too long. The limit is one hour.',
  own:'Tick the box to confirm you have the right to use it.',changed:'It changed after you opened this page. Look again before you decide.',title:'Give it a title of up to 80 characters.',song:'That song is no longer available.'};
const explain=e=>ERRORS[e]||'That did not work. Check your connection and try again.';
async function get(action,id){
  const r=await fetch(API+'?'+new URLSearchParams(id?{action,id}:{action}),{credentials:'same-origin',cache:'no-store'});
  if(signIn(r))return new Promise(()=>{});return r.ok?r.json():null;
}
async function send(action,body,done=''){
  let r,d={};
  try{r=await fetch(API+'?action='+action,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-Echo-CSRF':me.csrf||''},body:JSON.stringify(body)});if(signIn(r))return null;d=await r.json();}catch{}
  if(!r?.ok){note(explain(d.error));return null;}
  if(done)note(done);return d;
}
/* XMLHttpRequest, because fetch cannot report how much of a large song has been sent. */
function sendFile(action,file,fields,progress=()=>{}){return new Promise(resolve=>{
  const x=new XMLHttpRequest(),form=new FormData();for(const [k,v] of Object.entries(fields))form.append(k,v);form.append('file',file);
  x.open('POST',API+'?action='+action);x.responseType='json';x.setRequestHeader('X-Echo-CSRF',me.csrf||'');
  x.upload.onprogress=e=>{if(e.lengthComputable)progress(e.loaded/e.total);};
  x.onloadend=()=>{if(x.status===200)resolve(x.response||{});else{if(!signIn({status:x.status}))note(x.status===413?ERRORS.size:explain(x.response?.error));resolve(null);}};
  x.send(form);
});}
async function load(){loading=get('me').catch(()=>null);const d=await loading;if(d)me=d;return d;}
const catalog=async()=>{for(let i=0;!library&&i<50;i++)await new Promise(r=>setTimeout(r,100));return library;};

/* Rows use the page's own Play icons where it has them; the hidden word is what player.js swaps. */
function playButton(ref,list,title){
  const icons=[$('#play .icon-play'),$('#play .icon-pause')].filter(Boolean).map(i=>i.cloneNode(true));
  return h('button',{type:'button',class:'track-play','data-album':ref.album,'data-play':ref.track,'data-list':list,'aria-label':`Play ${title}`},icons,icons.length?h('span',{class:'label'},'Play'):'Play');
}
/* Songs. A ref names a catalog song, or a listener's own song with its title included. */
function track(ref,url){
  if(ref.album==='uploads')return {id:ref.track,from:'uploads',title:ref.title,artist:ref.by==='You'?me.profile.name||'You':ref.by,duration:ref.duration,url,cards:[],art:artUrl(ref.art)};
  const a=library?.albums.find(a=>a.id===ref.album),t=a?.tracks.find(t=>t.id===ref.track);
  return t?{...t,from:a.id,albumTitle:a.title,cover:a.cover}:null;
}
function register(key,title,refs,url,art=null){const tracks=refs.map(r=>track(r,url)).filter(Boolean);lists.set(key,{id:key,title,url,art:artUrl(art),cover:null,tracks});return tracks;}
const isFavorite=ref=>me.favorites.some(f=>f.album===ref.album&&f.track===ref.track);
async function favorite(ref,title){const on=!isFavorite(ref);if(await send('favorite',{album:ref.album,track:ref.track,on},on?`Added “${title}” to favorites.`:`Removed “${title}” from favorites.`)){await load();refresh();}}
function heart(ref,title){
  const on=isFavorite(ref);
  return button(on?'♥\uFE0E':'♡\uFE0E',()=>favorite(ref,title),
    {class:'tool heart',title:'Favorite','aria-label':`Favorite ${title}`,'aria-pressed':String(on)});
}
const adder=(ref,title)=>button('+',()=>choose(ref,title),{class:'tool',title:'Add to a playlist','aria-label':`Add ${title} to a playlist`});
function choose(ref,title){
  const box=h('dialog',{class:'listener-dialog','aria-label':`Add ${title} to a playlist`}),close=()=>{box.close();box.remove();};
  const add=async(id,name)=>{if(await send('playlist-add',{id,album:ref.album,track:ref.track},`Added “${title}” to ${name}.`)){await load();refresh();}close();};
  const input=h('input',{maxlength:80,required:true,'aria-label':'New playlist name',placeholder:'New playlist name'});
  const mine=ref.album==='uploads'&&me.uploads.some(u=>u.id===ref.track);
  box.append(h('h2',{text:'Add to a playlist'}),h('p',{class:'muted',text:title}),
    h('div',{class:'choices'},button(isFavorite(ref)?'Remove from favorites':'Add to favorites',()=>{close();favorite(ref,title);})),
    h('div',{class:'choices'},me.playlists.filter(p=>p.kind==='playlist'||mine).map(p=>button(p.title,()=>add(p.id,p.title)))),
    h('form',{class:'inline',onsubmit:async e=>{e.preventDefault();const name=input.value.trim();const d=name&&await send('playlist-create',{title:name,kind:'playlist'});if(d)add(d.id,name);}},input,h('button',{class:'primary'},'Create and add')),
    button('Cancel',close));
  box.addEventListener('close',()=>box.remove());document.body.append(box);box.showModal();
}
const thumb=(src,alt='')=>src?h('img',{class:'thumb',src,alt,width:56,height:56,loading:'lazy'}):h('span',{class:'thumb blank','aria-hidden':'true'},'echo');
function songs(key,title,refs,{url=location.pathname+location.search,art=null,actions,sub}={}){
  register(key,title,refs,url,art);
  return h('ol',{class:'rows'},refs.map(ref=>{const t=track(ref,url);if(!t)return null;
    return h('li',{'data-album':ref.album,'data-track':ref.track},thumb(t.art||t.cover?.src640||t.cover?.src),
      h('div',{class:'row-text'},ref.album==='uploads'?h('b',{text:t.title}):h('a',{href:t.url,text:t.title}),h('span',{class:'muted',text:[sub?.(ref),t.artist,clock(t.duration)].filter(Boolean).join(' · ')})),
      h('div',{class:'tools'},playButton(ref,key,t.title),heart(ref,t.title),adder(ref,t.title),actions?.(ref,t)));}));
}
const section=(title,...kids)=>h('section',{class:'listener-section'},h('h2',{text:title}),kids);
const muted=text=>h('p',{class:'muted',text});
const listRows=(items,base)=>h('ol',{class:'rows'},items.map(p=>h('li',{},thumb(artUrl(p.art)),h('div',{class:'row-text'},h('a',{href:base+'?p='+p.id,text:p.title}),h('span',{class:'muted',text:[p.kind==='album'?'Album':'Playlist',plural(p.count,'song'),p.shared===undefined?'':p.shared?'Shared':'Only you'].filter(Boolean).join(' · ')})))));
const STATE={private:'Only you',waiting:'Waiting for the host to approve',shared:'Shared',refused:'Not approved by the host'};

/* Artwork picker for a song, album or playlist */
function artwork(kind,item){
  if(!me.features.uploads)return null;
  const label=item.art?'Change artwork':'Add artwork',input=h('input',{type:'file',accept:'image/jpeg,image/png,image/webp',class:'visually-hidden','aria-label':`${label} for ${item.title}`,'data-key':'art '+item.id});
  input.addEventListener('change',async()=>{
    const f=input.files[0];if(!f)return;
    if(!confirm('Do you have the right to use this picture? Echo crops it to a square and removes hidden details such as location.')){input.value='';return;}
    note('Sending artwork…');if(await sendFile('art',f,{for:kind,id:item.id,own:'yes'})){note('Artwork saved.');await load();refresh();}input.value='';
  });
  return h('div',{class:'art-edit'},thumb(artUrl(item.art),item.art?`Artwork for ${item.title}`:''),h('label',{class:'file-button'},label,input),
    item.art&&button('Remove artwork',async()=>{if(await send('art-remove',{for:kind,id:item.id},'Artwork removed.')){await load();refresh();}},{'aria-label':`Remove artwork from ${item.title}`}),
    item.art&&item.artState!=='private'&&h('span',{class:'muted',text:'Artwork: '+STATE[item.artState]}));
}
function rename(action,item){
  const input=h('input',{value:item.title,maxlength:80,required:true,'aria-label':`Title of ${item.title}`});
  return h('form',{class:'inline',onsubmit:async e=>{e.preventDefault();if(await send(action,{id:item.id,title:input.value.trim()},'Title saved.')){await load();refresh();}}},input,h('button',{},'Save title'));
}
const back=(href,text)=>h('p',{class:'back'},h('a',{href},'← '+text));

/* My Echo */
function privacy(){
  const p=me.profile;if(p.blocked)return h('div',{class:'callout'},h('h2',{text:'Private'}),muted('Only you can see this page. The host has turned off listing for this account.'));
  if(!p.listed)return h('div',{class:'callout split'},h('div',{},h('h2',{text:'Private'}),muted('Only you can see this page.')),h('a',{class:'button',href:LISTED},'Let other listeners see it'));
  return h('div',{class:'callout split'},h('div',{},h('h2',{text:'Listed as '+p.name}),muted(`Signed-in listeners can see your listener name${p.favorites?', your favorites':''}${p.records?', how many records you own':''} and anything you share.`)),
    h('div',{class:'actions'},h('a',{class:'button',href:PEOPLE+'?l='+p.id},'See what they see'),h('a',{class:'button',href:LISTED},'Change'),
      button('Make private',async()=>{if(!confirm('Make your page private? Everything you share stops being shared, and old links stop working.'))return;if(await send('unlist-page',{},'Your page is private.')){await load();refresh();}})));
}
function review(){
  if(!me.review)return null;const items=me.review;
  const decide=(x,approve)=>send('host-review',{kind:x.kind,id:x.id,approve,title:x.title,...(x.art?{art:x.art}:{})},approve?'Approved.':'Refused.').then(async()=>{await load();refresh();});
  register('review','Waiting for approval',items.filter(x=>x.kind==='song').map(x=>({album:'uploads',track:x.id,title:x.title,by:x.by,duration:x.duration})),ME);
  return section('Waiting for your approval',muted(items.length?'You are a host. Listen or look before you approve.':'Nothing is waiting.'),h('ol',{class:'rows'},items.map(x=>h('li',{},x.art?h('a',{href:artUrl(x.art),target:'_blank',rel:'noopener'},thumb(artUrl(x.art),`Artwork for ${x.title}`)):thumb(null),
    h('div',{class:'row-text'},h('b',{text:x.title}),h('span',{class:'muted'},x.kind==='song'?'Song':'Artwork',' from ',h('a',{href:PEOPLE+'?l='+x.page,text:x.by}))),
    h('div',{class:'tools'},x.kind==='song'&&playButton({album:'uploads',track:x.id},'review',x.title),
      button('Approve',()=>decide(x,true),{'aria-label':`Approve ${x.kind==='song'?'song':'artwork'} ${x.title}`}),button('Refuse',()=>decide(x,false),{'aria-label':`Refuse ${x.kind==='song'?'song':'artwork'} ${x.title}`}))))));
}
function resume(){
  const r=me.resume,t=r&&track(r,ME);if(!t)return null;if(r.album==='uploads')register('resume','Keep listening',[r],ME);
  const src=t.art||t.cover?.src640||t.cover?.src;
  return section('Keep listening',h('div',{class:'resume'},src&&h('img',{class:'cover',src,alt:''}),h('div',{},h('h3',{text:t.title}),muted([t.artist,r.position>0?`You stopped at ${clock(r.position)} of ${clock(t.duration)}`:clock(t.duration)].join(' · ')),
    h('button',{type:'button',class:'primary','data-album':r.album,'data-play':r.track,'data-at':r.position,'data-list':r.album==='uploads'?'resume':null,'aria-label':`Play ${t.title}`},'Play'))));
}
function myMusic(){
  const f=me.features;if(!f.uploads&&!me.uploads.length)return null;
  register('mine','My music',me.uploads.map(u=>({album:'uploads',track:u.id,title:u.title,by:'You',duration:u.duration,art:u.art})),ME);
  return section('My music',h('p',{},h('a',{class:'button',href:ME+'?view=add'},'Add a song')),muted(me.uploads.length?'Only you can hear these until you share them and the host approves.':'Songs you add show up here. Only you can hear them until you share.'),
    h('ol',{class:'rows'},me.uploads.map(u=>{const ref={album:'uploads',track:u.id};return h('li',{'data-album':'uploads','data-track':u.id},thumb(artUrl(u.art)),
      h('div',{class:'row-text'},h('b',{text:u.title}),h('span',{class:'muted',text:`${clock(u.duration)} · ${STATE[u.state]}`})),
      h('div',{class:'tools'},playButton(ref,'mine',u.title),heart(ref,u.title),adder(ref,u.title)),
      h('details',{'data-open':'song '+u.id},h('summary',{'data-key':'song '+u.id,text:'Edit or share'}),artwork('song',u),rename('song-rename',u),
        h('div',{class:'actions'},f.share&&u.state!=='refused'&&(me.profile.listed?button(u.state==='private'?'Share with listeners':'Stop sharing',async()=>{if(await send('song-share',{id:u.id,on:u.state==='private'},u.state==='private'?'Sent to the host for approval.':'No longer shared.')){await load();refresh();}},{'data-key':'share '+u.id}):h('a',{href:LISTED},'To share, first let other listeners see your page')),
          button('Delete song',async()=>{if(!confirm(`Delete “${u.title}”? It is also removed from playlists.`))return;if(await send('song-delete',{id:u.id},'Song deleted.')){await load();refresh();}},{'aria-label':`Delete ${u.title}`}))));})));
}
function playlists(){
  const input=h('input',{maxlength:80,required:true,'aria-label':'Name',placeholder:'Name'}),kind=h('select',{'aria-label':'Kind'},h('option',{value:'playlist'},'Playlist'),me.features.uploads&&h('option',{value:'album'},'Album of my own songs'));
  return section('Playlists',me.playlists.length?listRows(me.playlists,ME):muted('No playlists yet. Name one here, then press + beside any song to add it.'),
    h('form',{class:'inline',onsubmit:async e=>{e.preventDefault();const title=input.value.trim();const d=title&&await send('playlist-create',{title,kind:kind.value},'Created.');if(d){await load();go(ME+'?p='+d.id);}}},input,me.features.uploads?kind:null,h('button',{},'Create')));
}
function myEcho(){
  const p=me.profile;
  return ['My Echo',[privacy(),review(),resume(),
    section('Favorites',me.favorites.length?songs('favorites','Favorites',me.favorites,{url:ME}):muted('No favorites yet. Press the heart beside any song to keep it here.')),
    playlists(),myMusic(),
    section('Recently played',muted(p.keepHistory?'Only ever shown to you.':'Off. Echo is not keeping what you play or where you stopped.'),p.keepHistory&&me.history.length?songs('history','Recently played',me.history,{url:ME}):null,
      h('div',{class:'actions'},p.keepHistory&&me.history.length?button('Clear',async()=>{if(await send('history',{},'Cleared.')){await load();refresh();}}):null,button(p.keepHistory?'Turn off':'Turn on',async()=>{if(await send('history',{on:!p.keepHistory},p.keepHistory?'Turned off and cleared.':'Turned on.')){await load();refresh();}},{'data-key':'history','aria-label':p.keepHistory?'Turn off recently played':'Turn on recently played'}))),
    me.records.length?section('My records',h('ul',{},me.records.map(r=>h('li',{text:r}))),muted('These names are only shown to you.')):null,
    section('Account',h('p',{},'Sign-in name: ',h('b',{text:me.account})),h('p',{},h('a',{href:'/echo/login/'},'Password and signed-in devices →')))]];
}
function listForm(){
  const p=me.profile;if(p.blocked)return myEcho();
  const name=h('input',{id:'listener-name',maxlength:24,required:true,autocomplete:'off',value:p.name||'','aria-describedby':'listener-name-help'});
  const check=(text,help,on)=>{const box=h('input',{type:'checkbox'});box.checked=on;return [box,h('label',{class:'check'},box,h('span',{},h('b',{text}),h('br'),h('span',{class:'muted',text:help})))];};
  const [fav,favLabel]=check('Favorites','The songs you have hearted.',p.favorites),[rec,recLabel]=check('My records','How many records you own, without their names.',p.records);
  return ['Let other listeners see it',[back(ME,'My Echo'),muted('You choose what goes on your listed page. Only people signed in to Echo can see it, and you can make it private again at any time.'),
    h('form',{class:'listener-form',onsubmit:async e=>{e.preventDefault();if(await send('list-page',{name:name.value.trim(),favorites:fav.checked,records:rec.checked},p.listed?'Saved.':'Your page is listed.')){await load();go(ME);}}},
      h('div',{},h('label',{for:'listener-name'},h('b',{text:'Listener name'})),h('p',{id:'listener-name-help',class:'muted',text:'Pick one that is not your real name or your sign-in name.'}),name),
      h('fieldset',{},h('legend',{},h('b',{text:'Also show'})),favLabel,recLabel),
      h('div',{},h('b',{text:'Never shown to anyone else'}),muted('Recently played, where you stopped, when you were last here, your sign-in name, your devices, your record names, and any song, playlist or artwork you have not shared.')),
      h('div',{class:'actions'},h('button',{class:'primary'},p.listed?'Save changes':'List my page'),h('a',{class:'button',href:ME},p.listed?'Cancel':'Keep it private')))]];
}
function addForm(){
  const f=me.features;if(!f.uploads)return ['Add a song',[back(ME,'My Echo'),muted(ERRORS['uploads-off'])]];
  const file=h('input',{id:'song-file',type:'file',required:true,accept:'.mp3,.m4a,.wav,.flac,audio/*','aria-describedby':'song-file-help'}),title=h('input',{id:'song-title',maxlength:80,required:true,autocomplete:'off'}),own=h('input',{type:'checkbox',required:true}),
    art=h('input',{id:'song-art',type:'file',accept:'image/jpeg,image/png,image/webp'}),bar=h('progress',{max:1,value:0,hidden:true,'aria-label':'Sending song'}),submit=h('button',{class:'primary'},'Add song');
  file.addEventListener('change',()=>{const n=file.files[0]?.name;if(n&&!title.value.trim())title.value=n.replace(/\.[^.]+$/,'').slice(0,80);});
  return ['Add a song',[back(ME,'My Echo'),muted('New songs are private. Only you can hear them until you choose to share.'),
    h('form',{class:'listener-form',onsubmit:async e=>{
      e.preventDefault();const form=e.currentTarget,song=file.files[0];if(song.size>f.maxMb*1e6){note(ERRORS.size);return;}
      submit.disabled=true;bar.hidden=false;note('Sending song…');
      const d=await sendFile('upload',song,{title:title.value.trim(),own:'yes'},p=>{bar.value=p;if(p===1){bar.removeAttribute('value');note('Making the Echo copy. This can take a minute.');}});
      if(d&&art.files[0])await sendFile('art',art.files[0],{for:'song',id:d.id,own:'yes'})&&note('Song and artwork added.');else if(d)note('Song added.');
      submit.disabled=false;bar.hidden=true;if(d){await load();if(form.isConnected)go(ME);else refresh();}
    }},h('div',{class:'callout'},h('label',{for:'song-file'},h('b',{text:'Song file'})),h('p',{id:'song-file-help',class:'muted',text:`MP3, M4A, WAV or FLAC, up to ${f.maxMb} MB and one hour.`}),file),
      h('div',{},h('label',{for:'song-title'},h('b',{text:'Song title'})),title),
      h('div',{},h('label',{for:'song-art'},h('b',{text:'Artwork (optional)'})),muted('JPEG, PNG or WebP. Echo crops it to a square and shows it in the player.'),art),
      h('label',{class:'check'},own,h('span',{},h('b',{text:'I made this, or I have permission to use it'}),h('br'),h('span',{class:'muted',text:'This covers the song and its artwork.'}))),
      muted('Echo makes a 64 kbps mono copy like the rest of the catalog, removes hidden file details such as location, then deletes the file you sent.'),bar,
      h('div',{class:'actions'},submit,h('a',{class:'button',href:ME},'Cancel')))]];
}
async function shareLink(p){
  const url=location.origin+PEOPLE+'?p='+p.id;
  try{if(navigator.share&&matchMedia('(pointer:coarse)').matches){await navigator.share({title:p.title,url});return;}await navigator.clipboard.writeText(url);note('Link copied. It works for people signed in to Echo.');}
  catch(e){if(e?.name!=='AbortError')window.prompt('Copy this link:',url);}
}
async function playlistPage(id,base){
  const p=ID.test(id)?await get('playlist',id):null;
  if(!p)return ['Not here',[back(base,base===ME?'My Echo':'Listeners'),muted('This playlist is private or no longer exists.')]];
  const key='p:'+p.id,url=base+'?p='+p.id,album=p.kind==='album',own=p.mine,act=(action,body)=>async()=>{if(await send(action,{id:p.id,...body})){await load();refresh();}};
  const waiting=ref=>{const u=own&&p.shared&&ref.album==='uploads'&&me.uploads.find(u=>u.id===ref.track);return u&&u.state!=='shared'?STATE[u.state]:'';};
  const rows=songs(key,p.title,p.items,{url,art:p.art,sub:waiting,actions:own?(ref,t)=>{const i=p.items.indexOf(ref);return [button('↑',act('playlist-move',{item:ref.item,up:true}),{class:'tool',title:'Move up','aria-label':`Move ${t.title} up`,disabled:i===0}),button('↓',act('playlist-move',{item:ref.item,up:false}),{class:'tool',title:'Move down','aria-label':`Move ${t.title} down`,disabled:i===p.items.length-1}),button('Remove',act('playlist-remove',{item:ref.item}),{'aria-label':`Remove ${t.title}`})];}:null});
  const first=lists.get(key).tracks[0],total=p.items.reduce((n,r)=>n+(track(r,url)?.duration||0),0);
  return [p.title,[back(own?ME:PEOPLE+'?l='+p.page,own?'My Echo':p.by),
    h('div',{class:'resume'},p.art&&h('img',{class:'cover',src:artUrl(p.art),alt:`Artwork for ${p.title}`}),h('div',{},muted([album?'Album':'Playlist',own?'':'by '+p.by,plural(p.count,'song'),clock(total)].filter(Boolean).join(' · ')),
      h('div',{class:'actions'},first&&h('button',{type:'button',class:'primary','data-album':first.from,'data-play':first.id,'data-list':key},album?'Play album':'Play playlist'),own&&p.shared&&button('Copy link',()=>shareLink(p))))),
    own&&h('div',{class:'callout split'},h('div',{},h('h2',{text:p.shared?'Shared':'Only you'}),muted(p.shared?'Signed-in listeners can play this from your page or with a link. Your own songs appear once the host approves them.':'Share it to put it on your listed page and get a link.')),
      me.profile.listed?button(p.shared?'Stop sharing':'Share with listeners',async()=>{if(await send('playlist-share',{id:p.id,on:!p.shared},p.shared?'No longer shared.':'Shared.')){await load();refresh();}},{'data-key':'share'}):h('a',{class:'button',href:LISTED},'First let other listeners see your page')),
    p.items.length?rows:muted(own?(album?'Empty. Press + beside a song in My music to add it.':'Empty. Press + beside any song in the library to add it.'):'No songs to play here yet.'),
    own&&section('Edit',artwork('playlist',p),rename('playlist-rename',p),h('div',{class:'actions'},button(album?'Delete album':'Delete playlist',async()=>{if(!confirm(`Delete “${p.title}”? The songs themselves stay.`))return;if(await send('playlist-delete',{id:p.id},'Deleted.')){await load();go(ME);}})))]];
}

/* Listeners */
async function people(){
  const d=await get('listeners');if(!d)return ['Listeners',[muted('The list could not load. Reload to try again.')]];
  return ['Listeners',[muted('People who chose to be listed. You can look around without being listed yourself.'),
    !me.profile.listed&&!me.profile.blocked&&h('div',{class:'callout split'},h('p',{text:'Your page is private, so you are not on this list.'}),h('a',{class:'button',href:LISTED},'Get listed')),
    d.listeners.length?h('ul',{class:'people'},d.listeners.map(p=>h('li',{},h('a',{href:PEOPLE+'?l='+p.id,text:p.name+(p.id===d.you&&me.profile.listed?' (you)':'')}),h('span',{class:'muted',text:[p.favorites&&plural(p.favorites,'favorite'),p.playlists&&plural(p.playlists,'playlist'),p.songs&&plural(p.songs,'song')+' of their own',p.records&&plural(p.records,'record')].filter(Boolean).join(' · ')||'Shares a name only'})))):muted('Nobody is listed yet.'),
    contact(d.contact)]];
}
const contact=c=>c?h('p',{class:'muted'},'If something here uses your work without permission, write to ',/^[^\s@]+@[^\s@]+$/.test(c)?h('a',{href:'mailto:'+c,text:c}):c,'.'):null;
async function person(id){
  const p=ID.test(id)?await get('listener',id):null;if(!p)return ['Not here',[back(PEOPLE,'Listeners'),muted('This page is private or no longer exists.')]];
  const url=PEOPLE+'?l='+p.id,host=p.host&&!p.you;
  return [p.name,[back(PEOPLE,'Listeners'),p.you&&h('p',{class:'callout',text:'This is your page as other listeners see it.'}),
    p.records?muted(`Owns ${plural(p.records,'record')}.`):null,
    p.playlists.length?section('Playlists',listRows(p.playlists,PEOPLE)):null,
    p.songs.length?section('Their music',songs('songs:'+p.id,p.name,p.songs,{url,actions:host?(ref,t)=>button('Take down',async()=>{if(confirm(`Take down “${t.title}”? Only its owner will be able to hear it.`)&&await send('host-remove-song',{id:ref.track},'Taken down.'))refresh();},{'aria-label':`Take down ${t.title}`}):null})):null,
    p.favorites.length?section('Favorites',songs('fav:'+p.id,p.name+' / Favorites',p.favorites,{url})):null,
    !p.records&&!p.playlists.length&&!p.songs.length&&!p.favorites.length?muted('This listener only shares a name.'):null,contact(p.contact),
    host&&h('p',{},button('Remove this page from the list',async()=>{if(confirm(`Remove ${p.name} from the list? They will not be able to list their page again.`)&&await send('host-unlist',{id:p.id},'Removed from the list.'))go(PEOPLE);}))]];
}

/* Rendering */
const go=url=>navigate(url,true);
async function render(){
  const root=$('[data-listener]');if(!root)return;const gen=++generation;
  if(!me)await(loading||load());await catalog();if(gen!==generation||!root.isConnected)return;
  if(!me){root.replaceChildren(muted('These pages need an Echo with separate listener accounts. This one uses a shared login, or could not be reached.'));return;}
  const q=new URLSearchParams(location.search),mine=root.dataset.listener==='me';let view;
  try{view=await(q.has('p')?playlistPage(q.get('p'),mine?ME:PEOPLE):mine?q.get('view')==='list'?listForm():q.get('view')==='add'?addForm():myEcho():q.has('l')?person(q.get('l')):people());}
  catch{view=['Could not load',[muted('Check your connection and reload.')]];}
  if(gen!==generation||!root.isConnected)return;
  const focus=root.contains(document.activeElement)?document.activeElement.dataset.key:null,open=[...root.querySelectorAll('details[open]')].map(d=>d.dataset.open);
  $('#listener-title').textContent=view[0];document.title=view[0]+' | Echo';
  root.replaceChildren(...view[1].flat(9).filter(Boolean));
  root.querySelectorAll('details').forEach(d=>{d.open=open.includes(d.dataset.open);});
  if(focus)[...root.querySelectorAll('[data-key]')].find(n=>n.dataset.key===focus)?.focus({preventScroll:true});
  highlight();
}
/* Hearts and + on the catalog's own pages */
function decorate(){
  if(!me)return;
  document.querySelectorAll('.tracks li[data-track]').forEach(li=>{const ref={album:li.dataset.album,track:li.dataset.track},title=li.querySelector('a').textContent,old=li.querySelector('.tools'),focus=old?.contains(document.activeElement)?document.activeElement.dataset.key:null;
    const box=h('div',{class:'tools'},heart(ref,title),adder(ref,title));li.classList.add('has-tools');if(old)old.replaceWith(box);else li.insertBefore(box,li.lastElementChild);if(focus)[...box.children].find(b=>b.dataset.key===focus)?.focus();});
  const play=$('.song [data-play]');
  if(play){const ref={album:play.dataset.album,track:play.dataset.play},title=$('.song h1').textContent,old=$('.song .tools'),focus=old?.contains(document.activeElement)?document.activeElement.dataset.key:null,box=h('div',{class:'tools'},heart(ref,title),adder(ref,title));if(old)old.replaceWith(box);else play.after(box);if(focus)[...box.children].find(b=>b.dataset.key===focus)?.focus();}
}
function refresh(){decorate();render();}
function sync(){render();decorate();}

/* What was played, for this listener only. The server keeps nothing when that is turned off. */
let started=null,saved=0;
function report(first,leaving=false){
  if(!me?.profile.keepHistory||isLive()||current<0||!album)return;
  const t=album.tracks[current],d=audio.duration,at=audio.currentTime||0;saved=Date.now();
  fetch(API+'?action=played',{method:'POST',credentials:'same-origin',keepalive:leaving,headers:{'Content-Type':'application/json','X-Echo-CSRF':me.csrf||''},body:JSON.stringify({album:t.from||album.id,track:t.id,position:Number.isFinite(d)&&d-at<10?0:Math.round(at*10)/10,started:first})}).catch(()=>{});
}
audio.addEventListener('playing',()=>{if(isLive()||current<0)return;const t=album.tracks[current];if(started===t)return;started=t;report(true);});
audio.addEventListener('timeupdate',()=>{if(started&&!audio.paused&&Date.now()-saved>30000)report(false);});
audio.addEventListener('pause',()=>{if(started&&started===album?.tracks[current])report(false);});
window.addEventListener('pagehide',()=>{if(started&&!audio.paused&&started===album?.tracks[current])report(false,true);});

load().then(d=>{
  if(d){const nav=$('nav[aria-label="Primary"]'),account=nav.querySelector('a[href="/echo/login/"]');for(const [href,text] of [[PEOPLE,'Listeners'],[ME,'My Echo']])if(!nav.querySelector(`a[href="${href}"]`)){nav.insertBefore(h('a',{href},text),account);nav.insertBefore(document.createTextNode(' '),account);}markNav();}
  sync();
});
return {sync,queue:b=>lists.get(b.dataset.list)||null};
})();
