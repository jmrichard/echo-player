<?php
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Offline tests for server/tap.php (tap sign-in via Watermelon Auth): php tools/test_tap.php */
declare(strict_types=1);
require dirname(__DIR__).'/server/identity.php';
require dirname(__DIR__).'/server/tap.php';
$n=0;
function ok(bool $c,string $what): void { global $n; if (!$c) { fwrite(STDERR,"FAIL: $what\n"); exit(1); } $n++; }

// Vectors from Watermelon Auth's own grants.sign_v2 (key = bytes 0..31, tenant and surface "echo").
$key=implode('',array_map('chr',range(0,31)));
ok(echo_tap_mac($key,'echo','echo','echo-0001',1800000300,'0a1b2c3d')==='7d01b7c8fc53c0e1531f976ef558a544','vector 1');
ok(echo_tap_mac($key,'echo','echo','LP.42:x',1800000060,'ffffffff')==='755fd2f0f6824082d938506dd3105a9a','vector 2');
$g1='v2.1800000300.0a1b2c3d.7d01b7c8fc53c0e1531f976ef558a544';
ok(echo_tap_verify($key,$g1,'echo','echo','echo-0001',1800000000)===['0a1b2c3d',1800000300],'verify');
foreach ([['echo-0002','echo','echo',1800000000,'other card'],['echo-0001','mfa','echo',1800000000,'other tenant'],
          ['echo-0001','echo','status',1800000000,'other surface'],['echo-0001','echo','echo',1800000301,'expired']] as [$c,$t,$s,$now,$what])
    ok(echo_tap_verify($key,$g1,$t,$s,$c,$now)===null,$what);
foreach (['', 'v2.1800000300.0a1b2c3d.7D01B7C8FC53C0E1531F976EF558A544', 'v1.1800000300.0a1b2c3d.7d01b7c8fc53c0e1531f976ef558a544',
          $g1."\n", 'v2.1800000300.0a1b2c3d.'.str_repeat('0',32), "v2.1800000300.0a1b2c3d.7d01b7c8fc53c0e1531f976ef558a54\u{e9}"] as $bad)
    ok(echo_tap_verify($key,$bad,'echo','echo','echo-0001',1800000000)===null,'malformed '.json_encode($bad));

$dir=sys_get_temp_dir().'/echo-tap-'.bin2hex(random_bytes(4));mkdir($dir.'/state',0700,true);
file_put_contents($dir.'/wm.key',bin2hex($key)."\n");
$cfg=['private_dir'=>$dir,'auth'=>['mode'=>'session','watermelon'=>['tenant'=>'echo','surface'=>'echo','subkey_file'=>$dir.'/wm.key']]];
$db=echo_auth_db($cfg);
echo_user_add($db,'ana','correct horse battery');
echo_user_add($db,'ben','another long password');
$now=1800000000;
function req(array $o=[]): array {
    global $now;$body=$o['body']??null;unset($o['body']);
    return array_replace_recursive(['method'=>'GET','query'=>[],'headers'=>['host'=>'music.example.org'],'cookies'=>[],'https'=>true,'addr'=>'192.0.2.1','remote_user'=>'','auth_type'=>'','sapi'=>'cli','now'=>$now,
        'body_reader'=>fn()=>$body===null?'':json_encode($body)],$o);
}
function grant(string $cred,?string $nonce=null,int $ttl=120): array {
    global $key,$now;$nonce??=bin2hex(random_bytes(4));
    return ['c'=>$cred,'g'=>'v2.'.($now+$ttl).'.'.$nonce.'.'.echo_tap_mac($key,'echo','echo',$cred,$now+$ttl,$nonce)];
}
function cookie(array $r,string $name): string { preg_match('/\A'.preg_quote($name,'/').'=([^;]*);/',$r['headers']['Set-Cookie']??'',$m); return $m[1]??''; }
function web(string $c,array $o=[]): array { return array_replace_recursive(['cookies'=>[ECHO_COOKIE=>$c]],$o); }
function login(string $name,string $pw): array {
    global $cfg;
    $r=echo_auth_handle($cfg,req(['method'=>'POST','query'=>['action'=>'login'],'headers'=>['content-type'=>'application/json','sec-fetch-site'=>'same-origin'],'body'=>['name'=>$name,'password'=>$pw]]));
    return [cookie($r,ECHO_COOKIE),json_decode($r['body'],true)['csrf']];
}
function tapost(string $action,array $body,string $c,string $csrf,array $o=[]): array {
    global $cfg;
    return echo_tap_handle($cfg,req(array_replace_recursive(web($c),['method'=>'POST','query'=>['action'=>$action],'headers'=>['content-type'=>'application/json','sec-fetch-site'=>'same-origin','x-echo-csrf'=>$csrf],'body'=>$body],$o)));
}
function J(array $r): array { return json_decode($r['body'],true)?:[]; }

