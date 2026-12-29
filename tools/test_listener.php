<?php
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Offline tests for server/listener.php: php tools/test_listener.php
 * Song conversion needs ffmpeg and artwork needs GD; those parts are reported as skipped without them. */
declare(strict_types=1);
foreach (['identity','listener','delivery','gate'] as $f) require dirname(__DIR__)."/server/$f.php";
$n=0;$skipped=[];
function ok(bool $c,string $what): void { global $n; if (!$c) { fwrite(STDERR,"FAIL: $what\n"); exit(1); } $n++; }

$dir=sys_get_temp_dir().'/echo-listener-'.bin2hex(random_bytes(4));mkdir($dir.'/state',0700,true);
register_shutdown_function(function() use ($dir) { exec('rm -rf '.escapeshellarg($dir)); });
file_put_contents($dir.'/manifest.json',json_encode(['albums'=>['demo'=>['tracks'=>['01-one'=>[],'02-two'=>[],'03-three'=>[]]]]]));
$cfg=['private_dir'=>$dir,'auth'=>['mode'=>'session'],'listeners'=>['uploads'=>true,'share_uploads'=>true,'copyright_contact'=>'copyright@example.org','hosts'=>['host'],'max_songs'=>3,'max_upload_mb'=>1]];
$db=echo_auth_db($cfg);$now=1800000000;$sess=[];
foreach (['ana','ben','host'] as $u) { $id=echo_user_add($db,$u,'a long enough password');$sess[$u]=echo_session_create($db,$id,'web','t',$now); }
function call(string $u,string $method,array $q,?array $body=null,array $h=[],array $files=[],array $form=[],?array $conf=null): array {
    global $cfg,$sess,$now;
    $req=['method'=>$method,'query'=>$q,'headers'=>$h+['host'=>'music.example.org','sec-fetch-site'=>'same-origin','x-echo-csrf'=>$sess[$u]['csrf']??'','content-type'=>$files?'multipart/form-data; boundary=x':'application/json'],
        'cookies'=>isset($sess[$u])?[ECHO_COOKIE=>$sess[$u]['token']]:[],'https'=>true,'addr'=>'192.0.2.1','remote_user'=>'','auth_type'=>'','sapi'=>'cli','now'=>$now,'body_reader'=>fn()=>json_encode($body)];
    $r=echo_listener_handle($conf??$cfg,$req,$files,$form,fn($p)=>true);
    return ['status'=>$r['status'],'error'=>json_decode($r['body'],true)['error']??null]+['b'=>json_decode($r['body'],true)];
}
$get=fn($u,$a,$id=null,$conf=null)=>call($u,'GET',['action'=>$a]+($id===null?[]:['id'=>$id]),null,[],[],[],$conf);
$post=fn($u,$a,$b=[],$h=[],$conf=null)=>call($u,'POST',['action'=>$a],$b,$h,[],[],$conf);
$me=fn($u)=>$get($u,'me')['b'];
$song=fn($t)=>['album'=>'demo','track'=>$t];
$who=fn($u)=>['mode'=>'session','user'=>'u'.$sess[$u]['user_id'],'name'=>$u,'kind'=>'web'];

// Access: signed in, session mode, CSRF.
ok($get('nobody','me')['status']===401,'signed out');
ok($get('ana','me',null,['auth'=>['mode'=>'basic'],'auth_user'=>'x']+$cfg)['status']===404,'off in basic mode');
ok($post('ana','favorite',$song('01-one')+['on'=>true],['x-echo-csrf'=>'bad'])['status']===403,'csrf');
ok($post('ana','favorite',$song('01-one')+['on'=>true],['sec-fetch-site'=>'cross-site'])['status']===403,'cross-site');
ok(call('ana','DELETE',['action'=>'me'])['status']===405,'method');

// Private by default.
$m=$me('ana');ok(!$m['profile']['listed'] && !$m['profile']['favorites'] && !$m['profile']['records'] && $m['profile']['id']===null,'private at first');
ok($get('ben','listeners')['b']['listeners']===[],'nobody listed');ok(!isset($m['review']),'review only for hosts');

