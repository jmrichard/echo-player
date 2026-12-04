// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Theme bootstrap, OS updates and blocked storage; no browser sound. */
'use strict';
const fs=require('fs'),vm=require('vm'),assert=require('assert');
for(const stored of [null,'system','light','dark','invalid','blocked'])for(const osDark of [false,true]){
 const events={},root={dataset:{}},control={addEventListener:(n,f)=>events[n]=f},meta={dataset:{light:'#f4ead5',dark:'#241a12'}},system={matches:osDark,addEventListener:(n,f)=>events.os=f};let saved;
 const c={document:{documentElement:root,querySelector:s=>s==='#theme'?control:meta},window:{matchMedia:()=>system,addEventListener:(n,f)=>events[n]=f},localStorage:{getItem(){if(stored==='blocked')throw Error();return stored},setItem(k,v){if(stored==='blocked')throw Error();saved=v}}};
 vm.runInNewContext(fs.readFileSync('site/theme.js','utf8'),c);assert.equal(root.dataset.theme,['light','dark'].includes(stored)?stored:'system');events.DOMContentLoaded();assert.equal(control.value,root.dataset.theme);
 const check=()=>assert.equal(meta.content,meta.dataset[root.dataset.theme==='system'?(system.matches?'dark':'light'):root.dataset.theme]);check();
 for(const mode of ['light','dark','system']){control.value=mode;events.change();assert.equal(root.dataset.theme,mode);if(stored!=='blocked')assert.equal(saved,mode);check();system.matches=!system.matches;events.os();check();}
}
console.log('Theme/bootstrap/chrome/storage/OS change: twelve combinations passed');