// Feature off: no config, basic mode, bad key file, plain HTTP.
ok(echo_tap_handle(['private_dir'=>$dir,'auth'=>['mode'=>'session']],req(['query'=>grant('echo-0001')]))['status']===404,'off without config');
ok(echo_tap_handle(['private_dir'=>$dir,'auth'=>['mode'=>'basic']+$cfg['auth']],req(['query'=>grant('echo-0001')]))['status']===404,'off in basic mode');
file_put_contents($dir.'/short.key','abcd');
ok(echo_tap_cfg(['auth'=>['watermelon'=>['tenant'=>'echo','surface'=>'echo','subkey_file'=>$dir.'/short.key']]])===null,'short key refused');
ok(echo_tap_handle($cfg,req(['query'=>grant('echo-0001'),'https'=>false]))['status']===404,'https required');

// Unlinked record: a claim cookie, never a session, and the page moves on to the account page.
$r=echo_tap_handle($cfg,req(['query'=>grant('echo-0001')]));
ok($r['status']===200 && cookie($r,ECHO_COOKIE)==='' ,'unlinked tap starts no session');
$claim=cookie($r,ECHO_TAP_CLAIM_COOKIE);ok(strlen($claim)===43,'claim cookie');
ok(str_contains($r['headers']['Set-Cookie'],'; SameSite=Strict') && str_contains($r['headers']['Set-Cookie'],'; HttpOnly'),'claim cookie flags');
ok(str_contains($r['body'],'url=/echo/login/?claim=1'),'unlinked goes to account page');
ok((int)$db->query('SELECT COUNT(*) FROM wm_claims WHERE digest='.$db->quote($claim))->fetchColumn()===0,'claim stored as digest');
ok($r['headers']['Cache-Control']==='no-store' && str_contains($r['headers']['Content-Security-Policy'],"default-src 'none'"),'page headers');

// Claim needs a signed-in session, CSRF, same origin and the cookie; it is single-use.
[$ac,$acsrf]=login('ana','correct horse battery');
ok(tapost('claim',[],$ac,'wrong',['cookies'=>[ECHO_TAP_CLAIM_COOKIE=>$claim]])['status']===403,'claim needs csrf');
ok(tapost('claim',[],$ac,$acsrf,['cookies'=>[ECHO_TAP_CLAIM_COOKIE=>$claim],'headers'=>['sec-fetch-site'=>'cross-site']])['status']===403,'claim needs same origin');
ok(echo_tap_handle($cfg,req(['method'=>'POST','query'=>['action'=>'claim'],'headers'=>['content-type'=>'application/json'],'cookies'=>[ECHO_TAP_CLAIM_COOKIE=>$claim],'body'=>[]]))['status']===401,'claim needs sign-in');
ok(tapost('claim',[],$ac,$acsrf)['status']===404,'claim needs cookie');
$r=tapost('claim',['label'=>'Compact Cassette #42'],$ac,$acsrf,['cookies'=>[ECHO_TAP_CLAIM_COOKIE=>$claim]]);
ok($r['status']===200 && J($r)['label']==='Compact Cassette #42','claim links record');
ok(tapost('claim',[],$ac,$acsrf,['cookies'=>[ECHO_TAP_CLAIM_COOKIE=>$claim]])['status']===404,'claim is single-use');