// Favorites, history and the resume point.
foreach (['01-one','02-two'] as $t) ok($post('ana','favorite',$song($t)+['on'=>true])['status']===200,'favorite');
ok($post('ana','favorite',$song('99-none')+['on'=>true])['status']===404,'unknown song');
ok($post('ana','favorite',$song('01-one')+['on'=>true])['status']===200 && count($me('ana')['favorites'])===2,'favorite twice is one');
ok($post('ana','favorite',$song('01-one')+['on'=>false])['status']===200 && count($me('ana')['favorites'])===1,'unfavorite');
$post('ana','played',$song('01-one')+['position'=>0,'started'=>true]);$post('ana','played',$song('01-one')+['position'=>42.5]);
$m=$me('ana');ok(count($m['history'])===1 && $m['resume']['position']===42.5 && $m['resume']['track']==='01-one','history and resume');
$post('ana','history',['on'=>false]);$m=$me('ana');ok($m['history']===[] && $m['resume']===null && !$m['profile']['keepHistory'],'history off clears');
ok($post('ana','played',$song('01-one')+['position'=>5,'started'=>true])['b']['kept']===false && $me('ana')['history']===[] && $me('ana')['resume']===null,'nothing kept while off');
$post('ana','history',['on'=>true]);$post('ana','played',$song('03-three')+['position'=>1,'started'=>true]);

// Playlists: build, order, own only.
$pl=$post('ana','playlist-create',['title'=>"  Late\tnight  "])['b']['id'];ok($me('ana')['playlists'][0]['title']==='Late night','title cleaned');
foreach (['',str_repeat('x',81),"a\u{202E}b",7] as $bad) ok($post('ana','playlist-create',['title'=>$bad])['status']===400,'bad title');
foreach (['01-one','02-two','03-three'] as $t) ok($post('ana','playlist-add',['id'=>$pl]+$song($t))['status']===200,'add');
$items=fn($u='ana')=>$get($u,'playlist',$pl)['b']['items'];$order=fn()=>array_column($items(),'track');
ok($post('ana','playlist-move',['id'=>$pl,'item'=>$items()[2]['item'],'up'=>true])['status']===200 && $order()===['01-one','03-three','02-two'],'move up');
ok($post('ana','playlist-move',['id'=>$pl,'item'=>$items()[0]['item'],'up'=>true])['status']===404,'top cannot move up');
ok($post('ana','playlist-remove',['id'=>$pl,'item'=>$items()[0]['item']])['status']===200 && $order()===['03-three','02-two'],'remove');
ok($get('ben','playlist',$pl)['status']===404,'playlist private');
foreach (['rename','delete','share','add','remove','move'] as $a) ok($post('ben','playlist-'.$a,['id'=>$pl,'title'=>'x','on'=>true,'item'=>1]+$song('01-one'))['status']===404,"cannot $a another's playlist");
ok($post('ana','playlist-share',['id'=>$pl,'on'=>true])['error']==='not-listed','share needs a listed page');

// Listing.
$list=fn($u,$name,$f=false,$r=false)=>$post($u,'list-page',['name'=>$name,'favorites'=>$f,'records'=>$r]);
ok($list('ana','ANA')['error']==='account-name','not the account name');ok($list('ana','A n a')['error']==='account-name','nor a spaced copy');
ok($list('ana','.')['status']===400 && $post('ana','list-page',['name'=>'Second Side'])['status']===400,'choices must be explicit');
ok($list('ana','Second Side')['status']===200,'list');
ok($list('ben','second-side')['error']==='taken','look-alike name');
$l=$get('ben','listeners')['b']['listeners'];ok(count($l)===1 && $l[0]['name']==='Second Side' && $l[0]['favorites']===0,'listed, favorites hidden');
$pid=$l[0]['id'];$raw=json_encode($get('ben','listener',$pid)['b']);
foreach (['"ana"','history','resume','keepHistory','csrf','03-three','seen'] as $leak) ok(!str_contains($raw,$leak),"no $leak on a listed page");
$list('ana','Second Side',true);ok(count($get('ben','listener',$pid)['b']['favorites'])===1,'favorites once chosen');
ok($get('ben','listener',str_repeat('0',32))['b']===$get('ben','listener','zz')['b'],'unknown pages look the same');
$post('ana','playlist-share',['id'=>$pl,'on'=>true]);$v=$get('ben','playlist',$pl);
ok($v['status']===200 && $v['b']['by']==='Second Side' && !isset($v['b']['items'][0]['item']) && !isset($v['b']['artState']),'shared playlist');
ok($post('ben','playlist-add',['id'=>$pl]+$song('01-one'))['status']===404,'shared is read only');
$post('ana','unlist-page');ok($get('ben','listener',$pid)['status']===404 && $get('ben','playlist',$pl)['status']===404,'private again');
$list('ana','Second Side',true);$pid2=$get('ben','listeners')['b']['listeners'][0]['id'];
ok($pid2!==$pid && $get('ben','playlist',$pl)['status']===404,'relisting: new id, old shares stay off');
echo_user_disable($db,'ana',true);ok($get('ben','listeners')['b']['listeners']===[] && $get('ben','listener',$pid2)['status']===404,'disabled accounts vanish');
echo_user_disable($db,'ana',false);$sess['ana']=echo_session_create($db,(int)$sess['ana']['user_id'],'web','t',$now);

