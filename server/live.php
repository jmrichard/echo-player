<?php
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
declare(strict_types=1);
/* Stateless, bounded reflection of one existing HLS program. No URL input. */
function live_sig(string $key,string $kind,string $name,int $expiry): string {
    return hash_hmac('sha256',implode("\n",['echo-live-v1','radio',$kind,$name,'pitv-hls-v1',(string)$expiry]),$key);
}
function live_url(string $key,string $kind,string $name,int $expiry): string {
    return '/echo/audio.php?'.http_build_query(['station'=>'radio','kind'=>$kind,'name'=>$name,'version'=>'pitv-hls-v1','expires'=>$expiry,'sig'=>live_sig($key,$kind,$name,$expiry)],'','&',PHP_QUERY_RFC3986);
}
function live_validate(array $q,string $key,int $now): void {
    if (count($q)!==6 || array_diff(array_keys($q),['station','kind','name','version','expires','sig'])) {
        // Exactly six fields plus station; no caller-selected source, purpose or URL.
        throw new RuntimeException('query',403);
    }
    foreach($q as $v) if(!is_string($v)) throw new RuntimeException('query',403);
    if (($q['station']??'')!=='radio'||($q['version']??'')!=='pitv-hls-v1'||!preg_match('/\A[0-9]{10}\z/D',$q['expires']??'')||!preg_match('/\A[a-f0-9]{64}\z/D',$q['sig']??'')) throw new RuntimeException('grant',403);
    $kind=$q['kind']??'';$name=$q['name']??'';
    if (!(($kind==='playlist'&&($name==='stream.m3u8'||$name==='live-meta.m3u8'))||($kind==='segment'&&preg_match('/\Aseg_[0-9]{1,16}\.ts\z/D',$name))||($kind==='metadata'&&$name==='status')||($kind==='art'&&$name==='art.png'))) throw new RuntimeException('resource',403);
    $e=(int)$q['expires'];
    if($e<$now||$e>$now+180||!hash_equals(live_sig($key,$kind,$name,$e),$q['sig'])) throw new RuntimeException('grant',403);
}
function live_manifest(string $body,string $key,int $expiry): string {
    if(strlen($body)>32768||!str_starts_with($body,"#EXTM3U\n")) throw new RuntimeException('manifest',502);
    $out=[];$segments=0;$ranges=0;
    $iso='[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\\.[0-9]{3}Z';
    foreach(explode("\n",trim($body)) as $line) {
        $line=trim($line);
        if($line==='') continue;
        if($line[0]!=='#') {
            if(!preg_match('/\Aseg_[0-9]{1,16}\.ts\z/D',$line)||++$segments>16) throw new RuntimeException('uri',502);
            $out[]=live_url($key,'segment',$line,$expiry);continue;
        }
        // Reject master playlists, encryption, maps, byte ranges and every URI-bearing tag.
        if(strlen($line)>512) throw new RuntimeException('tag',502);
        // Timed metadata from lobster-hls-meta.py: exact attribute order, quoted values, fixed CLASS.
        if(preg_match('/\A#EXT-X-PROGRAM-DATE-TIME:'.$iso.'\z/D',$line)){$out[]=$line;continue;}
        if(preg_match('/\A#EXT-X-DATERANGE:ID="[A-Za-z0-9._-]{1,64}",CLASS="lobster\.insert",START-DATE="'.$iso.'"(?:,END-DATE="'.$iso.'")?(?:,X-TITLE="[A-Za-z0-9 .,:;!?\'()&\/+_#@-]{1,120}")?\z/D',$line)){
            if(++$ranges>16) throw new RuntimeException('tag',502);
            $out[]=$line;continue;
        }
        if(!preg_match('/\A(?:#EXTM3U|#EXT-X-VERSION:[1-7]|#EXT-X-TARGETDURATION:[1-9][0-9]?|#EXT-X-MEDIA-SEQUENCE:[0-9]{1,16}|#EXTINF:[0-9]{1,2}(?:\.[0-9]{1,6})?,|#EXT-X-DISCONTINUITY|#EXT-X-ENDLIST|#EXT-X-INDEPENDENT-SEGMENTS)\z/D',$line)) throw new RuntimeException('tag',502);
        $out[]=$line;
    }
    if(!$segments) throw new RuntimeException('empty',502);
    return implode("\n",$out)."\n";
}
function live_metadata(string $body): string {
    $d=json_decode($body,true,32,JSON_THROW_ON_ERROR);$out=[];
    foreach(['title'=>'active_title','artist'=>'active_artist','source'=>'active_source'] as $key=>$source) $out[$key]=is_string($d[$source]??null)?preg_replace('/^(.{0,300}).*$/us','$1',$d[$source]):'';
    $out['playing']=($d['active_playing']??false)===true;
    return json_encode($out,JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR);
}
function live_fetch(string $upstream,string $kind,string $name): string {
    if(!preg_match('#\Ahttp://[A-Za-z0-9.-]+(?::[0-9]{1,5})?\z#D',$upstream))throw new RuntimeException('upstream',503);
    $paths=['playlist'=>'/hls/'.$name,'segment'=>'/hls/'.$name,'metadata'=>'/api/status','art'=>'/art.png'];
    $caps=['playlist'=>32768,'segment'=>1048576,'metadata'=>65536,'art'=>1048576];$body='';$cap=$caps[$kind];
    $ch=curl_init($upstream.$paths[$kind]);
    curl_setopt_array($ch,[CURLOPT_FOLLOWLOCATION=>false,CURLOPT_CONNECTTIMEOUT_MS=>1500,CURLOPT_TIMEOUT_MS=>4000,CURLOPT_PROTOCOLS=>CURLPROTO_HTTP,CURLOPT_PROXY=>'',CURLOPT_WRITEFUNCTION=>function($ch,$chunk)use(&$body,$cap){if(strlen($body)+strlen($chunk)>$cap)return 0;$body.=$chunk;return strlen($chunk);}]);
    $ok=curl_exec($ch);$status=curl_getinfo($ch,CURLINFO_RESPONSE_CODE);curl_close($ch);
    // live-meta.m3u8 carries the same segments; until lobster-hls-meta runs, serve stream.m3u8.
    if($status===404&&$kind==='playlist'&&$name==='live-meta.m3u8')return live_fetch($upstream,$kind,'stream.m3u8');
    if($status===404)throw new RuntimeException('gone',404);
    if($ok===false||$status!==200)throw new RuntimeException('upstream',503);
    if($kind==='art'&&(!str_starts_with($body,"\x89PNG\r\n\x1a\n")||!($size=@getimagesizefromstring($body))||$size[0]>2048||$size[1]>2048))throw new RuntimeException('art',502);
    return $body;
}
function echo_live(string $private,string $authUser,string $upstream): void {
    header('Cache-Control: private, no-store');header('Referrer-Policy: no-referrer');header('X-Content-Type-Options: nosniff');
    try {
        if(!in_array($_SERVER['REQUEST_METHOD'],['GET','HEAD'],true))throw new RuntimeException('method',405);
        if(PHP_SAPI!=='apache2handler'||$authUser===''||($_SERVER['REMOTE_USER']??'')!==$authUser||strtolower($_SERVER['AUTH_TYPE']??'')!=='basic'||($_SERVER['HTTPS']??'')!=='on')throw new RuntimeException('auth',403);
        $q=$_GET;foreach($q as $v)if(!is_string($v))throw new RuntimeException('query',400);
        $key=file_get_contents($private.'/signing.key');if(strlen($key)!==32)throw new RuntimeException('key',503);
        if(($q['action']??'')==='issue') {
            if($q!==['station'=>'radio','action'=>'issue'])throw new RuntimeException('station',400);
            $expiry=time()+180;$out=['expires'=>$expiry,'downloadsEnabled'=>false];
            foreach(['playlist'=>'live-meta.m3u8','metadata'=>'status','art'=>'art.png'] as $kind=>$name)$out[$kind]=live_url($key,$kind,$name,$expiry);
            $body=json_encode($out,JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR);$mime='application/json';
        } else {
            live_validate($q,$key,time());$kind=$q['kind'];$body=live_fetch($upstream,$kind,$q['name']);
            if($kind==='playlist')$body=live_manifest($body,$key,time()+180);
            if($kind==='metadata')$body=live_metadata($body);
            $mime=['playlist'=>'application/vnd.apple.mpegurl','segment'=>'video/mp2t','metadata'=>'application/json','art'=>'image/png'][$kind];
        }
        header('Content-Type: '.$mime);header('Content-Length: '.strlen($body));if($_SERVER['REQUEST_METHOD']==='GET')echo $body;
    } catch(Throwable $e) { $code=$e->getCode();http_response_code(in_array($code,[400,403,404,405,502,503],true)?$code:503);header('Content-Length: 0'); }
}
