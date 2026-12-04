<?php
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
declare(strict_types=1);
require_once __DIR__.'/auth.php';
/* Listener identity from the shared Echo config (ECHO_CONFIG or config/echo.json): the Basic-auth
 * user in "basic" mode, or a signed-in listener session in "session" mode (server/identity.php). */
function echo_listener(): ?array {
    $path=getenv('ECHO_CONFIG') ?: dirname(__DIR__).'/config/echo.json';
    $raw=@file_get_contents($path);$cfg=$raw===false?null:json_decode($raw,true,16);
    if (!is_array($cfg)||!is_string($cfg['private_dir']??null))return null;
    require_once rtrim($cfg['private_dir'],'/').'/identity.php';
    try {return echo_identity($cfg,echo_request());} catch (Throwable) {return null;}
}
function echo_admin(string $config): void {
    header('Cache-Control: private, no-store');header('X-Content-Type-Options: nosniff');header('Referrer-Policy: no-referrer');header('X-Frame-Options: DENY');header('Content-Security-Policy: default-src \'none\'; script-src \'self\'; style-src \'self\'; font-src \'self\'; img-src \'self\' blob:; connect-src \'self\'; frame-src \'self\'; form-action \'self\'; base-uri \'none\'; frame-ancestors \'none\'');
    $fail=function(int $status,string $error): never {http_response_code($status);header('Content-Type: application/json');echo json_encode(['error'=>$error]);exit;};
    if (!echo_listener())$fail(403,'Listening authentication and HTTPS required');
    if (!is_file($config))$fail(503,'Owner editor locked: secure runtime not configured');
    $c=json_decode(file_get_contents($config),true,32,JSON_THROW_ON_ERROR);
    if (!is_dir($c['state'].'/sessions'))$fail(503,'Owner editor locked: session storage not configured');
    ini_set('session.use_strict_mode','1');ini_set('session.use_only_cookies','1');ini_set('session.gc_maxlifetime','1800');
    session_name('__Secure-echo_owner');session_save_path($c['state'].'/sessions');session_set_cookie_params(['lifetime'=>0,'path'=>'/echo/admin/','secure'=>true,'httponly'=>true,'samesite'=>'Strict']);session_start();
    $_SESSION['csrf']??=bin2hex(random_bytes(32));$action=$_GET['action']??'shell';
    $principal=echo_owner_principal($_SESSION,$c['owner']);
    if (!$principal && isset($_SESSION['principal'])) {unset($_SESSION['principal'],$_SESSION['issued'],$_SESSION['seen']);session_regenerate_id(true);$_SESSION['csrf']=bin2hex(random_bytes(32));}
    if ($principal)$_SESSION['seen']=time();
    if (($_SERVER['REQUEST_METHOD']??'')==='POST') {
        if (!hash_equals($_SESSION['csrf'],$_SERVER['HTTP_X_CSRF_TOKEN']??$_POST['csrf']??''))$fail(403,'CSRF rejected');
        if (isset($_SERVER['HTTP_ORIGIN']) && $_SERVER['HTTP_ORIGIN']!==$c['origin'])$fail(403,'Origin rejected');
    }
    $rpc=function(array $q)use($c,$principal,$fail): array {
        $q['_actor']=$principal['subject']??'unauthorized';
        $pipes=[];$proc=proc_open([$c['python'],__DIR__.'/core.py',$c['engineConfig']],[0=>['pipe','r'],1=>['pipe','w'],2=>['file',$c['state'].'/backend-errors.log','a']],$pipes,null,['PATH'=>'/usr/bin:/bin','PYTHONNOUSERSITE'=>'1']);
        if (!is_resource($proc))$fail(503,'Engine unavailable');
        fwrite($pipes[0],json_encode($q,JSON_THROW_ON_ERROR));fclose($pipes[0]);stream_set_timeout($pipes[1],60);$out=stream_get_contents($pipes[1],2000000);fclose($pipes[1]);$exit=proc_close($proc);
        $r=json_decode($out,true);if (!$r || $exit!==0)$fail(503,'Private engine failed; operator review required');if($r['status']!==200)$fail($r['status'],$r['error']);return $r['result'];
    };
    $json=function($v):never {header('Content-Type: application/json');echo json_encode($v,JSON_THROW_ON_ERROR);exit;};
    if ($action==='session' && $_SERVER['REQUEST_METHOD']==='GET')$json(['csrf'=>$_SESSION['csrf'],'owner'=>$principal!==null,'provisioned'=>is_file($c['owner'])]);
    if ($action==='login' && $_SERVER['REQUEST_METHOD']==='POST') {
        if ((int)($_SERVER['CONTENT_LENGTH']??0)>4096)$fail(413,'Login too large');
        $q=json_decode(file_get_contents('php://input'),true)??[];
        // Host-wide bounded rate limit, not just a disposable browser cookie.
        $f=fopen($c['state'].'/login-rate.json','c+');flock($f,LOCK_EX);$rate=json_decode(stream_get_contents($f),true)?:['since'=>time(),'count'=>0];if(time()-$rate['since']>300)$rate=['since'=>time(),'count'=>0];$rate['count']++;ftruncate($f,0);rewind($f);fwrite($f,json_encode($rate));fflush($f);flock($f,LOCK_UN);fclose($f);if($rate['count']>12)$fail(429,'Login temporarily rate limited');
        $p=(new EchoLocalOwner($c['owner']))->verify((string)($q['name']??''),(string)($q['password']??''));
        if (!$p)$fail(403,'Owner authentication failed');session_regenerate_id(true);$_SESSION=['principal'=>$p,'issued'=>time(),'seen'=>time(),'csrf'=>bin2hex(random_bytes(32))];$json(['owner'=>true,'csrf'=>$_SESSION['csrf']]);
    }
    if ($action==='logout' && $_SERVER['REQUEST_METHOD']==='POST') {$_SESSION=[];session_regenerate_id(true);session_destroy();setcookie('__Secure-echo_owner','',['expires'=>1,'path'=>'/echo/admin/','secure'=>true,'httponly'=>true,'samesite'=>'Strict']);$json(['owner'=>false]);}
    if ($action==='shell' && $_SERVER['REQUEST_METHOD']==='GET') {header('Content-Type: text/html; charset=utf-8');readfile(__DIR__.'/shell.html');return;}
    if (in_array($action,['ui.js','ui.css'],true) && $_SERVER['REQUEST_METHOD']==='GET') {header('Content-Type: '.($action==='ui.js'?'text/javascript':'text/css'));readfile(__DIR__.'/'.$action);return;}
    if (!$principal)$fail(403,'Separate owner session required');
    if ($action==='asset' && $_SERVER['REQUEST_METHOD']==='GET') {
        $asset=$_GET['asset']??'';
        if(!preg_match('/\A[a-f0-9]{64}\z/D',$asset))$fail(400,'Invalid asset');
        $draft=$rpc(['op'=>'get']);$known=false;$png=false;
        foreach($draft['library']['albums'] as $album)if(($album['cover']['asset']??'')===$asset){$known=true;$png=($album['cover']['format']??'')==='original-png';}
        $path=$c['state'].'/assets/'.$asset.($png?'.png':'-320.jpg');
        if(!$known || is_link($path) || !is_file($path))$fail(404,'Draft cover not found');
        header('Content-Type: '.($png?'image/png':'image/jpeg'));readfile($path);return;
    }
    if ($action==='preview' && $_SERVER['REQUEST_METHOD']==='GET') {
        header('X-Frame-Options: SAMEORIGIN');header("Content-Security-Policy: default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'");
        $rid=$_GET['revision']??'';$file=$_GET['file']??'';
        if(!preg_match('/\A[a-f0-9]{32}\z/D',$rid) || !preg_match('/\A[a-zA-Z0-9._\/-]+\z/D',$file) || str_contains($file,'..'))$fail(400,'Invalid preview path');
        $root=realpath($c['state'].'/releases/'.$rid.'/site');$path=$root?realpath($root.'/'.$file):false;
        $mime=['html'=>'text/html; charset=utf-8','css'=>'text/css','js'=>'text/javascript','json'=>'application/json','png'=>'image/png','jpg'=>'image/jpeg'];$ext=pathinfo($file,PATHINFO_EXTENSION);
        if(!$path || !str_starts_with($path,$root.'/') || !is_file($path) || !isset($mime[$ext]))$fail(404,'Preview not found');
        header('Content-Type: '.$mime[$ext]);
        if($ext==='html'){
            $body=file_get_contents($path);
            // Real generated artifact; owner-only resources, no scripts, playback or navigation outside preview.
            $body=preg_replace('~<script\b[^>]*>.*?</script>~s','',$body);
            $body=str_replace('<body>','<body><aside role="status">DRAFT PREVIEW — NOT PUBLISHED. No autoplay.</aside>',$body);
            $body=preg_replace_callback('~(href|src)="/echo/([^"]*)"~',function($m)use($rid){$p=$m[2];if($p===''||str_ends_with($p,'/'))$p.='index.html';return $m[1].'="?action=preview&amp;revision='.$rid.'&amp;file='.rawurlencode($p).'"';},$body);
            echo $body;
        }else readfile($path);return;
    }
    if($action==='get' && $_SERVER['REQUEST_METHOD']==='GET')$json($rpc(['op'=>'get']));
    if($action==='history' && $_SERVER['REQUEST_METHOD']==='GET')$json($rpc(['op'=>'history']));
    if($action!=='operate' || $_SERVER['REQUEST_METHOD']!=='POST')$fail(405,'Method not allowed');
    if((int)($_SERVER['CONTENT_LENGTH']??0)>11000000)$fail(413,'Request too large');
    if(isset($_FILES['cover'])) {
        $u=$_FILES['cover'];if($u['error']!==UPLOAD_ERR_OK || $u['size']>8000000 || !is_uploaded_file($u['tmp_name']))$fail(422,'Upload rejected');
        $q=['op'=>'upload','revision'=>$_POST['revision']??'','data'=>base64_encode(file_get_contents($u['tmp_name'])),'crop'=>json_decode($_POST['crop']??'null',true),'mode'=>$_POST['mode']??'jpeg-crop','alt'=>$_POST['alt']??'','credit'=>$_POST['credit']??''];
    }else $q=json_decode(file_get_contents('php://input'),true,128,JSON_THROW_ON_ERROR);
    if(!is_array($q) || !in_array($q['op']??'',['save','import','restore','upload','preview','publish'],true))$fail(400,'Operation rejected');
    if(!in_array($q['op']==='publish'?'echo:publish':'echo:edit',$principal['capabilities'],true))$fail(403,'Capability rejected');
    $json($rpc($q));
}