// Record labels never reach others.
$db->exec('CREATE TABLE wm_links (credential TEXT PRIMARY KEY, user_id INTEGER, label TEXT, created INTEGER)');
$db->exec('INSERT INTO wm_links VALUES (\'c\','.$sess['ana']['user_id'].',\'LP #0042\',1)');
ok($get('ben','listener',$pid2)['b']['records']===0,'records hidden');$list('ana','Second Side',true,true);
$v=$get('ben','listener',$pid2)['b'];ok($v['records']===1 && !str_contains(json_encode($v),'0042') && $me('ana')['records']===['LP #0042'],'record count only');

// File type checks run before any converter.
$file=function(string $data) use ($dir): array { $p=$dir.'/up'.bin2hex(random_bytes(4));file_put_contents($p,$data);return ['file'=>['tmp_name'=>$p,'error'=>UPLOAD_ERR_OK]]; };
$up=fn($u,$files,$form=[],$a='upload',$conf=null)=>call($u,'POST',['action'=>$a],null,[],$files,$form+['title'=>'Porch Take','own'=>'yes'],$conf);
foreach (['#EXTM3U',"ffconcat version 1.0\nfile /etc/passwd",'<html>','','PK'] as $bad) ok($up('ana',$file($bad))['error']==='audio','refuses '.substr($bad,0,8));
ok($up('ana',$file('ID3'),['own'=>''])['error']==='own','ownership tick');
ok($up('ana',$file('ID3'.str_repeat('x',1_000_001)))['status']===413,'size limit');
ok($up('ana',['file'=>['tmp_name'=>'','error'=>UPLOAD_ERR_INI_SIZE]])['status']===413,'php size limit');
$off=$cfg;$off['listeners']['uploads']=false;ok($up('ana',$file('ID3'),[],'upload',$off)['status']===404,'uploads off');

