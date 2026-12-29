<?php
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Offline tests for server/identity.php and server/gate.php: php tools/test_auth.php */
declare(strict_types=1);
require dirname(__DIR__).'/server/identity.php';
require dirname(__DIR__).'/server/gate.php';
require dirname(__DIR__).'/server/delivery.php';
$n=0;
function ok(bool $c,string $what): void { global $n; if (!$c) { fwrite(STDERR,"FAIL: $what\n"); exit(1); } $n++; }

$dir=sys_get_temp_dir().'/echo-auth-'.bin2hex(random_bytes(4));mkdir($dir.'/state',0700,true);
$cfg=['private_dir'=>$dir,'auth_user'=>'listener','auth'=>['mode'=>'session']];
$db=echo_auth_db($cfg);
echo_user_add($db,'ana','correct horse battery');
echo_user_add($db,'ben','another long password');
foreach (['Bad Name','','-x',str_repeat('a',33),'a/b'] as $bad) { try { echo_user_add($db,$bad,'long enough password'); ok(false,"name $bad"); } catch (InvalidArgumentException) { ok(true,'name'); } }
try { echo_user_add($db,'cara','short'); ok(false,'short password'); } catch (InvalidArgumentException) { ok(true,'short password'); }
ok(!str_contains((string)$db->query("SELECT hash FROM users WHERE name='ana'")->fetchColumn(),'correct horse'),'hash stored, not password');

$now=1800000000;
function req(array $o=[]): array {
    global $now;
    $body=$o['body']??null;unset($o['body']);
    return array_replace_recursive(['method'=>'GET','query'=>[],'headers'=>['host'=>'music.example.org'],'cookies'=>[],'https'=>true,'addr'=>'192.0.2.1','remote_user'=>'','auth_type'=>'','sapi'=>'cli','now'=>$now,
        'body_reader'=>fn()=>$body===null?'':json_encode($body)],$o);
}
function post(string $action,array $body,array $o=[]): array {
    return req(array_replace_recursive(['method'=>'POST','query'=>['action'=>$action],'headers'=>['content-type'=>'application/json','sec-fetch-site'=>'same-origin'],'body'=>$body],$o));
}
function cookie_of(array $r): string { preg_match('/\A__Host-session=([^;]*);/',$r['headers']['Set-Cookie']??'',$m); return $m[1]??''; }
function J(array $r): array { return json_decode($r['body'],true)?:[]; }

// Web login sets a hardened cookie; the token is never in the body.
$r=echo_auth_handle($cfg,post('login',['name'=>'Ana','password'=>'correct horse battery']));
ok($r['status']===200,'web login');$c=cookie_of($r);ok(strlen($c)===43,'cookie token');
$sc=$r['headers']['Set-Cookie'];foreach (['Path=/','Secure','HttpOnly','SameSite=Strict'] as $attr) ok(str_contains($sc,"; $attr"),"cookie $attr");
ok(!str_contains($r['body'],$c) && !isset(J($r)['token']),'token not in web body');
ok((int)$db->query('SELECT COUNT(*) FROM sessions WHERE digest='.$db->quote(hash('sha256',$c)))->fetchColumn()===1,'only digest stored');
ok((int)$db->query('SELECT COUNT(*) FROM sessions WHERE digest='.$db->quote($c))->fetchColumn()===0,'raw token not stored');
$csrf=J($r)['csrf'];
$web=['cookies'=>[ECHO_COOKIE=>$c]];
$who=echo_identity($cfg,req($web));ok($who['name']==='ana' && $who['kind']==='web','cookie identity');
ok(echo_identity($cfg,req($web+['https'=>false]))===null,'https required');
ok(echo_auth_handle($cfg,req($web+['query'=>['action'=>'me']]))['status']===200,'me');

