<?php
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Private backend. Never derive a filesystem path from request parameters. */
declare(strict_types=1);
function echo_signature(string $key,string $album,string $track,string $purpose,string $version,int $expires): string {
    return hash_hmac('sha256',implode("\n",['echo-audio-v1',$album,$track,$purpose,$version,(string)$expires]),$key);
}
function echo_allowed(array $m,array $a,array $t): bool {
    foreach ([$m,$a,$t] as $level) if (array_key_exists('downloadsEnabled',$level) && !is_bool($level['downloadsEnabled'])) return false;
    return $t['downloadsEnabled'] ?? $a['downloadsEnabled'] ?? $m['downloadsEnabled'] ?? false;
}
/* $upload maps an uploaded song's id to ['version','path'] when this listener may hear it, else null. */
function echo_delivery(string $private,?array $who,?callable $upload=null): void {
    header('Cache-Control: private, no-store'); header('Referrer-Policy: no-referrer'); header('X-Content-Type-Options: nosniff');
    $fail=function(int $code) { http_response_code($code); header('Content-Length: 0'); exit; };
    if (!in_array($_SERVER['REQUEST_METHOD'],['GET','HEAD'],true)) {header('Allow: GET, HEAD');$fail(405);}
    // $who comes from echo_identity(): Apache Basic state or a server-side session, never a header claim.
    if (!$who) {header('WWW-Authenticate: Bearer');$fail(401);}
    // Owner publication atomically switches a shared release symlink. PHP workers
    // retain realpath caches across requests; discard them before following policy.
    clearstatcache(true);
    $m=json_decode(file_get_contents($private.'/manifest.json'),true,512,JSON_THROW_ON_ERROR);
    $q=$_GET;
    foreach ($q as $k=>$v) if (!is_string($v) || !in_array($k,['action','album','track','purpose','version','expires','sig'],true)) $fail(400);
    foreach (['album','track'] as $k) if (!preg_match('/\A[a-z0-9]+(?:-[a-z0-9]+)*\z/D',$q[$k]??'')) $fail(400);
    // "uploads" is a reserved album id: listener songs, checked again on every request (server/listener.php).
    $own=$q['album']==='uploads';
    if ($own) {$a=[];$t=$upload?$upload($q['track']):null;if ($t) $t['downloadsEnabled']=false;}
    else {$a=$m['albums'][$q['album']]??null; $t=$a['tracks'][$q['track']]??null;}
    if (!$t) $fail(404);
    $purpose=$q['purpose']??'stream'; if (!in_array($purpose,['stream','download'],true)) $fail(400);
    $allowed=echo_allowed($m,$a,$t);
    if ($purpose==='download' && !$allowed) $fail(403);
    $key=file_get_contents($private.'/signing.key'); if (strlen($key)!==32) $fail(503);
    $key=echo_grant_key($key,$who);
    if (($q['action']??'')==='issue') {
        if (array_diff(array_keys($q),['action','album','track','purpose'])) $fail(400);
        $expires=time()+600; $v=$t['version'];
        $params=['album'=>$q['album'],'track'=>$q['track'],'purpose'=>$purpose,'version'=>$v,'expires'=>$expires,'sig'=>echo_signature($key,$q['album'],$q['track'],$purpose,$v,$expires)];
        $body=json_encode(['url'=>'/echo/audio.php?'.http_build_query($params,'','&',PHP_QUERY_RFC3986),'expires'=>$expires,'downloadsEnabled'=>$allowed],JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR);
        header('Content-Type: application/json');header('Content-Length: '.strlen($body));if ($_SERVER['REQUEST_METHOD']==='GET') echo $body;return;
    }
    if (isset($q['action']) || count($q)!==6 || !preg_match('/\A[0-9]{10}\z/D',$q['expires']??'') || !preg_match('/\A[a-f0-9]{64}\z/D',$q['sig']??'') || ($q['version']??'')!==$t['version']) $fail(403);
    $expires=(int)$q['expires']; if ($expires<time() || $expires>time()+600 || !hash_equals(echo_signature($key,$q['album'],$q['track'],$purpose,$t['version'],$expires),$q['sig'])) $fail(403);
    // Manifest is root-owned, but constrain even its filenames and resolve symlinks defensively.
    if (!$own && !preg_match('/\A[a-z0-9-]+\/[a-z0-9-]+\.mp3\z/D',$t['file'])) $fail(503);
    $path=realpath($own?$t['path']:$private.'/audio/'.$t['file']);$base=realpath($private.($own?'/state/listener/audio':'/audio')).'/';
    if (!$path || !str_starts_with($path,$base) || !is_file($path)) $fail(404);
    $f=fopen($path,'rb');if (!$f) $fail(503);$n=fstat($f)['size'];$start=0;$end=$n-1;
    header('Accept-Ranges: bytes');header('Content-Type: audio/mpeg');
    if ($purpose==='download') header('Content-Disposition: attachment; filename="'.$q['album'].'-'.$q['track'].'-64k-mono.mp3"');
    if (isset($_SERVER['HTTP_RANGE'])) {
        $range=$_SERVER['HTTP_RANGE'];
        if (strlen($range)>100 || !preg_match('/\Abytes=([0-9]*)-([0-9]*)\z/D',$range,$r) || ($r[1]===''&&$r[2]==='')) {header('Content-Range: bytes */'.$n);$fail(416);}
        if ($r[1]==='') {$suffix=(int)$r[2];if ($suffix<=0) {header('Content-Range: bytes */'.$n);$fail(416);} $start=max(0,$n-$suffix);}
        else {$start=(int)$r[1];$end=$r[2]===''?$n-1:min($n-1,(int)$r[2]);}
        if ($start>=$n || $start>$end) {header('Content-Range: bytes */'.$n);$fail(416);}
        http_response_code(206);header("Content-Range: bytes $start-$end/$n");
    }
    $left=$end-$start+1;header('Content-Length: '.$left);
    if ($_SERVER['REQUEST_METHOD']==='HEAD') {fclose($f);return;}
    // No sessions or shared cursors; each request owns its handle for concurrent seeks.
    ini_set('zlib.output_compression','0');while(ob_get_level()) ob_end_clean();fseek($f,$start);
    while($left>0&&!connection_aborted()) {$chunk=fread($f,min(65536,$left));if($chunk===false||$chunk==='')break;echo $chunk;$left-=strlen($chunk);}fclose($f);
}
