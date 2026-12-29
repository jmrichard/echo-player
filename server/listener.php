<?php
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Listener pages (auth.mode "session" only): favorites, history, resume point, playlists, uploaded
 * songs and artwork, and an opt-in listing that other signed-in listeners can see.
 *
 * Privacy rules, all enforced here and never by the page script:
 *   - Everything is private until its owner lists their page. A private page and a page that does
 *     not exist get the same 404. Listing again makes a new page id.
 *   - Other listeners never get: account names, history, the resume point, last-seen times, devices,
 *     record labels, or anything the owner has not shared.
 *   - Uploaded audio and artwork reach other listeners only when listeners.share_uploads is on, a
 *     listeners.copyright_contact is set, the owner shares the item, and a host approves it.
 *   - Going private again withdraws every share.
 * Handlers take a request array and return a response array, like server/identity.php. */
declare(strict_types=1);

const ECHO_UPLOADS='uploads';          // reserved album id: uploaded songs in refs and audio grants
const ECHO_LISTENER_LIMITS=['favorites'=>2000,'history'=>50,'playlists'=>100,'items'=>500];
const ECHO_ART_SIZE=640;
const ECHO_ART_MAX=['bytes'=>8_000_000,'pixels'=>40_000_000];
const ECHO_SONG_SECONDS=3600;          // longer uploads are refused

