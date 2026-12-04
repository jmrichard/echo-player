// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Installable shell: registers the app-shell service worker and offers Install where the browser
   supports beforeinstallprompt (Chromium). Safari and Firefox install from their own menus. */
'use strict';
(()=>{
  if('serviceWorker'in navigator&&window.isSecureContext){
    window.addEventListener('load',()=>{navigator.serviceWorker.register('/echo/sw.js',{scope:'/echo/'}).catch(()=>{});});
  }
  let deferred=null;const button=()=>document.querySelector('#install');
  window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();deferred=event;const b=button();if(b)b.hidden=false;});
  window.addEventListener('appinstalled',()=>{deferred=null;const b=button();if(b)b.hidden=true;});
  document.addEventListener('click',async event=>{
    const b=event.target.closest?.('#install');if(!b||!deferred)return;
    const prompt=deferred;deferred=null;b.hidden=true;
    try{await prompt.prompt();}catch{} // One prompt per event; Chromium fires a new event if it may ask again.
  });
})();