$ff=trim((string)shell_exec('command -v ffmpeg'));
if ($ff==='') $skipped[]='song uploads';
else {
    $src=$dir.'/src.m4a';exec(escapeshellarg($ff).' -v error -f lavfi -i sine=440:duration=3 -metadata title=Secret -metadata location=+43.5-071.6/ '.escapeshellarg($src));
    $r=$up('ana',$file((string)file_get_contents($src)));ok($r['status']===200 && abs($r['b']['duration']-3)<.2,'song added');$sid=$r['b']['id'];
    $mp3=(string)file_get_contents($dir.'/state/listener/audio/'.$sid.'.mp3');ok(!str_contains($mp3,'Secret') && !str_contains($mp3,'43.5') && !str_starts_with($mp3,'ID3'),'hidden details removed');
    ok(glob($dir.'/state/listener/audio/*.part')===[],'no leftovers');
    ok($up('ana',$file("RIFF\0\0\0\0WAVEjunk"))['error']==='audio' && count($me('ana')['uploads'])===1,'broken file refused');
    $can=fn($u)=>echo_upload_file($cfg,$who($u),$sid)!==null;
    ok($can('ana') && !$can('ben') && !$can('host'),'private: owner only, not even hosts');
    ok($post('ben','favorite',['album'=>'uploads','track'=>$sid,'on'=>true])['status']===404,'cannot reference a private song');
    foreach (['rename','delete','share'] as $a) ok($post('ben','song-'.$a,['id'=>$sid,'title'=>'x','on'=>true])['status']===404,"cannot $a another's song");
    $nos=$cfg;$nos['listeners']['copyright_contact']='';ok($post('ana','song-share',['id'=>$sid,'on'=>true],[],$nos)['error']==='share-off','no sharing without a contact');
    $post('ana','song-share',['id'=>$sid,'on'=>true]);ok(!$can('ben') && $can('host') && $me('ana')['uploads'][0]['state']==='waiting','waiting: host can listen');
    ok($post('ben','host-review',['kind'=>'song','id'=>$sid,'title'=>'Porch Take','approve'=>true])['status']===403,'only hosts approve');
    ok(count($me('host')['review'])===1,'review list');
    ok($post('host','host-review',['kind'=>'song','id'=>$sid,'title'=>'Old title','approve'=>true])['status']===409,'approval is for the title seen');
    ok($post('host','host-review',['kind'=>'song','id'=>$sid,'title'=>'Porch Take','approve'=>true])['status']===200 && $can('ben'),'approved');
    ok(count($get('ben','listener',$pid2)['b']['songs'])===1,'on the listed page');
    $post('ben','favorite',['album'=>'uploads','track'=>$sid,'on'=>true]);ok(($me('ben')['favorites'][0]['by']??'')==='Second Side','shared song in favorites');
    $post('ana','song-rename',['id'=>$sid,'title'=>'New name']);ok(!$can('ben') && $me('ben')['favorites']===[],'rename goes back to review');
    $post('host','host-review',['kind'=>'song','id'=>$sid,'title'=>'New name','approve'=>true]);
    ok(!isset(echo_upload_file(['listeners'=>['uploads'=>true]]+$cfg,$who('ben'),$sid)['path']),'turning sharing off hides it');
    $post('host','host-remove-song',['id'=>$sid]);ok(!$can('ben') && $can('ana'),'takedown');
    $post('ana','song-share',['id'=>$sid,'on'=>false]);ok($post('ana','song-share',['id'=>$sid,'on'=>true])['error']==='refused','takedown sticks');
    $post('ana','unlist-page');$list('ana','Second Side',true);ok($post('ana','song-share',['id'=>$sid,'on'=>true])['error']==='refused','also after relisting');

    // Albums hold own songs; sharing one asks for its songs.
    $s2=$up('ana',$file((string)file_get_contents($src)),['title'=>'Two'])['b']['id'];
    $al=$post('ana','playlist-create',['title'=>'Porch tapes','kind'=>'album'])['b']['id'];
    ok($post('ana','playlist-add',['id'=>$al]+$song('01-one'))['error']==='own-songs','album: own songs only');
    $post('ana','playlist-add',['id'=>$al,'album'=>'uploads','track'=>$s2]);$post('ana','playlist-share',['id'=>$al,'on'=>true]);
    $states=array_column($me('ana')['uploads'],'state','id');ok($states[$s2]==='waiting' && $states[$sid]==='refused','album share asks for its songs');
    ok($get('ben','playlist',$al)['b']['items']===[],'unapproved songs left out');
    ok($up('ana',$file((string)file_get_contents($src)),['title'=>'Three'])['status']===200 && $up('ana',$file((string)file_get_contents($src)),['title'=>'Four'])['error']==='limit','song limit');

    if (!function_exists('imagecreatetruecolor')) $skipped[]='artwork';
    else {
        $im=imagecreatetruecolor(300,200);imagefill($im,0,0,imagecolorallocate($im,200,30,30));ob_start();imagejpeg($im);$jpg=(string)ob_get_clean();
        $jpg=substr($jpg,0,2)."\xFF\xE1\x00\x10Exif\0\0GPS-HERE".substr($jpg,2).'TRAILER';
        ok($up('ana',$file('<svg/>'),['for'=>'song','id'=>$s2],'art')['error']==='image','svg refused');
        ok($up('ben',$file($jpg),['for'=>'song','id'=>$s2],'art')['status']===404,"cannot set another's artwork");
        $art=$up('ana',$file($jpg),['for'=>'song','id'=>$s2],'art')['b']['art'];$path=echo_art_file($cfg,$who('ana'),$art);$data=(string)file_get_contents((string)$path);
        ok(getimagesize($path)[0]===640 && getimagesize($path)[1]===640 && !str_contains($data,'GPS-HERE') && !str_contains($data,'TRAILER'),'square, re-encoded');
        $sees=fn($u,$a)=>echo_art_file($cfg,$who($u),$a)!==null;
        ok(!$sees('ben',$art) && $sees('host',$art),'artwork waits for review');
        ok($post('host','host-review',['kind'=>'song-art','id'=>$s2,'art'=>str_repeat('0',32),'approve'=>true])['status']===409,'approval is for the image seen');
        $post('host','host-review',['kind'=>'song','id'=>$s2,'title'=>'Two','approve'=>true]);$b=$get('ben','listener',$get('ben','listeners')['b']['listeners'][0]['id'])['b'];
        ok(count($b['songs'])===1 && $b['songs'][0]['art']===null,'song without its unapproved artwork');
        $post('host','host-review',['kind'=>'song-art','id'=>$s2,'art'=>$art,'approve'=>true]);ok($sees('ben',$art),'approved artwork');
        $new=$up('ana',$file($jpg),['for'=>'song','id'=>$s2],'art')['b']['art'];ok($new!==$art && !is_file((string)$path) && !$sees('ben',$new),'a new image is reviewed again');
        $post('host','host-review',['kind'=>'song-art','id'=>$s2,'art'=>$new,'approve'=>true]);
        $la=$up('ana',$file($jpg),['for'=>'playlist','id'=>$al],'art')['b']['art'];ok(!$sees('ben',$la),'album artwork waits');
        $post('host','host-review',['kind'=>'list-art','id'=>$al,'art'=>$la,'approve'=>true]);ok($get('ben','playlist',$al)['b']['art']===$la,'album artwork shown');
        $post('ana','unlist-page');ok(!$sees('ben',$new) && !$sees('ben',$la) && !echo_upload_file($cfg,$who('ben'),$s2),'going private hides files too');
        $post('ana','art-remove',['for'=>'playlist','id'=>$al]);ok(!is_file($dir.'/state/listener/art/'.$la.'.jpg'),'artwork removed');
    }
    $post('ana','song-delete',['id'=>$s2]);ok(!is_file($dir.'/state/listener/audio/'.$s2.'.mp3') && $get('ana','playlist',$al)['b']['items']===[],'delete removes file and references');
}

