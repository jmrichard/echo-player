// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* App shell only. Audio, live HLS, grants (audio.php), the catalog (library.json), HTML pages,
   covers and cards are NEVER intercepted or stored: the browser handles them exactly as before.
   Shell files are network-first, so an online load always runs the deployed code; the cached copy
   is used only when the network fails. tools/pwa.py rewrites VERSION from the SHELL file hashes. */
'use strict';
const VERSION='127981f210a68d0f';
const SHELL=["/echo/style.css","/echo/theme.js","/echo/player.js","/echo/live.js","/echo/life-core.js","/echo/life.js","/echo/listener.js","/echo/pwa.js","/echo/vendor/hls-1.6.13.light.min.js","/echo/fonts/fraunces-900.woff2","/echo/app.webmanifest","/echo/icons/icon-192.png","/echo/icons/icon-512.png","/echo/icons/icon-maskable-512.png","/echo/icons/apple-touch-icon.png"];
const PREFIX='echo-shell-',CACHE=PREFIX+VERSION,shell=new Set(SHELL);
self.addEventListener('install',event=>{
  event.waitUntil(caches.open(CACHE).then(cache=>cache.addAll(SHELL.map(url=>new Request(url,{cache:'reload',credentials:'same-origin'})))).then(()=>self.skipWaiting()));
});
self.addEventListener('activate',event=>{
  event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith(PREFIX)&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));
});
self.addEventListener('fetch',event=>{
  const request=event.request;if(request.method!=='GET')return;
  const url=new URL(request.url);if(url.origin!==self.location.origin||url.search||!shell.has(url.pathname))return;
  event.respondWith((async()=>{
    try{
      const response=await fetch(request);
      // Store only complete same-origin successes: never a 401 login challenge, redirect or partial body.
      if(response.status===200&&response.type==='basic'){const copy=response.clone();event.waitUntil(caches.open(CACHE).then(cache=>cache.put(url.pathname,copy)).catch(()=>{}));}
      return response;
    }catch(error){
      const cached=await caches.match(url.pathname,{cacheName:CACHE});if(cached)return cached;throw error;
    }
  })());
});
