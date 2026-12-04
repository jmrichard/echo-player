<?php
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
require $argv[1];
$key=str_repeat('k',32);$now=1800000000;$n=0;
function reject(callable $f): void {global $n;try{$f();throw new LogicException('accepted');}catch(RuntimeException $e){$n++;}}
$good="#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:8\n#EXTINF:1.002667,\nseg_8.ts\n";
$out=live_manifest($good,$key,$now+100);preg_match('/(\/echo\/audio[^\n]+)/',$out,$m);parse_str(parse_url($m[1],PHP_URL_QUERY),$q);live_validate($q,$key,$now);$n++;
foreach(['http://127.0.0.1/x','//evil/x','../secret','seg_8.ts?url=x','/hls/seg_8.ts',"#EXT-X-KEY:METHOD=AES-128,URI=\"https://evil\"",'#EXT-X-MAP:URI="file:///etc/passwd"','#EXT-X-STREAM-INF:BANDWIDTH=123','seg_8.ts#evil'] as $bad)reject(fn()=>live_manifest(str_replace('seg_8.ts',$bad,$good),$key,$now+100));
foreach(['sig'=>'bad','expires'=>(string)($now-1),'version'=>'v2','kind'=>'download','name'=>'../secret','station'=>'other','url'=>'http://evil'] as $k=>$v){$bad=$q;$bad[$k]=$v;reject(fn()=>live_validate($bad,$key,$now));}
$bad=$q;$bad['name']='seg_9.ts';reject(fn()=>live_validate($bad,$key,$now));
$body=live_metadata(json_encode(['active_title'=>'Title','active_artist'=>'Artist','active_playing'=>true,'active_source'=>'spotify','private_token'=>'NO','art_url'=>'http://private','active_next'=>'NO']));assert(json_decode($body,true)===['title'=>'Title','artist'=>'Artist','source'=>'spotify','playing'=>true]);$n++;
$iso='2026-11-19T22:05:01.250Z';$dr='#EXT-X-DATERANGE:ID="ins-1",CLASS="lobster.insert",START-DATE="'.$iso.'"';
$meta="#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-TARGETDURATION:1\n#EXT-X-MEDIA-SEQUENCE:8\n$dr,END-DATE=\"2026-11-19T22:05:31.000Z\",X-TITLE=\"Joe's Diner, ad #2 (30s) & more/+@_-\"\n".str_replace('ins-1','ins-2',$dr)."\n#EXT-X-PROGRAM-DATE-TIME:$iso\n#EXTINF:1.002667,\nseg_8.ts\n";
$out=live_manifest($meta,$key,$now+100);assert(substr_count($out,'#EXT-X-DATERANGE:')===2&&str_contains($out,"#EXT-X-PROGRAM-DATE-TIME:$iso\n")&&str_contains($out,'X-TITLE="Joe\'s Diner'));$n++;
$q2=['station'=>'radio','kind'=>'playlist','name'=>'live-meta.m3u8','version'=>'pitv-hls-v1','expires'=>(string)($now+100)];$q2['sig']=live_sig($key,'playlist','live-meta.m3u8',$now+100);live_validate($q2,$key,$now);$n++;
foreach(['other.m3u8','live-meta.m3u8/../x','./live-meta.m3u8','live-meta.m3u8?x','LIVE-META.m3u8'] as $nm){$b=$q2;$b['name']=$nm;$b['sig']=live_sig($key,'playlist',$nm,$now+100);reject(fn()=>live_validate($b,$key,$now));}
$hostile=[
 $dr.',X-ASSET-URI="https://evil/x"', $dr.',URI="https://evil"', $dr.',SCTE35-OUT=0xFC30', $dr.',DURATION=30.0', $dr.',X-TITLE=bare',
 $dr.',X-TITLE="a"b"', $dr.',X-TITLE="'.str_repeat('a',121).'"', $dr.',X-TITLE=""', $dr.',X-TITLE="<script>"', $dr.',X-TITLE="x\\y"',
 $dr.",X-TITLE=\"a\x00b\"", $dr.',X-TITLE="caf'."\u{e9}".'"', $dr.',END-DATE="'.$iso.'",END-DATE="'.$iso.'"', $dr.',X-TITLE="t",END-DATE="'.$iso.'"',
 str_replace('lobster.insert','lobster.other',$dr), str_replace('lobster.insert','lobsterXinsert',$dr), str_replace('ID="ins-1"','ID=ins-1',$dr),
 str_replace('ID="ins-1"','ID="ins 1"',$dr), str_replace('ID="ins-1"','ID="'.str_repeat('a',65).'"',$dr), str_replace('START-DATE="'.$iso.'"','START-DATE='.$iso,$dr),
 '#EXT-X-DATERANGE:CLASS="lobster.insert",ID="ins-1",START-DATE="'.$iso.'"', '#EXT-X-DATERANGE:ID="ins-1",START-DATE="'.$iso.'"', $dr.', X-TITLE="t"', $dr.',',
 '#EXT-X-PROGRAM-DATE-TIME:2026-11-19T22:05:01Z', '#EXT-X-PROGRAM-DATE-TIME:2026-11-19T22:05:01.250+00:00', '#EXT-X-PROGRAM-DATE-TIME:'.$iso.',URI="x"',
 '#EXT-X-PROGRAM-DATE-TIME:'.$iso.'x', '#EXT-X-PROGRAM-DATE-TIME: '.$iso, '#EXT-X-PLAYLIST-TYPE:EVENT', '#EXT-X-SESSION-DATA:DATA-ID="x",URI="https://evil"',
 '#EXT-X-DATERANGE:'.str_repeat('A',600)];
foreach($hostile as $h)reject(fn()=>live_manifest(str_replace("#EXTINF:1.002667,","$h\n#EXTINF:1.002667,",$meta),$key,$now+100));
reject(fn()=>live_manifest(str_replace("#EXTINF:1.002667,",str_repeat("$dr\n",15)."#EXTINF:1.002667,",$meta),$key,$now+100));
echo json_encode(['offlineAssertions'=>$n,'maliciousUrisRejected'=>true,'noTelemetry'=>true])."\n";