// Login CSRF and content type.
ok(echo_auth_handle($cfg,post('login',['name'=>'ana','password'=>'correct horse battery'],['headers'=>['sec-fetch-site'=>'cross-site']]))['status']===403,'cross-site web login');
$x=post('login',['name'=>'ana','password'=>'correct horse battery']);unset($x['headers']['sec-fetch-site']);$x['headers']['origin']='https://evil.example';
ok(echo_auth_handle($cfg,$x)['status']===403,'foreign Origin web login');
$x['headers']['origin']='https://music.example.org';ok(echo_auth_handle($cfg,$x)['status']===200,'same Origin web login');
ok(echo_auth_handle($cfg,post('login',['name'=>'ana','password'=>'x'],['headers'=>['content-type'=>'text/plain']]))['status']===415,'form post refused');

// Native login returns a bearer token and no cookie.
$r=echo_auth_handle($cfg,post('login',['name'=>'ben','password'=>'another long password','client'=>'native','label'=>'Pixel 9'],['headers'=>['sec-fetch-site'=>'cross-site']]));
ok($r['status']===200 && !isset($r['headers']['Set-Cookie']),'native login');$tok=J($r)['token'];
$bearer=['headers'=>['authorization'=>'Bearer '.$tok]];
$whoB=echo_identity($cfg,req($bearer));ok($whoB['name']==='ben' && $whoB['kind']==='bearer','bearer identity');
ok(echo_identity($cfg,req(['cookies'=>[ECHO_COOKIE=>$tok]]))===null,'bearer token is not a cookie');
ok(echo_identity($cfg,req(['headers'=>['authorization'=>'Bearer '.$c]]))===null,'cookie token is not a bearer');
ok(echo_identity($cfg,req(['headers'=>['authorization'=>'Basic YTpi'],'cookies'=>[ECHO_COOKIE=>$c]]))===null,'bad Authorization never falls back to cookie');

// CSRF on cookie POSTs; bearer POSTs need none.
ok(echo_auth_handle($cfg,post('sessions',[],$web))['status']===403,'missing CSRF');
ok(echo_auth_handle($cfg,post('sessions',[],$web+['headers'=>['x-echo-csrf'=>$csrf,'sec-fetch-site'=>'cross-site']]))['status']===403,'cross-site with CSRF');
$webPost=$web+['headers'=>['x-echo-csrf'=>$csrf]];
$s=J(echo_auth_handle($cfg,post('sessions',[],$webPost)))['sessions'];ok(count($s)===2 && count(array_filter($s,fn($x)=>$x['current']))===1,'list own sessions');
$sb=J(echo_auth_handle($cfg,post('sessions',[],$bearer)))['sessions'];ok(count($sb)===1 && $sb[0]['label']==='Pixel 9','bearer lists own only');

// Revoke: cannot touch another user's session; can end own other device.
ok(echo_auth_handle($cfg,post('revoke',['id'=>$sb[0]['id']],$webPost))['status']===404,'cannot revoke other user');
$other=array_values(array_filter($s,fn($x)=>!$x['current']))[0]['id'];
ok(echo_auth_handle($cfg,post('revoke',['id'=>$other],$webPost))['status']===200,'revoke own device');

// Per-user media grants: same URL format, key bound to the account.
$key=str_repeat('k',32);
$sigA=echo_signature(echo_grant_key($key,$who),'a','t','stream','v',$now+60);
$sigB=echo_signature(echo_grant_key($key,$whoB),'a','t','stream','v',$now+60);
ok(preg_match('/\A[a-f0-9]{64}\z/D',$sigA)===1 && !hash_equals($sigA,$sigB),'grant bound to user');
ok(echo_grant_key($key,['mode'=>'basic','user'=>'basic'])===$key,'basic mode key unchanged');

// Expiry: idle and absolute.
$idle=echo_identity($cfg,req($bearer+['now'=>$now+31*86400]));ok($idle===null,'bearer idle expiry');
ok(echo_identity($cfg,req($bearer))===null,'expired session deleted');
$r=echo_auth_handle($cfg,post('login',['name'=>'ben','password'=>'another long password','client'=>'native']));$tok=J($r)['token'];$bearer=['headers'=>['authorization'=>'Bearer '.$tok]];
foreach ([0,20,40,60,80] as $d) ok(echo_identity($cfg,req($bearer+['now'=>$now+$d*86400]))!==null,'active use keeps session');
ok(echo_identity($cfg,req($bearer+['now'=>$now+91*86400]))===null,'bearer absolute expiry');

