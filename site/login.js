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
function next(){const n=new URLSearchParams(location.search).get('next')||'';return /^\/echo\/(?!login\/)[A-Za-z0-9._~\/-]*$/.test(n)&&!n.includes('//')&&!n.includes('/.')?n:'/echo/';}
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
  let r;try{r=await api('me');}catch{status('Offline. Connect and reload.');return;}
  const d=await r.json().catch(()=>({}));
  if(r.ok&&d.mode==='basic'){$('#shared').hidden=false;return;}
  if(r.ok){csrf=d.csrf||'';$('#who').textContent=d.name;$('#account').hidden=false;sessions();return;}
  $('#signin').hidden=false;$('#name').focus();
}
$('#login-form').addEventListener('submit',async e=>{
  e.preventDefault();const name=$('#name').value.trim(),password=$('#password').value;
  if(!name||!password){status('Enter your name and password.');return;}
  status('Signing in…');let r;
  try{r=await fetch('/echo/auth.php?action=login',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,password,client:'web'})});}catch{status('Offline. Try again when connected.');return;}
  $('#password').value='';
  if(r.ok){location.replace(next());return;}
  status(r.status===429?'Too many attempts. Wait a few minutes and try again.':'Name or password is not right.');
});
const out=async(action)=>{const r=await api(action,{});if(r.ok)location.replace('/echo/login/');else status('Could not sign out. Reload and try again.');};
$('#logout').addEventListener('click',()=>out('logout'));
$('#logout-all').addEventListener('click',()=>out('logout-all'));
show();
})();