// A second claim on a linked record (two phones tapped before either linked) is refused.
$db->exec("INSERT INTO wm_claims (digest,credential,expires) VALUES ('".hash('sha256',str_repeat('A',43))."','echo-0001',".($now+60).")");
[$bc,$bcsrf]=login('ben','another long password');
ok(tapost('claim',[],$bc,$bcsrf,['cookies'=>[ECHO_TAP_CLAIM_COOKIE=>str_repeat('A',43)]])['status']===409,'already linked');
// Expired claim.
$db->exec("INSERT INTO wm_claims (digest,credential,expires) VALUES ('".hash('sha256',str_repeat('B',43))."','echo-0009',".($now-1).")");
ok(tapost('claim',[],$bc,$bcsrf,['cookies'=>[ECHO_TAP_CLAIM_COOKIE=>str_repeat('B',43)]])['status']===404,'expired claim');

// Linked record: a tap signs in as its owner and replaces the browser's previous session.
$q=grant('echo-0001','12345678');
$r=echo_tap_handle($cfg,req(['query'=>$q]+web($bc)));
$tc=cookie($r,ECHO_COOKIE);
ok($r['status']===200 && strlen($tc)===43 && str_contains($r['body'],'Signed in as <b>ana</b>'),'tap signs in');
ok(str_contains($r['body'],'url=/echo/"'),'tap page moves to library');
$who=echo_identity($cfg,req(web($tc)));ok($who && $who['name']==='ana' && $who['kind']==='web','tap session identity');
ok(echo_identity($cfg,req(web($bc)))===null,'previous browser session replaced');
ok(echo_tap_handle($cfg,req(['query'=>$q]))['status']===403,'grant is single-use');
ok(echo_tap_handle($cfg,req(['query'=>['c'=>'echo-0002','g'=>$q['g']]]))['status']===403,'grant bound to card');
$now+=200;ok(echo_tap_handle($cfg,req(['query'=>grant('echo-0001',null,-1)]))['status']===403,'expired grant');
ok((int)$db->query("SELECT last_tap FROM wm_links WHERE credential='echo-0001'")->fetchColumn()===1800000000,'last tap recorded');

// Listing and unlinking; unlinking ends the sessions that record started.
$r=tapost('links',[],$ac,$acsrf);$recs=J($r)['records'];
ok($r['status']===200 && count($recs)===1 && !str_contains($r['body'],'echo-0001'),'links hides credential');
[$bc,$bcsrf]=login('ben','another long password');
ok(J(tapost('links',[],$bc,$bcsrf))['records']===[],'links are per user');
ok(tapost('unlink',['id'=>$recs[0]['id']],$bc,$bcsrf)['status']===404,'cannot unlink another user\'s record');
ok(tapost('unlink',['id'=>'zz'],$ac,$acsrf)['status']===400,'unlink id shape');
ok(tapost('unlink',['id'=>$recs[0]['id']],$ac,$acsrf)['status']===200,'unlink');
ok(echo_identity($cfg,req(web($tc)))===null,'unlink ends tap sessions');
ok(echo_identity($cfg,req(web($ac)))!==null,'unlink keeps password sessions');
$r=echo_tap_handle($cfg,req(['query'=>grant('echo-0001')]));ok(cookie($r,ECHO_COOKIE)==='' && cookie($r,ECHO_TAP_CLAIM_COOKIE)!=='','unlinked again after unlink');

// Disabled users can't tap in; failed taps are rate limited per address.
$db->exec("DELETE FROM wm_claims");
$db->prepare('INSERT INTO wm_links (credential,user_id,label,created) VALUES (?,?,?,?)')->execute(['echo-0003',echo_user_id($db,'ben'),'Record',$now]);
echo_user_disable($db,'ben',true);
ok(echo_tap_handle($cfg,req(['query'=>grant('echo-0003')]))['status']===403,'disabled user');
for ($i=0;$i<ECHO_TAP_RATE;$i++) echo_tap_handle($cfg,req(['query'=>['c'=>'echo-0001','g'=>'v2.1.00000000.'.str_repeat('0',32)],'addr'=>'198.51.100.7']));
ok(echo_tap_handle($cfg,req(['query'=>grant('echo-0001'),'addr'=>'198.51.100.7']))['status']===429,'rate limited');
ok(echo_tap_handle($cfg,req(['query'=>grant('echo-0001'),'addr'=>'198.51.100.8']))['status']===200,'other address unaffected');
ok(echo_tap_handle($cfg,req(['method'=>'POST','query'=>grant('echo-0001')]))['status']===405,'land is GET only');

echo json_encode(['tapAssertions'=>$n]),"\n";