// Host unlisting is final until the host's database flag is cleared.
$list('ana','Second Side');$post('host','host-unlist',['id'=>$get('ben','listeners')['b']['listeners'][0]['id']]);
ok($get('ben','listeners')['b']['listeners']===[] && $list('ana','Second Side')['error']==='blocked','host unlist');

// Password change: needs the current one, keeps this session, ends the others.
$pw=function(string $old,string $new) use ($cfg,$now) { global $sess;return echo_auth_handle($cfg,['method'=>'POST','query'=>['action'=>'password'],'headers'=>['host'=>'h','sec-fetch-site'=>'same-origin','x-echo-csrf'=>$sess['ben']['csrf'],'content-type'=>'application/json'],
    'cookies'=>[ECHO_COOKIE=>$sess['ben']['token']],'https'=>true,'addr'=>'192.0.2.9','remote_user'=>'','auth_type'=>'','sapi'=>'cli','now'=>$now,'body_reader'=>fn()=>json_encode(['current'=>$old,'password'=>$new])])['status']; };
$otherDev=echo_session_create($db,(int)$sess['ben']['user_id'],'bearer','phone',$now);
ok($pw('wrong','another long password')===403 && $pw('a long enough password','short')===400 && $pw('a long enough password','another long password')===200,'password change');
ok(echo_session_lookup($db,$otherDev['token'],'bearer',$now)===null && echo_session_lookup($db,$sess['ben']['token'],'web',$now)!==null,'other devices signed out');
for ($i=0;$i<8;$i++) $last=$pw('wrong','another long password');ok($pw('wrong','x')===429,'password guesses limited');

ok(echo_gate_resolve('/echo/listener.js')[1]===true && echo_gate_resolve('/echo/me/')===['me/index.html',false] && echo_gate_resolve('/echo/listener.php')===null,'gate');
echo json_encode(['listenerAssertions'=>$n,'skipped'=>$skipped])."\n";
