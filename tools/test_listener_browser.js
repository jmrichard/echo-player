// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Two real browsers signed in as different listeners, against the real PHP endpoints on loopback.
   Needs php (GD, pdo_sqlite), ffmpeg and Playwright: node tools/test_listener_browser.js [screenshot-dir] */
'use strict';
const {chromium}=require('playwright'),fs=require('fs'),os=require('os'),path=require('path'),assert=require('assert'),{execFileSync,spawn}=require('child_process');
const root=path.dirname(__dirname),dir=fs.mkdtempSync(path.join(os.tmpdir(),'echo-lb-')),shots=process.argv[2],port=8770,base=`http://localhost:${port}`,password='a long enough password';
const ff=(...a)=>execFileSync('ffmpeg',['-nostdin','-v','error','-y',...a]);
for(const d of ['state','audio'])fs.mkdirSync(path.join(dir,d));
for(const f of fs.readdirSync(path.join(root,'server')))fs.copyFileSync(path.join(root,'server',f),path.join(dir,f));
const manifest=JSON.parse(fs.readFileSync(path.join(root,'demo/private/manifest.json')));fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(manifest));fs.writeFileSync(path.join(dir,'signing.key'),require('crypto').randomBytes(32));
const pages=[];let hz=220;for(const a of Object.values(manifest.albums))for(const t of Object.values(a.tracks)){const f=path.join(dir,'audio',t.file);fs.mkdirSync(path.dirname(f),{recursive:true});ff('-f','lavfi','-i',`sine=${hz+=40}:duration=30`,'-b:a','64k',f);}
const config=path.join(dir,'echo.json');fs.writeFileSync(config,JSON.stringify({public_origin:base,base_path:'/echo/',private_dir:dir,auth:{mode:'session'},listeners:{uploads:true,share_uploads:true,copyright_contact:'copyright@example.org',hosts:['host']}}));
const env={...process.env,ECHO_CONFIG:config,PHP_CLI_SERVER_WORKERS:'6'};
for(const u of ['ana','ben','host'])execFileSync('php',[path.join(root,'tools/echo_users.php'),'add',u],{env,input:password+'\n'});
ff('-f','lavfi','-i','sine=660:duration=20',path.join(dir,'song.wav'));ff('-f','lavfi','-i','testsrc2=size=900x600:duration=1:rate=1','-frames:v','1',path.join(dir,'art.png'));ff('-f','lavfi','-i','color=c=0x3c4b27:size=700x700:duration=1:rate=1','-frames:v','1',path.join(dir,'album.png'));
const php=spawn('php',['-d','upload_max_filesize=100M','-d','post_max_size=101M','-S',`localhost:${port}`,path.join(root,'tools/preview_listener.php')],{env,stdio:['ignore','ignore',fs.openSync(path.join(dir,'php.log'),'w')]});
(async()=>{
  for(let i=0;i<50;i++){try{await fetch(base+'/echo/login/');break;}catch{await new Promise(r=>setTimeout(r,100));}}
  const browser=await chromium.launch({executablePath:process.env.CHROME_BIN||undefined,args:['--autoplay-policy=no-user-gesture-required']}),errors=[];
  async function listener(name,options={}){
    const ctx=await browser.newContext({viewport:{width:1240,height:900},serviceWorkers:'block',...options}),p=await ctx.newPage();ctx.setDefaultTimeout(10000);
    p.on('pageerror',e=>errors.push(name+': '+e.message));p.on('console',m=>{if(m.type()==='error'&&!/Failed to load resource/.test(m.text()))errors.push(name+': '+m.text());});p.on('dialog',d=>d.accept());
    p.go=async u=>{await p.goto(base+u);await p.waitForFunction(()=>!document.querySelector('[data-listener]')||!/^Loading/.test(document.querySelector('[data-listener]').textContent));};
    p.see=t=>p.getByText(t,{exact:false}).first().waitFor({timeout:8000});p.shot=async n=>{if(shots)await p.screenshot({path:path.join(shots,n+'.png'),fullPage:true});};
    p.press=n=>p.getByRole('button',{name:n,exact:true}).first().click();p.name_=name;pages.push(p);return p;
  }
  async function signIn(p,next='/echo/'){await p.goto(base+next);await p.waitForURL(/login/);await p.fill('#name',p.name_);await p.fill('#password',password);await p.press('Sign in');await p.waitForURL(u=>!u.pathname.includes('login'));}
  const ana=await listener('ana'),ben=await listener('ben',{viewport:{width:390,height:844},isMobile:true,hasTouch:true,colorScheme:'dark'}),host=await listener('host');
  const art=p=>p.evaluate(()=>{const a=document.querySelector('#artwork');return a.hidden?'':new URL(a.src).pathname+new URL(a.src).search;}),title=p=>p.textContent('#title');
  const plays=p=>p.waitForFunction(()=>!document.querySelector('#audio').paused&&document.querySelector('#audio').currentTime>0.2,null,{timeout:8000});

  // Catalog: hearts, + and a new playlist.
  await signIn(ana);await ana.getByRole('link',{name:'My Echo'}).waitFor();await ana.go('/echo/albums/demo-sessions/');
  await ana.press('Favorite Second Light');await ana.locator('button[aria-label="Favorite Second Light"][aria-pressed=true]').waitFor();
  await ana.press('Add Quiet Field to a playlist');await ana.getByLabel('New playlist name').fill('Late <b>night</b>');await ana.press('Create and add');await ana.see('Added “Quiet Field”');
  await ana.press('Add Opening Tone to a playlist');await ana.shot('dialog');await ana.locator('dialog').getByRole('button',{name:'Late <b>night</b>'}).click();await ana.see('Added “Opening Tone”');await ana.shot('album');
  // Playing keeps going while My Echo opens, and is remembered.
  await ana.press('Play Second Light');await plays(ana);await ana.getByRole('link',{name:'My Echo'}).click();await ana.see('Only you can see this page.');
  assert.equal(await title(ana),'Second Light');assert(await ana.evaluate(()=>!document.querySelector('#audio').paused));
  // Own song with artwork, shown in the player.
  await ana.getByRole('link',{name:'Add a song'}).click();await ana.setInputFiles('#song-file',path.join(dir,'song.wav'));assert.equal(await ana.inputValue('#song-title'),'song');await ana.fill('#song-title','Porch Take');
  await ana.setInputFiles('#song-art',path.join(dir,'art.png'));await ana.locator('.check input').check();await ana.shot('add');await ana.press('Add song');await ana.getByRole('heading',{name:'My music'}).waitFor({timeout:20000});await ana.see('Song and artwork added.');
  await ana.press('Play Porch Take');await plays(ana);await ana.waitForFunction(()=>!document.querySelector('#artwork').hidden&&document.querySelector('#artwork').src.includes('listener.php?art='));
  assert.equal(await title(ana),'Porch Take');assert.equal(await ana.textContent('.tv-card figcaption'),'SONG ARTWORK');assert.match(await ana.evaluate(()=>navigator.mediaSession.metadata.artwork[0].src),/listener\.php\?art=/);await ana.shot('me-private');
  // Playlist page: order, next song crosses from the catalog to the own song.
  await ana.press('Add Porch Take to a playlist');await ana.locator('dialog').getByRole('button',{name:'Late <b>night</b>'}).click();await ana.see('Added “Porch Take”');
  await ana.getByRole('link',{name:'Late <b>night</b>'}).click();await ana.see('Only you');await ana.press('Move Porch Take up');await ana.waitForFunction(()=>[...document.querySelectorAll('.rows .row-text>:first-child')].map(n=>n.textContent).join()==='Quiet Field,Porch Take,Opening Tone');
  await ana.press('Play playlist');await plays(ana);assert.equal(await title(ana),'Quiet Field');assert.match(await art(ana),/artwork\//);await ana.click('#next');await ana.waitForFunction(()=>document.querySelector('#title').textContent==='Porch Take');await plays(ana);assert.match(await art(ana),/listener\.php/);
  assert.match(await ana.textContent('#position'),/2 of 3/);
  // An album of own songs uses the album artwork when the song has none.
  await ana.go('/echo/me/');await ana.getByLabel('Name',{exact:true}).fill('Porch Tapes');await ana.getByLabel('Kind').selectOption('album');await ana.press('Create');await ana.see('Empty. Press + beside a song in My music');
  await ana.setInputFiles('.art-edit input',path.join(dir,'album.png'));await ana.see('Artwork saved.');const albumUrl=new URL(ana.url()).search;
  await ana.go('/echo/me/');await ana.press('Add Porch Take to a playlist');await ana.locator('dialog').getByRole('button',{name:'Porch Tapes'}).click();await ana.see('to Porch Tapes');
  await ana.getByText('Edit or share').click();await ana.press('Remove artwork from Porch Take');await ana.see('Artwork removed.');
  await ana.go('/echo/me/'+albumUrl);await ana.press('Play album');await plays(ana);await ana.waitForFunction(()=>document.querySelector('.tv-card figcaption').textContent==='ALBUM ARTWORK');
  // Listing, sharing and approval.
  await signIn(ben);await ben.go('/echo/listeners/');await ben.see('Nobody is listed yet.');
  await ana.getByRole('link',{name:'First let other listeners see your page'}).click();await ana.fill('#listener-name','ana');await ana.press('List my page');await ana.see('not your sign-in name');await ana.fill('#listener-name','Second Side');await ana.getByLabel('Favorites').check();await ana.shot('listing');await ana.press('List my page');await ana.see('Listed as Second Side');
  await ana.getByRole('link',{name:'Late <b>night</b>'}).click();await ana.press('Share with listeners');await ana.see('Copy link');const shared='/echo/listeners/'+new URL(ana.url()).search;
  await ana.go('/echo/me/'+albumUrl);await ana.press('Share with listeners');await ana.see('Waiting for the host');await ana.shot('album-shared');
  await ben.go(shared);await ben.see('by Second Side');assert.equal(await ben.getByText('Porch Take').count(),0);assert.equal(await ben.locator('b b, a b').count(),0);
  await signIn(host);await host.go('/echo/me/');await host.see('You are a host.');await host.press('Play Porch Take');await plays(host);await host.shot('host');await host.press('Approve song Porch Take');await host.see('Approved.');await host.press('Approve artwork Porch Tapes');await host.see('Nothing is waiting.');
  await ben.go('/echo/listeners/');await ben.shot('phone-listeners');await ben.getByRole('link',{name:'Second Side'}).click();await ben.see('Their music');await ben.press('Play Porch Take');await plays(ben);await ben.shot('phone-person');
  await ben.getByRole('link',{name:'Porch Tapes'}).click();await ben.see('by Second Side');await ben.press('Play album').catch(()=>{});await ben.getByRole('button',{name:'Favorite Porch Take'}).click();await ben.see('Added “Porch Take” to favorites.');await ben.shot('phone-album');
  await ben.go('/echo/me/');await ben.see('Keep listening');await ben.shot('phone-me');await ben.go('/echo/albums/demo-sessions/');await ben.locator('.tracks .tools').first().waitFor();await ben.shot('phone-catalog');
  for(const u of ['/echo/me/','/echo/listeners/','/echo/albums/demo-sessions/',shared]){await ben.go(u);assert(await ben.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no sideways scroll on '+u);}
  // A shared link survives signing in; going private ends it.
  const guest=await listener('ben');await guest.goto(base+shared);await guest.fill('#name','ben');await guest.fill('#password',password);await guest.press('Sign in');await guest.waitForURL(base+shared);await guest.see('Quiet Field');
  await ana.go('/echo/me/');await ana.shot('me-listed');await ana.press('Make private');await ana.see('Your page is private.');await guest.go(shared);await guest.see('private or no longer exists');await ben.go('/echo/me/');assert.equal(await ben.getByText('Porch Take').count(),0);
  // Resume continues where the last song stopped.
  await ana.press('Play Second Light');await plays(ana);await ana.evaluate(()=>{document.querySelector('#audio').currentTime=12;});await ana.waitForTimeout(400);await ana.click('#play');await ana.waitForTimeout(400);await ana.go('/echo/me/');await ana.see('You stopped at 0:12');await ana.locator('.resume .primary').click();await plays(ana);assert(await ana.evaluate(()=>document.querySelector('#audio').currentTime)>=11.5);
  // Turning history off clears it and the resume point.
  await ana.press('Turn off recently played');await ana.see('Off. Echo is not keeping');assert.equal(await ana.getByText('You stopped at').count(),0);
  await ana.goto(base+'/echo/login/');await ana.fill('#old-password',password);await ana.fill('#new-password','another long password');await ana.press('Change password');await ana.see('Password changed.');await ana.shot('account');
  // A reset link from the command line: ben, signed in elsewhere, chooses a new password on another device.
  const link=execFileSync('php',[path.join(root,'tools/echo_users.php'),'reset','ben'],{env,encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim(),lost=await listener('ben',{viewport:{width:390,height:844}});
  await lost.goto(base+'/echo/login/');await lost.see('Forgot your password?');await lost.goto(link);await lost.getByRole('heading',{name:'Choose a new password'}).waitFor();assert(!lost.url().includes('#'));
  await lost.fill('#reset-password','a remembered password');await lost.fill('#reset-repeat','a different password');await lost.press('Change password');await lost.see('not the same');await lost.shot('reset');
  await lost.fill('#reset-repeat','a remembered password');await lost.press('Change password');await lost.see('Sign in with the new one.');assert.equal(await lost.inputValue('#name'),'ben');await lost.shot('reset-done');
  await lost.fill('#password','a remembered password');await lost.press('Sign in');await lost.waitForURL(base+'/echo/');
  await ben.goto(base+'/echo/me/');await ben.waitForURL(/login/);
  await ben.goto(link);await ben.fill('#reset-password','yet another password');await ben.fill('#reset-repeat','yet another password');await ben.press('Change password');await ben.see('expired or was already used');
  assert.deepEqual(errors,[]);await browser.close();console.log(JSON.stringify({listenerBrowser:'passed'}));
})().catch(async e=>{console.error(e.message,e.stack.match(/test_listener_browser.js:\d+:\d+/)?.[0]);for(const p of pages)console.error(p.name_,p.url(),await p.evaluate(()=>document.querySelector('.listener-note')?.textContent).catch(()=>''));process.exitCode=1;}).finally(()=>{php.kill();if(process.exitCode)console.error(fs.readFileSync(path.join(dir,'php.log'),'utf8').split('\n').filter(l=>/\[5\d\d\]|PHP|\[4\d\d\]/.test(l)).slice(-15).join('\n'));fs.rmSync(dir,{recursive:true,force:true});process.exit();});
