// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Sign-in and account page. Talks only to /echo/auth.php; the session cookie is HttpOnly, so
   this script never sees it. Cookie-authenticated POSTs carry the per-session CSRF token. */
'use strict';
(()=>{
const $=s=>document.querySelector(s),status=t=>{$('#login-status').textContent=t;};
let csrf='';
const api=(action,body)=>fetch('/echo/auth.php?action='+action,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',headers:body?{'Content-Type':'application/json','X-Echo-CSRF':csrf}:{},body:body?JSON.stringify(body):undefined});
/* Only same-app paths are followed after sign-in, never another origin or the login page. */
function next(){const n=new URLSearchParams(location.search).get('next')||'';return /^\/echo\/(?!login\/)[A-Za-z0-9._~\/-]*(?:\?[lp]=[0-9a-f]{32})?$/.test(n)&&!n.includes('//')&&!n.includes('/.')?n:'/echo/';}
const claiming=new URLSearchParams(location.search).get('claim')==='1';
const tap=(action,body)=>fetch('/echo/tap.php?action='+action,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-Echo-CSRF':csrf},body:JSON.stringify(body)});
/* Records linked for tap sign-in. tap.php answers 404 when the feature is off: show nothing. */
async function records(){
  let r;try{r=await tap('links',{});}catch{return;}if(!r.ok)return;
  const list=$('#records'),d=await r.json();list.replaceChildren();$('#records-box').hidden=!d.records.length;
  for(const x of d.records){
    const li=document.createElement('li');li.textContent=`${x.label} · ${x.lastTap?'last tap '+when(x.lastTap):'not tapped yet'} `;
    const b=document.createElement('button');b.type='button';b.textContent='Unlink';
    b.addEventListener('click',async()=>{const r=await tap('unlink',{id:x.id});status(r.ok?'Record unlinked. Sessions it started have ended.':'Could not unlink that record.');if(r.ok&&!(await api('me')).ok){location.replace('/echo/login/');return;}records();sessions();});
    li.append(b);list.append(li);
  }
}
function claim(name){
  $('#claim-who').textContent=name;$('#claim').hidden=false;
  $('#claim-link').addEventListener('click',async()=>{
    const r=await tap('claim',{label:$('#claim-label').value.trim()});$('#claim').hidden=true;history.replaceState(null,'','/echo/login/');
    status(r.ok?'Record linked. Tap it any time to sign in.':r.status===409?'That record is already linked to an account.':'That tap has expired. Tap the record again.');records();
  },{once:true});
}
/* Password reset link: the token is after #, so it never reaches the server log. It is taken
   out of the address bar at once and kept only in this page. */
const RESET=/^#reset=([A-Za-z0-9_-]{43})$/,resetToken=(location.hash.match(RESET)||[])[1];
if(resetToken)history.replaceState(null,'',location.pathname+location.search);
addEventListener('hashchange',()=>{if(RESET.test(location.hash))location.reload();});
const when=s=>new Date(s*1000).toLocaleString([], {dateStyle:'medium',timeStyle:'short'});
async function sessions(){
  const r=await api('sessions',{});if(!r.ok){status('Could not load devices.');return;}
  const list=$('#sessions');list.replaceChildren();
  for(const s of (await r.json()).sessions){
    const li=document.createElement('li');li.textContent=`${s.label}${s.current?' (this device)':''} · last used ${when(s.seen)} `;
    const b=document.createElement('button');b.type='button';b.textContent=s.current?'Sign out':'Remove';
    b.addEventListener('click',async()=>{const r=await api('revoke',{id:s.id});if(s.current&&r.ok){location.replace('/echo/login/');return;}status(r.ok?'Device removed.':'Could not remove that device.');sessions();});
    li.append(b);list.append(li);
  }
}
async function show(){
  if(resetToken){$('#reset').hidden=false;$('#reset-password').focus();return;}
  let r;try{r=await api('me');}catch{status('Offline. Connect and reload.');return;}
  const d=await r.json().catch(()=>({}));
  if(r.ok&&d.mode==='basic'){$('#shared').hidden=false;return;}
  if(r.ok){csrf=d.csrf||'';$('#who').textContent=d.name;$('#account').hidden=false;$('#signin').hidden=true;$('#password-form').hidden=d.kind==='basic';if(claiming)claim(d.name);sessions();records();return;}
  $('#signin').hidden=false;if(claiming)status('Sign in to link the record you tapped.');$('#name').focus();
}
$('#login-form').addEventListener('submit',async e=>{
  e.preventDefault();const name=$('#name').value.trim(),password=$('#password').value;
  if(!name||!password){status('Enter your name and password.');return;}
  status('Signing in…');let r;
  try{r=await fetch('/echo/auth.php?action=login',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,password,client:'web'})});}catch{status('Offline. Try again when connected.');return;}
  $('#password').value='';
  if(r.ok){if(claiming){status('');show();return;}location.replace(next());return;}
  status(r.status===429?'Too many attempts. Wait a few minutes and try again.':'Name or password is not right.');
});
$('#reset-form').addEventListener('submit',async e=>{
  e.preventDefault();const password=$('#reset-password').value;let r;
  if(password!==$('#reset-repeat').value){status('The two passwords are not the same.');return;}
  try{r=await api('reset',{token:resetToken,password});}catch{status('Offline. Try again when connected.');return;}
  if(r.status===400){status('Use a new password of at least 10 characters.');return;}
  if(!r.ok&&r.status!==410){status('Could not change the password. Try again.');return;}
  e.target.reset();$('#reset').hidden=true;$('#signin').hidden=false;
  if(r.ok){$('#name').value=(await r.json()).name;$('#password').focus();status('Password changed. Sign in with the new one.');}
  else status('That link has expired or was already used. Ask for a new one.');
});
$('#password-form').addEventListener('submit',async e=>{
  e.preventDefault();const current=$('#old-password').value,password=$('#new-password').value;let r;
  try{r=await api('password',{current,password});}catch{status('Offline. Try again when connected.');return;}
  if(r.ok){e.target.reset();status('Password changed. Your other devices have been signed out.');sessions();return;}
  status(r.status===429?'Too many attempts. Wait a few minutes and try again.':r.status===403?'The current password is not right.':'Use a new password of at least 10 characters.');
});
const out=async(action)=>{const r=await api(action,{});if(r.ok)location.replace('/echo/login/');else status('Could not sign out. Reload and try again.');};
$('#logout').addEventListener('click',()=>out('logout'));
$('#logout-all').addEventListener('click',()=>out('logout-all'));
show();
})();