// Logout and logout-all.
$r=echo_auth_handle($cfg,post('logout',[],$webPost));ok($r['status']===200 && str_contains($r['headers']['Set-Cookie'],'Expires=Thu, 01 Jan 1970'),'logout clears cookie');
ok(echo_identity($cfg,req($web))===null,'logout revokes server side');
$r1=echo_auth_handle($cfg,post('login',['name'=>'ana','password'=>'correct horse battery','client'=>'native']));$r2=echo_auth_handle($cfg,post('login',['name'=>'ana','password'=>'correct horse battery','client'=>'native']));
$b1=['headers'=>['authorization'=>'Bearer '.J($r1)['token']]];$b2=['headers'=>['authorization'=>'Bearer '.J($r2)['token']]];
ok(echo_auth_handle($cfg,post('logout-all',[],$b1))['status']===200 && echo_identity($cfg,req($b2))===null,'logout-all');

// Admin actions end sessions.
$r=echo_auth_handle($cfg,post('login',['name'=>'ana','password'=>'correct horse battery','client'=>'native']));$b=['headers'=>['authorization'=>'Bearer '.J($r)['token']]];
echo_user_passwd($db,'ana','a brand new password');ok(echo_identity($cfg,req($b))===null,'passwd revokes');
$r=echo_auth_handle($cfg,post('login',['name'=>'ana','password'=>'a brand new password','client'=>'native']));$b=['headers'=>['authorization'=>'Bearer '.J($r)['token']]];
echo_user_disable($db,'ana',true);ok(echo_identity($cfg,req($b))===null,'disable revokes');
ok(echo_auth_handle($cfg,post('login',['name'=>'ana','password'=>'a brand new password','client'=>'native']))['status']===401,'disabled cannot log in');
echo_user_disable($db,'ana',false);

// Rate limits: per account, then per address; wrong and unknown names look the same.
$bad=fn($name,$addr)=>echo_auth_handle($cfg,post('login',['name'=>$name,'password'=>'wrong password!','client'=>'native'],['addr'=>$addr]));
ok($bad('ben','198.51.100.1')['body']===$bad('nobody','198.51.100.1')['body'],'no account enumeration');
for ($i=0;$i<7;$i++) $bad('ben','198.51.100.'.(10+$i));
$r=echo_auth_handle($cfg,post('login',['name'=>'ben','password'=>'another long password','client'=>'native'],['addr'=>'203.0.113.9']));
ok($r['status']===429 && (int)$r['headers']['Retry-After']>0,'per-account limit');
for ($i=0;$i<20;$i++) $bad('x'.$i,'2001:db8::'.dechex($i+1));
ok($bad('ana','2001:db8::ffff')['status']===429,'per-address limit covers the IPv6 /64');
$now+=901;ok(echo_auth_handle($cfg,post('login',['name'=>'ben','password'=>'another long password','client'=>'native']))['status']===200,'limit window expires');

// Basic mode: identity only from Apache state, never from headers; account API is off.
$basic=['private_dir'=>$dir,'auth_user'=>'listener'];
ok(echo_identity($basic,req(['sapi'=>'apache2handler','remote_user'=>'listener','auth_type'=>'basic']))['kind']==='basic','basic identity');
ok(echo_identity($basic,req(['sapi'=>'apache2handler','remote_user'=>'other','auth_type'=>'basic']))===null,'basic wrong user');
ok(echo_identity($basic,req(['remote_user'=>'listener','auth_type'=>'basic']))===null,'basic needs apache');
ok(echo_auth_handle($basic,post('login',['name'=>'ana','password'=>'a brand new password']))['status']===404,'no login in basic mode');
ok(echo_identity(['auth'=>['mode'=>'nonsense']]+$basic,req(['sapi'=>'apache2handler','remote_user'=>'listener','auth_type'=>'basic']))===null,'unknown mode fails closed');