function echo_listener_config(array $cfg): array {
    $l=is_array($cfg['listeners']??null)?$cfg['listeners']:[];
    $contact=is_string($l['copyright_contact']??null)?trim($l['copyright_contact']):'';
    $int=fn($k,$d,$max)=>is_int($l[$k]??null)&&$l[$k]>0?min($l[$k],$max):$d;
    return ['uploads'=>($l['uploads']??false)===true,'share'=>($l['share_uploads']??false)===true&&$contact!=='','contact'=>$contact,
        'hosts'=>array_values(array_filter(is_array($l['hosts']??null)?$l['hosts']:[],'is_string')),
        'max_songs'=>$int('max_songs',50,1000),'max_mb'=>$int('max_upload_mb',100,1024),
        'ffmpeg'=>is_string($l['ffmpeg']??null)&&$l['ffmpeg']!==''?$l['ffmpeg']:'ffmpeg'];
}
function echo_listener_dir(array $cfg): string { return rtrim((string)$cfg['private_dir'],'/').'/state/listener'; }
function echo_listener_db(array $cfg): PDO {
    static $ready=[];
    $db=echo_auth_db($cfg);$path=echo_auth_db_path($cfg);
    if (isset($ready[$path])) return $db;
    $db->exec("CREATE TABLE IF NOT EXISTS profiles (user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, pid TEXT UNIQUE, name TEXT NOT NULL DEFAULT '',
            listed INTEGER NOT NULL DEFAULT 0, blocked INTEGER NOT NULL DEFAULT 0, show_favorites INTEGER NOT NULL DEFAULT 0, show_records INTEGER NOT NULL DEFAULT 0,
            keep_history INTEGER NOT NULL DEFAULT 1, resume_album TEXT, resume_track TEXT, resume_at REAL);
        CREATE TABLE IF NOT EXISTS favorites (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, album TEXT NOT NULL, track TEXT NOT NULL, added INTEGER NOT NULL, PRIMARY KEY (user_id,album,track));
        CREATE TABLE IF NOT EXISTS history (user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, album TEXT NOT NULL, track TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (user_id,album,track));
        CREATE TABLE IF NOT EXISTS playlists (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL CHECK (kind IN ('playlist','album')),
            title TEXT NOT NULL, shared INTEGER NOT NULL DEFAULT 0, art TEXT, art_state TEXT NOT NULL DEFAULT 'private', created INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS playlists_user ON playlists(user_id);
        CREATE TABLE IF NOT EXISTS playlist_items (id INTEGER PRIMARY KEY, playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE, pos INTEGER NOT NULL, album TEXT NOT NULL, track TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS playlist_items_list ON playlist_items(playlist_id,pos);
        CREATE TABLE IF NOT EXISTS uploads (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, title TEXT NOT NULL, duration REAL NOT NULL, bytes INTEGER NOT NULL, version TEXT NOT NULL,
            state TEXT NOT NULL DEFAULT 'private' CHECK (state IN ('private','waiting','shared','refused')), art TEXT, art_state TEXT NOT NULL DEFAULT 'private', created INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS uploads_user ON uploads(user_id);");
    $ready[$path]=true;
    return $db;
}

/* ---------- small helpers ---------- */
function echo_rows(PDO $db,string $sql,array $args=[]): array { $s=$db->prepare($sql);$s->execute($args);return $s->fetchAll(); }
function echo_row(PDO $db,string $sql,array $args=[]): ?array { $s=$db->prepare($sql);$s->execute($args);$r=$s->fetch();return $r===false?null:$r; }
function echo_run(PDO $db,string $sql,array $args=[]): int { $s=$db->prepare($sql);$s->execute($args);return $s->rowCount(); }
function echo_new_id(): string { return bin2hex(random_bytes(16)); }
function echo_is_id(mixed $v): bool { return is_string($v)&&preg_match('/\A[a-f0-9]{32}\z/D',$v)===1; }
/* One line of display text: no control, format or line-separator characters. */
function echo_text(mixed $v,int $max): ?string {
    if (!is_string($v) || !mb_check_encoding($v,'UTF-8')) return null;
    $v=trim((string)preg_replace('/\s+/u',' ',$v));
    return $v!==''&&mb_strlen($v)<=$max&&!preg_match('/[\p{C}\x{2028}\x{2029}]/u',$v)?$v:null;
}
function echo_name_key(string $name): string { return (string)preg_replace('/[^\p{L}\p{N}]+/u','',mb_strtolower($name)); }
function echo_profile(PDO $db,int $uid): array {
    echo_run($db,'INSERT OR IGNORE INTO profiles (user_id) VALUES (?)',[$uid]);
    return echo_row($db,'SELECT * FROM profiles WHERE user_id=?',[$uid]);
}
function echo_is_host(array $c,array $who): bool { return in_array($who['name'],$c['hosts'],true); }

/* ---------- what a listener may use ---------- */
function echo_catalog_has(array $cfg,string $album,string $track): bool {
    static $seen=[];
    $f=rtrim((string)$cfg['private_dir'],'/').'/manifest.json';clearstatcache(true,$f);$k=$f.'@'.(string)@filemtime($f);
    $seen[$k]??=json_decode((string)@file_get_contents($f),true)?:[];
    return $album!==ECHO_UPLOADS&&isset($seen[$k]['albums'][$album]['tracks'][$track]);
}
const ECHO_UPLOAD_SQL='SELECT u.*, p.listed, p.name AS by_name, p.pid, a.disabled FROM uploads u JOIN users a ON a.id=u.user_id LEFT JOIN profiles p ON p.user_id=u.user_id';
function echo_upload_visible(array $c,array $u,int $uid): bool {
    if ((int)$u['user_id']===$uid) return true;
    return $c['share']&&$u['state']==='shared'&&$u['listed']&&!$u['disabled'];
}
/* Used by delivery.php for every grant and every audio request, so withdrawing a share stops playback. */
function echo_upload_file(array $cfg,array $who,string $id): ?array {
    if ($who['mode']!=='session' || !echo_is_id($id)) return null;
    $c=echo_listener_config($cfg);
    if (!$c['uploads']) return null;
    $u=echo_row(echo_listener_db($cfg),ECHO_UPLOAD_SQL.' WHERE u.id=?',[$id]);
    if (!$u) return null;
    $review=echo_is_host($c,$who)&&in_array($u['state'],['waiting','shared'],true);
    if (!$review && !echo_upload_visible($c,$u,(int)substr($who['user'],1))) return null;
    return ['version'=>$u['version'],'path'=>echo_listener_dir($cfg).'/audio/'.$id.'.mp3'];
}
function echo_ref_ok(array $cfg,PDO $db,array $c,int $uid,mixed $album,mixed $track): bool {
    if (!is_string($album) || !is_string($track)) return false;
    if ($album!==ECHO_UPLOADS) return echo_catalog_has($cfg,$album,$track);
    $u=$c['uploads']&&echo_is_id($track)?echo_row($db,ECHO_UPLOAD_SQL.' WHERE u.id=?',[$track]):null;
    return $u!==null&&echo_upload_visible($c,$u,$uid);
}
function echo_art_for(array $c,?string $art,string $state,bool $own): ?string { return $art!==null&&($own||($c['share']&&$state==='shared'))?$art:null; }
/* Turns stored references into what $uid may see. References that are gone or not visible are left out.
 * $audience false means "as other listeners": the owner's own unshared songs are left out too. */
function echo_refs(array $cfg,PDO $db,array $c,int $uid,array $rows,bool $mine=true): array {
    $out=[];
    foreach ($rows as $r) {
        $x=['album'=>$r['album'],'track'=>$r['track']];
        if ($mine && isset($r['id'])) $x['item']=(int)$r['id'];
        if ($r['album']===ECHO_UPLOADS) {
            $u=$c['uploads']?echo_row($db,ECHO_UPLOAD_SQL.' WHERE u.id=?',[$r['track']]):null;
            if (!$u || !echo_upload_visible($c,$u,$mine?$uid:0)) continue;
            $own=$mine&&(int)$u['user_id']===$uid;
            $x+=['title'=>$u['title'],'duration'=>round((float)$u['duration'],2),'by'=>$own&&!$u['listed']?'You':$u['by_name'],'art'=>echo_art_for($c,$u['art'],$u['art_state'],$own)];
        } elseif (!echo_catalog_has($cfg,$r['album'],$r['track'])) continue;
        $out[]=$x;
    }
    return $out;
}
function echo_items(PDO $db,string $id): array { return echo_rows($db,'SELECT id,album,track FROM playlist_items WHERE playlist_id=? ORDER BY pos,id',[$id]); }
function echo_playlist_view(array $cfg,PDO $db,array $c,int $uid,array $p,bool $mine,bool $items): array {
    $refs=echo_refs($cfg,$db,$c,$uid,echo_items($db,$p['id']),$mine);
    $v=['id'=>$p['id'],'kind'=>$p['kind'],'title'=>$p['title'],'count'=>count($refs),'art'=>echo_art_for($c,$p['art'],$p['art_state'],$mine)];
    if ($mine) $v+=['shared'=>(bool)$p['shared'],'artState'=>$p['art']===null?null:$p['art_state']];
    return $items?$v+['items'=>$refs]:$v;
}
function echo_records(PDO $db,int $uid): array {
    try { return echo_rows($db,'SELECT label FROM wm_links WHERE user_id=? ORDER BY created',[$uid]); } catch (PDOException) { return []; } // tap sign-in not in use
}

/* ---------- reads ---------- */
function echo_listener_me(array $cfg,PDO $db,array $c,array $who,int $uid): array {
    $p=echo_profile($db,$uid);$refs=fn($sql)=>echo_refs($cfg,$db,$c,$uid,echo_rows($db,$sql,[$uid]));
    $resume=$p['resume_track']!==null&&echo_ref_ok($cfg,$db,$c,$uid,$p['resume_album'],$p['resume_track'])
        ?echo_refs($cfg,$db,$c,$uid,[['album'=>$p['resume_album'],'track'=>$p['resume_track']]])[0]+['position'=>(float)$p['resume_at']]:null;
    $out=['account'=>$who['name'],'csrf'=>$who['kind']==='web'?$who['csrf']:null,
        'features'=>['uploads'=>$c['uploads'],'share'=>$c['share'],'maxMb'=>$c['max_mb'],'maxSongs'=>$c['max_songs']],
        'profile'=>['listed'=>(bool)$p['listed'],'blocked'=>(bool)$p['blocked'],'id'=>$p['listed']?$p['pid']:null,'name'=>$p['name'],'favorites'=>(bool)$p['show_favorites'],'records'=>(bool)$p['show_records'],'keepHistory'=>(bool)$p['keep_history']],
        'favorites'=>$refs('SELECT album,track FROM favorites WHERE user_id=? ORDER BY added DESC,rowid DESC'),
        'history'=>$refs('SELECT album,track FROM history WHERE user_id=? ORDER BY at DESC,rowid DESC LIMIT 20'),'resume'=>$resume,
        'playlists'=>array_map(fn($x)=>echo_playlist_view($cfg,$db,$c,$uid,$x,true,false),echo_rows($db,'SELECT * FROM playlists WHERE user_id=? ORDER BY created DESC,rowid DESC',[$uid])),
        'uploads'=>$c['uploads']?array_map(fn($u)=>['id'=>$u['id'],'title'=>$u['title'],'duration'=>round((float)$u['duration'],2),'state'=>$u['state'],'art'=>$u['art'],'artState'=>$u['art']===null?null:$u['art_state']],
            echo_rows($db,'SELECT * FROM uploads WHERE user_id=? ORDER BY created DESC,rowid DESC',[$uid])):[],
        'records'=>array_column(echo_records($db,$uid),'label')];
    if (echo_is_host($c,$who)) $out['review']=echo_review_list($db,$c);
    return $out;
}
/* Only listed, enabled accounts are ever looked up for other listeners. */
const ECHO_LISTED_SQL='SELECT p.* FROM profiles p JOIN users u ON u.id=p.user_id WHERE p.listed=1 AND u.disabled=0';
function echo_public_view(array $cfg,PDO $db,array $c,array $p,bool $full): array {
    $o=(int)$p['user_id'];
    $fav=$p['show_favorites']?echo_refs($cfg,$db,$c,$o,echo_rows($db,'SELECT album,track FROM favorites WHERE user_id=? ORDER BY added DESC,rowid DESC',[$o]),false):[];
    $lists=array_values(array_filter(array_map(fn($x)=>echo_playlist_view($cfg,$db,$c,$o,$x,false,false),echo_rows($db,'SELECT * FROM playlists WHERE user_id=? AND shared=1 ORDER BY created DESC,rowid DESC',[$o])),fn($x)=>$x['count']>0));
    $songs=$c['uploads']&&$c['share']?echo_refs($cfg,$db,$c,$o,echo_rows($db,"SELECT 'uploads' AS album, id AS track FROM uploads WHERE user_id=? AND state='shared' ORDER BY created DESC,rowid DESC",[$o]),false):[];
    $v=['id'=>$p['pid'],'name'=>$p['name'],'records'=>$p['show_records']?count(echo_records($db,$o)):0];
    return $full?$v+['favorites'=>$fav,'playlists'=>$lists,'songs'=>$songs]:$v+['favorites'=>count($fav),'playlists'=>count($lists),'songs'=>count($songs)];
}
function echo_review_list(PDO $db,array $c): array {
    if (!$c['share']) return [];
    $out=[];$who='JOIN users a ON a.id=x.user_id JOIN profiles p ON p.user_id=x.user_id WHERE a.disabled=0 AND p.listed=1 AND';
    foreach (echo_rows($db,"SELECT x.*, p.name AS by_name, p.pid FROM uploads x $who (x.state='waiting' OR (x.art IS NOT NULL AND x.art_state='waiting')) ORDER BY x.created") as $u) {
        if ($u['state']==='waiting') $out[]=['kind'=>'song','id'=>$u['id'],'title'=>$u['title'],'by'=>$u['by_name'],'page'=>$u['pid'],'duration'=>round((float)$u['duration'],2)];
        if ($u['art']!==null && $u['art_state']==='waiting') $out[]=['kind'=>'song-art','id'=>$u['id'],'title'=>$u['title'],'by'=>$u['by_name'],'page'=>$u['pid'],'art'=>$u['art']];
    }
    foreach (echo_rows($db,"SELECT x.*, p.name AS by_name, p.pid FROM playlists x $who x.art IS NOT NULL AND x.art_state='waiting' ORDER BY x.created") as $l)
        $out[]=['kind'=>'list-art','id'=>$l['id'],'title'=>$l['title'],'by'=>$l['by_name'],'page'=>$l['pid'],'art'=>$l['art']];
    return $out;
}
/* Path of an artwork file $who may see, or null. */
function echo_art_file(array $cfg,array $who,string $art): ?string {
    if ($who['mode']!=='session' || !echo_is_id($art)) return null;
    $db=echo_listener_db($cfg);$c=echo_listener_config($cfg);
    $r=echo_row($db,"SELECT user_id,art_state,state='shared' AS on_page FROM uploads WHERE art=? UNION ALL SELECT user_id,art_state,shared AS on_page FROM playlists WHERE art=?",[$art,$art]);
    if (!$r) return null;
    $ok=(int)$r['user_id']===(int)substr($who['user'],1)
        ||(echo_is_host($c,$who)&&in_array($r['art_state'],['waiting','shared'],true))
        ||($c['share']&&$r['art_state']==='shared'&&$r['on_page']&&echo_row($db,ECHO_LISTED_SQL.' AND p.user_id=?',[$r['user_id']])!==null);
    return $ok?echo_listener_dir($cfg).'/art/'.$art.'.jpg':null;
}

/* ---------- uploaded files ---------- */
/* The demuxer is chosen from the file's first bytes and forced, so ffmpeg never probes playlist or
 * other formats that can name further files or addresses. */
function echo_audio_format(string $path): ?string {
    $h=(string)@file_get_contents($path,false,null,0,12);
    if (str_starts_with($h,'fLaC')) return 'flac';
    if (str_starts_with($h,'RIFF') && substr($h,8,4)==='WAVE') return 'wav';
    if (substr($h,4,4)==='ftyp') return 'mov';
    if (str_starts_with($h,'ID3') || (strlen($h)>1 && ord($h[0])===0xFF && (ord($h[1])&0xE6)===0xE2)) return 'mp3';
    return null;
}
function echo_transcode(array $c,string $in,string $format,string $out,int $timeout=240): bool {
    $cmd=[$c['ffmpeg'],'-nostdin','-v','error','-y','-protocol_whitelist','file','-threads','1','-f',$format,'-i','file:'.$in,'-t',(string)(ECHO_SONG_SECONDS+1),
        '-map','0:a:0','-vn','-sn','-dn','-map_metadata','-1','-map_chapters','-1','-fflags','+bitexact','-flags:a','+bitexact','-c:a','libmp3lame','-b:a','64k','-ar','44100','-ac','1','-threads','1',
        '-id3v2_version','0','-write_xing','0','-f','mp3','file:'.$out];
    $p=@proc_open($cmd,[0=>['file','/dev/null','r'],1=>['file','/dev/null','w'],2=>['file','/dev/null','w']],$pipes);
    if (!is_resource($p)) return false;
    $end=microtime(true)+$timeout;
    while (($s=proc_get_status($p))['running']) {
        if (microtime(true)>$end) { proc_terminate($p,9);proc_close($p);return false; }
        usleep(50_000);
    }
    proc_close($p);
    return $s['exitcode']===0&&is_file($out)&&filesize($out)>0;
}
/* Re-encodes to a square JPEG, which also drops EXIF (location, camera) and anything appended. */
function echo_square_art(string $in,string $out): bool {
    if (!function_exists('imagecreatefromstring')) return false;
    $info=@getimagesize($in);
    if (!$info || !in_array($info[2],[IMAGETYPE_JPEG,IMAGETYPE_PNG,IMAGETYPE_WEBP],true) || $info[0]<64 || $info[1]<64 || $info[0]*$info[1]>ECHO_ART_MAX['pixels']) return false;
    @ini_set('memory_limit','512M'); // a 40-megapixel photo is 160 MB once decoded
    $im=@imagecreatefromstring((string)file_get_contents($in));
    if (!$im) return false;
    $w=imagesx($im);$h=imagesy($im);$side=min($w,$h);
    $sq=imagecreatetruecolor(ECHO_ART_SIZE,ECHO_ART_SIZE);imagefill($sq,0,0,imagecolorallocate($sq,247,237,213));
    imagecopyresampled($sq,$im,0,0,intdiv($w-$side,2),intdiv($h-$side,2),ECHO_ART_SIZE,ECHO_ART_SIZE,$side,$side);
    if ($info[2]===IMAGETYPE_JPEG && function_exists('exif_read_data')) {
        $turn=[3=>180,6=>270,8=>90][(int)(@exif_read_data($in)['Orientation']??1)]??0;
        if ($turn) $sq=imagerotate($sq,$turn,0);
    }
    return imagejpeg($sq,$out,86);
}
function echo_listener_store(array $cfg,string $kind): string {
    $d=echo_listener_dir($cfg).'/'.$kind;
    if (!is_dir($d) && !@mkdir($d,0700,true) && !is_dir($d)) throw new RuntimeException('listener storage');
    return $d;
}
function echo_drop_file(array $cfg,string $kind,?string $id): void {
    if (echo_is_id($id)) @unlink(echo_listener_dir($cfg).'/'.$kind.'/'.$id.($kind==='art'?'.jpg':'.mp3'));
}

/* ---------- endpoint ---------- */
/* Artwork state for others: it follows its song or list, and each new image needs a fresh review. */
function echo_art_wait(PDO $db,string $table,string $id): void {
    echo_run($db,"UPDATE $table SET art_state='waiting' WHERE id=? AND art IS NOT NULL AND art_state='private'",[$id]);
}
/* A host's refusal outlives unsharing: only a new image, or a new upload, can be shared again. */
const ECHO_ART_BACK="art_state=CASE art_state WHEN 'refused' THEN art_state ELSE 'private' END",ECHO_SONG_BACK="state=CASE state WHEN 'refused' THEN state ELSE 'private' END,art_state=CASE art_state WHEN 'refused' THEN art_state ELSE 'private' END";
function echo_withdraw(PDO $db,int $uid): void {
    echo_run($db,'UPDATE profiles SET listed=0,pid=NULL WHERE user_id=?',[$uid]);
    echo_run($db,'UPDATE playlists SET shared=0,'.ECHO_ART_BACK.' WHERE user_id=?',[$uid]);
    echo_run($db,'UPDATE uploads SET '.ECHO_SONG_BACK.' WHERE user_id=?',[$uid]);
}
/* $files is $_FILES; $moved lets tests stand in for is_uploaded_file(). */
function echo_listener_handle(array $cfg,array $req,array $files=[],array $form=[],?callable $moved=null): array {
    $no=['Cache-Control'=>'no-store'];
    $fail=fn(int $code,string $error,array $h=[])=>echo_response($code,['error'=>$error],$no+$h);
    $done=fn(array $b=['ok'=>true])=>echo_response(200,$b,$no);
    if (!$req['https']) return $fail(403,'https');
    if (echo_auth_mode($cfg)!=='session') return $fail(404,'mode');
    $who=echo_identity($cfg,$req);
    if (!$who) return $fail(401,'auth',['WWW-Authenticate'=>'Bearer']);
    $action=$req['query']['action']??'';
    if (!is_string($action)) return $fail(400,'action');
    $db=echo_listener_db($cfg);$c=echo_listener_config($cfg);$uid=(int)substr($who['user'],1);$host=echo_is_host($c,$who);$now=$req['now'];

    if ($req['method']==='GET') {
        $id=$req['query']['id']??null;
        if ($action==='me') return $done(echo_listener_me($cfg,$db,$c,$who,$uid));
        if ($action==='listeners') return $done(['contact'=>$c['share']?$c['contact']:'','you'=>echo_profile($db,$uid)['pid'],
            'listeners'=>array_map(fn($p)=>echo_public_view($cfg,$db,$c,$p,false),echo_rows($db,ECHO_LISTED_SQL.' ORDER BY p.name COLLATE NOCASE'))]);
        if ($action==='listener') {
            $p=echo_is_id($id)?echo_row($db,ECHO_LISTED_SQL.' AND p.pid=?',[$id]):null;
            return $p?$done(echo_public_view($cfg,$db,$c,$p,true)+['you'=>(int)$p['user_id']===$uid,'host'=>$host,'contact'=>$c['share']?$c['contact']:'']):$fail(404,'id');
        }
        if ($action==='playlist') {
            $l=echo_is_id($id)?echo_row($db,'SELECT * FROM playlists WHERE id=?',[$id]):null;
            if ($l && (int)$l['user_id']===$uid) return $done(echo_playlist_view($cfg,$db,$c,$uid,$l,true,true)+['mine'=>true]);
            $p=$l&&$l['shared']?echo_row($db,ECHO_LISTED_SQL.' AND p.user_id=?',[$l['user_id']]):null;
            return $p?$done(echo_playlist_view($cfg,$db,$c,(int)$l['user_id'],$l,false,true)+['mine'=>false,'by'=>$p['name'],'page'=>$p['pid']]):$fail(404,'id');
        }
        return $fail(400,'action');
    }
    if ($req['method']!=='POST') return $fail(405,'method',['Allow'=>'GET, POST']);
    if ($who['kind']==='web' && (!echo_same_origin($req) || !hash_equals($who['csrf'],(string)($req['headers']['x-echo-csrf']??'')))) return $fail(403,'csrf');
    $type=strtolower($req['headers']['content-type']??'');

    if ($action==='upload' || $action==='art') {
        if (!str_starts_with($type,'multipart/form-data')) return $fail(415,'content-type');
        if (!$c['uploads']) return $fail(404,'uploads-off');
        $f=$files['file']??null;
        // PHP drops the whole body, file included, when it is larger than post_max_size.
        if (!is_array($f) || !is_string($f['tmp_name']??null) || in_array($f['error'],[UPLOAD_ERR_INI_SIZE,UPLOAD_ERR_FORM_SIZE],true)) return $fail(413,'size');
        if ($f['error']!==UPLOAD_ERR_OK || !($moved??'is_uploaded_file')($f['tmp_name'])) return $fail(400,'file');
        $size=(int)filesize($f['tmp_name']);
        return $action==='upload'?echo_song_add($cfg,$db,$c,$uid,$f['tmp_name'],$size,$form,$now,$fail,$done):echo_art_add($cfg,$db,$uid,$f['tmp_name'],$size,$form,$fail,$done);
    }
    if (!str_starts_with($type,'application/json')) return $fail(415,'content-type');
    $b=json_decode(($req['body_reader'])(),true,4);
    if (!is_array($b)) return $fail(400,'body');
    $on=$b['on']??null;$id=$b['id']??null;$p=echo_profile($db,$uid);
    $ref=fn()=>echo_ref_ok($cfg,$db,$c,$uid,$b['album']??null,$b['track']??null);

    switch ($action) {
    case 'list-page':
        if ($p['blocked']) return $fail(403,'blocked');
        $name=echo_text($b['name']??null,24);$key=$name===null?'':echo_name_key($name);
        if (mb_strlen($key)<2 || !is_bool($b['favorites']??null) || !is_bool($b['records']??null)) return $fail(400,'name');
        if ($key===echo_name_key($who['name'])) return $fail(409,'account-name');
        $db->exec('BEGIN IMMEDIATE');
        try {
            foreach (echo_rows($db,'SELECT name FROM profiles WHERE listed=1 AND user_id<>?',[$uid]) as $r) if (echo_name_key($r['name'])===$key) { $db->exec('ROLLBACK');return $fail(409,'taken'); }
            echo_run($db,'UPDATE profiles SET listed=1,name=?,show_favorites=?,show_records=?,pid=COALESCE(pid,?) WHERE user_id=?',[$name,(int)$b['favorites'],(int)$b['records'],echo_new_id(),$uid]);
            $db->exec('COMMIT');
        } catch (Throwable $e) { try { $db->exec('ROLLBACK'); } catch (PDOException) {} throw $e; }
        return $done();
    case 'unlist-page': echo_withdraw($db,$uid);return $done();
    case 'favorite':
        if (!is_bool($on)) return $fail(400,'body');
        if (!$on) { echo_run($db,'DELETE FROM favorites WHERE user_id=? AND album=? AND track=?',[$uid,(string)($b['album']??''),(string)($b['track']??'')]);return $done(); }
        if (!$ref()) return $fail(404,'song');
        if ((int)echo_row($db,'SELECT COUNT(*) AS n FROM favorites WHERE user_id=?',[$uid])['n']>=ECHO_LISTENER_LIMITS['favorites']) return $fail(409,'limit');
        echo_run($db,'INSERT OR IGNORE INTO favorites (user_id,album,track,added) VALUES (?,?,?,?)',[$uid,$b['album'],$b['track'],$now]);
        return $done();
    case 'played':
        $at=$b['position']??0;
        if (!is_int($at)&&!is_float($at) || $at<0 || $at>86400) return $fail(400,'body');
        if (!$p['keep_history']) return $done(['ok'=>true,'kept'=>false]);
        if (!$ref()) return $fail(404,'song');
        echo_run($db,'UPDATE profiles SET resume_album=?,resume_track=?,resume_at=? WHERE user_id=?',[$b['album'],$b['track'],$at,$uid]);
        if (($b['started']??false)===true) {
            echo_run($db,'INSERT INTO history (user_id,album,track,at) VALUES (?,?,?,?) ON CONFLICT(user_id,album,track) DO UPDATE SET at=excluded.at',[$uid,$b['album'],$b['track'],$now]);
            echo_run($db,'DELETE FROM history WHERE user_id=? AND rowid NOT IN (SELECT rowid FROM history WHERE user_id=? ORDER BY at DESC,rowid DESC LIMIT '.ECHO_LISTENER_LIMITS['history'].')',[$uid,$uid]);
        }
        return $done(['ok'=>true,'kept'=>true]);
    case 'history':
        if (isset($b['on']) && !is_bool($on)) return $fail(400,'body');
        // Clearing, turning off and turning on all start from nothing.
        echo_run($db,'DELETE FROM history WHERE user_id=?',[$uid]);
        echo_run($db,'UPDATE profiles SET resume_album=NULL,resume_track=NULL,resume_at=NULL,keep_history=? WHERE user_id=?',[(int)($on??$p['keep_history']),$uid]);
        return $done();
    case 'playlist-create':
        $title=echo_text($b['title']??null,80);$kind=$b['kind']??'playlist';
        if ($title===null || !in_array($kind,['playlist','album'],true) || ($kind==='album'&&!$c['uploads'])) return $fail(400,'title');
        if ((int)echo_row($db,'SELECT COUNT(*) AS n FROM playlists WHERE user_id=?',[$uid])['n']>=ECHO_LISTENER_LIMITS['playlists']) return $fail(409,'limit');
        $new=echo_new_id();
        echo_run($db,'INSERT INTO playlists (id,user_id,kind,title,created) VALUES (?,?,?,?,?)',[$new,$uid,$kind,$title,$now]);
        return $done(['id'=>$new]);
    }

    if (str_starts_with($action,'playlist-')) {
        $l=echo_is_id($id)?echo_row($db,'SELECT * FROM playlists WHERE id=? AND user_id=?',[$id,$uid]):null;
        if (!$l) return $fail(404,'id');
        switch ($action) {
        case 'playlist-rename':
            $title=echo_text($b['title']??null,80);if ($title===null) return $fail(400,'title');
            echo_run($db,'UPDATE playlists SET title=? WHERE id=?',[$title,$id]);return $done();
        case 'playlist-delete':
            echo_run($db,'DELETE FROM playlists WHERE id=?',[$id]);echo_drop_file($cfg,'art',$l['art']);return $done();
        case 'playlist-share':
            if (!is_bool($on)) return $fail(400,'body');
            if (!$on) { echo_run($db,'UPDATE playlists SET shared=0,'.ECHO_ART_BACK.' WHERE id=?',[$id]);return $done(); }
            if (!$p['listed']) return $fail(409,'not-listed');
            echo_run($db,'UPDATE playlists SET shared=1 WHERE id=?',[$id]);
            if ($c['share']) {
                echo_art_wait($db,'playlists',$id);
                // An album holds only its owner's songs, so sharing it asks for those songs too.
                if ($l['kind']==='album') foreach (echo_items($db,$id) as $i) {
                    echo_run($db,"UPDATE uploads SET state='waiting' WHERE id=? AND user_id=? AND state='private'",[$i['track'],$uid]);
                    echo_run($db,"UPDATE uploads SET art_state='waiting' WHERE id=? AND user_id=? AND art IS NOT NULL AND art_state='private' AND state IN ('waiting','shared')",[$i['track'],$uid]);
                }
            }
            return $done();
        case 'playlist-add':
            if (!$ref()) return $fail(404,'song');
            if ($l['kind']==='album' && ($b['album']!==ECHO_UPLOADS || !echo_row($db,'SELECT 1 FROM uploads WHERE id=? AND user_id=?',[$b['track'],$uid]))) return $fail(409,'own-songs');
            if ((int)echo_row($db,'SELECT COUNT(*) AS n FROM playlist_items WHERE playlist_id=?',[$id])['n']>=ECHO_LISTENER_LIMITS['items']) return $fail(409,'limit');
            echo_run($db,'INSERT INTO playlist_items (playlist_id,pos,album,track) SELECT ?,COALESCE(MAX(pos),0)+1,?,? FROM playlist_items WHERE playlist_id=?',[$id,$b['album'],$b['track'],$id]);
            return $done();
        case 'playlist-remove':
            return echo_run($db,'DELETE FROM playlist_items WHERE id=? AND playlist_id=?',[is_int($b['item']??null)?$b['item']:0,$id])?$done():$fail(404,'item');
        case 'playlist-move':
            // Swap with the nearest neighbour the owner can see, so hidden items never swallow a move.
            $seen=array_column(echo_refs($cfg,$db,$c,$uid,echo_items($db,$id)),'item');
            $i=array_search($b['item']??null,$seen,true);$j=$i===false?-1:$i+(($b['up']??null)===true?-1:1);
            if ($i===false || !isset($seen[$j])) return $fail(404,'item');
            $order=array_map(fn($x)=>(int)$x['id'],echo_items($db,$id));
            $x=array_search($seen[$i],$order,true);$y=array_search($seen[$j],$order,true);[$order[$x],$order[$y]]=[$order[$y],$order[$x]];
            $db->beginTransaction();
            foreach ($order as $n=>$item) echo_run($db,'UPDATE playlist_items SET pos=? WHERE id=?',[$n+1,$item]);
            $db->commit();return $done();
        }
        return $fail(400,'action');
    }
    if (str_starts_with($action,'song-')) {
        $u=$c['uploads']&&echo_is_id($id)?echo_row($db,'SELECT * FROM uploads WHERE id=? AND user_id=?',[$id,$uid]):null;
        if (!$u) return $fail(404,'id');
        switch ($action) {
        case 'song-rename':
            $title=echo_text($b['title']??null,80);if ($title===null) return $fail(400,'title');
            // A host approved the old title, so a shared song goes back for review.
            echo_run($db,"UPDATE uploads SET title=?,state=CASE state WHEN 'shared' THEN 'waiting' ELSE state END WHERE id=?",[$title,$id]);return $done();
        case 'song-delete':
            $db->beginTransaction();
            foreach (['favorites','history','playlist_items'] as $t) echo_run($db,"DELETE FROM $t WHERE album=? AND track=?",[ECHO_UPLOADS,$id]);
            echo_run($db,'UPDATE profiles SET resume_album=NULL,resume_track=NULL,resume_at=NULL WHERE resume_album=? AND resume_track=?',[ECHO_UPLOADS,$id]);
            echo_run($db,'DELETE FROM uploads WHERE id=?',[$id]);
            $db->commit();echo_drop_file($cfg,'audio',$id);echo_drop_file($cfg,'art',$u['art']);return $done();
        case 'song-share':
            if (!is_bool($on)) return $fail(400,'body');
            if (!$on) { echo_run($db,'UPDATE uploads SET '.ECHO_SONG_BACK.' WHERE id=?',[$id]);return $done(); }
            if (!$c['share']) return $fail(409,'share-off');
            if (!$p['listed']) return $fail(409,'not-listed');
            if ($u['state']==='refused') return $fail(409,'refused');
            echo_run($db,"UPDATE uploads SET state='waiting' WHERE id=? AND state='private'",[$id]);echo_art_wait($db,'uploads',$id);return $done();
        }
        return $fail(400,'action');
    }
    if ($action==='art-remove') {
        $t=['song'=>'uploads','playlist'=>'playlists'][$b['for']??'']??null;
        $r=$t&&echo_is_id($id)?echo_row($db,"SELECT art FROM $t WHERE id=? AND user_id=?",[$id,$uid]):null;
        if (!$r) return $fail(404,'id');
        echo_run($db,"UPDATE $t SET art=NULL,art_state='private' WHERE id=?",[$id]);echo_drop_file($cfg,'art',$r['art']);return $done();
    }
    if (str_starts_with($action,'host-')) {
        if (!$host) return $fail(403,'host');
        if ($action==='host-review') {
            [$t,$col]=['song'=>['uploads','state'],'song-art'=>['uploads','art_state'],'list-art'=>['playlists','art_state']][$b['kind']??'']??[null,null];
            if (!$t || !is_bool($b['approve']??null) || !echo_is_id($id)) return $fail(400,'body');
            // For artwork the host names the image they looked at, so a swap in between is not approved.
            $args=[$b['approve']?'shared':'refused',$id];$sql="UPDATE $t SET $col=? WHERE id=? AND $col='waiting'";
            if ($col==='art_state') { $sql.=' AND art=?';$args[]=(string)($b['art']??''); } else { $sql.=' AND title=?';$args[]=(string)($b['title']??''); }
            return echo_run($db,$sql,$args)?$done():$fail(409,'changed');
        }
        if ($action==='host-unlist') {
            $x=echo_is_id($id)?echo_row($db,'SELECT user_id FROM profiles WHERE pid=? AND listed=1',[$id]):null;
            if (!$x) return $fail(404,'id');
            echo_withdraw($db,(int)$x['user_id']);echo_run($db,'UPDATE profiles SET blocked=1 WHERE user_id=?',[$x['user_id']]);return $done();
        }
        if ($action==='host-remove-song') { // takedown: stays visible to its owner, cannot be shared again
            return echo_is_id($id)&&echo_run($db,"UPDATE uploads SET state='refused',art_state='private' WHERE id=? AND state='shared'",[$id])?$done():$fail(404,'id');
        }
    }
    return $fail(400,'action');
}
function echo_song_add(array $cfg,PDO $db,array $c,int $uid,string $tmp,int $size,array $form,int $now,callable $fail,callable $done): array {
    $title=echo_text($form['title']??null,80);
    if ($title===null) return $fail(400,'title');
    if (($form['own']??'')!=='yes') return $fail(400,'own');
    if ($size>$c['max_mb']*1_000_000) return $fail(413,'size');
    $format=echo_audio_format($tmp);
    if ($format===null) return $fail(415,'audio');
    $dir=echo_listener_store($cfg,'audio');
    // One conversion at a time on this host. The lock also makes the song count check safe.
    $lock=fopen(echo_listener_dir($cfg).'/convert.lock','c');
    if (!$lock || !flock($lock,LOCK_EX|LOCK_NB)) return $fail(503,'busy',['Retry-After'=>'10']);
    $id=echo_new_id();$part=$dir.'/'.$id.'.part';$out=$dir.'/'.$id.'.mp3';
    try {
        if ((int)echo_row($db,'SELECT COUNT(*) AS n FROM uploads WHERE user_id=?',[$uid])['n']>=$c['max_songs']) return $fail(409,'limit');
        @set_time_limit(300);
        if (!echo_transcode($c,$tmp,$format,$part)) return $fail(415,'audio');
        $bytes=(int)filesize($part);$seconds=$bytes*8/64000; // constant 64 kbps, no header frame
        if ($seconds>ECHO_SONG_SECONDS) return $fail(413,'length');
        chmod($part,0600);
        if (!rename($part,$out)) return $fail(503,'store');
        try { echo_run($db,'INSERT INTO uploads (id,user_id,title,duration,bytes,version,created) VALUES (?,?,?,?,?,?,?)',[$id,$uid,$title,$seconds,$bytes,substr((string)hash_file('sha256',$out),0,16),$now]); }
        catch (Throwable $e) { @unlink($out);throw $e; }
        return $done(['id'=>$id,'duration'=>round($seconds,2)]);
    } finally { @unlink($part);flock($lock,LOCK_UN);fclose($lock); }
}
function echo_art_add(array $cfg,PDO $db,int $uid,string $tmp,int $size,array $form,callable $fail,callable $done): array {
    $t=['song'=>'uploads','playlist'=>'playlists'][$form['for']??'']??null;$id=$form['id']??null;
    $r=$t&&echo_is_id($id)?echo_row($db,"SELECT * FROM $t WHERE id=? AND user_id=?",[$id,$uid]):null;
    if (!$r) return $fail(404,'id');
    if (($form['own']??'')!=='yes') return $fail(400,'own');
    if ($size>ECHO_ART_MAX['bytes']) return $fail(413,'size');
    $art=echo_new_id();$out=echo_listener_store($cfg,'art').'/'.$art.'.jpg';
    if (!echo_square_art($tmp,$out)) { @unlink($out);return $fail(415,'image'); }
    chmod($out,0600);
    $public=$t==='uploads'?in_array($r['state'],['waiting','shared'],true):(bool)$r['shared'];
    echo_run($db,"UPDATE $t SET art=?,art_state=? WHERE id=?",[$art,$public&&echo_listener_config($cfg)['share']?'waiting':'private',$id]);
    echo_drop_file($cfg,'art',$r['art']);
    return $done(['art'=>$art]);
}