// Password reset links: one use, 24 hours, digest only.
echo_user_add($db,'dora','the forgotten password');
$dora=echo_session_create($db,echo_user_id($db,'dora'),'web','t',$now);
$login=fn(string $p)=>echo_auth_handle($cfg,post('login',['name'=>'dora','password'=>$p],['addr'=>'198.51.100.7']))['status'];
$use=fn(string $t,string $p='a remembered password',array $o=[])=>echo_auth_handle($cfg,post('reset',['token'=>$t,'password'=>$p],$o));
$old=echo_reset_create($db,'dora',$now);$t=echo_reset_create($db,'dora',$now);
ok((int)$db->query('SELECT COUNT(*) FROM resets WHERE digest='.$db->quote($t))->fetchColumn()===0,'raw reset token not stored');
ok(echo_session_lookup($db,$dora['token'],'web',$now)!==null && $login('the forgotten password')===200,'making a link changes nothing');
ok($use($old)['status']===410,'newer link replaces older');
ok($use(str_repeat('A',43))['status']===410 && $use('')['status']===410,'unknown token');
ok($use($t,'a remembered password',['headers'=>['sec-fetch-site'=>'cross-site']])['status']===403,'cross-site reset');
ok($use($t,'short')['status']===400,'short password refused');
ok($use($t,'a remembered password',['now'=>$now+ECHO_RESET_TTL])['status']===410,'expired link');
for ($i=0;$i<9;$i++) $last=$login('wrong guess here');ok($last===429,'locked out before reset');
$r=$use($t);ok($r['status']===200 && J($r)===['name'=>'dora'] && !isset($r['headers']['Set-Cookie']),'reset works after a refused password');
ok($use($t)['status']===410,'link works once');
ok(echo_session_lookup($db,$dora['token'],'web',$now)===null,'reset ends sessions');
ok($login('a remembered password')===200 && $login('the forgotten password')===401,'new password only');
$t=echo_reset_create($db,'dora',$now);echo_user_passwd($db,'dora','set by the operator');ok($use($t)['status']===410,'password change cancels link');
$t=echo_reset_create($db,'dora',$now);echo_user_disable($db,'dora',true);echo_user_disable($db,'dora',false);ok($use($t)['status']===410,'disable cancels link');
echo_user_disable($db,'dora',true);
foreach (['dora','nobody'] as $bad) { try { echo_reset_create($db,$bad,$now); ok(false,"link for $bad"); } catch (InvalidArgumentException) { ok(true,'no link'); } }
ok(echo_auth_handle($basic,post('reset',['token'=>$t,'password'=>'a remembered password']))['status']===404,'no reset in basic mode');

// Gate path resolution.
ok(echo_gate_resolve('/echo/')===['index.html',false],'gate index');
ok(echo_gate_resolve('/echo/login/')===['login/index.html',true],'gate login public');
ok(echo_gate_resolve('/echo/icons/icon-192.png')[1]===true,'gate icons public');
foreach (['/echo/library.json','/echo/albums/demo-sessions/','/echo/artwork/01.png','/echo/pages.json','/echo/manifest.json'] as $p) ok(echo_gate_resolve($p)[1]===false,"gated $p");
foreach (['/echo/../config/echo.json','/echo/audio.php','/echo/.htaccess','/echo//etc/passwd','/echo/a/./b.html','/echo/%2e%2e/x.html','/other/index.html','/echo/x.sqlite','/echo/icons/../library.json',"/echo/a\0.html",'/echo/a\\b.html'] as $p) ok(echo_gate_resolve($p)===null,"gate refuses $p");
ok(echo_gate_next('/echo/albums/x/')==='/echo/login/?next=%2Fecho%2Falbums%2Fx%2F','gate next');

array_map('unlink',glob($dir.'/state/*'));rmdir($dir.'/state');rmdir($dir);
echo json_encode(['authAssertions'=>$n])."\n";
