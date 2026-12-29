<?php
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Listener identity. Two modes, chosen by config auth.mode:
 *   "basic"   (default, legacy) Apache Basic auth for the one shared auth_user.
 *   "session" per-user accounts in SQLite. Web clients hold an HttpOnly __Host- cookie,
 *             native clients send "Authorization: Bearer <token>". Only SHA-256 digests of
 *             tokens are stored; passwords use password_hash (Argon2id where available).
 * Request handling is pure: functions take a request array and return a response array,
 * so tests run under php-cli with no web server. Never trust X-Forwarded-* or identity headers. */
declare(strict_types=1);

const ECHO_COOKIE='__Host-session';
const ECHO_LIFETIME=['web'=>['idle'=>14*86400,'absolute'=>30*86400],'bearer'=>['idle'=>30*86400,'absolute'=>90*86400]];
const ECHO_RESET_TTL=86400;           // a password reset link works for 24 hours
const ECHO_SEEN_WRITE=300;             // refresh last_seen at most every 5 minutes
const ECHO_RATE=['window'=>900,'ip'=>20,'name'=>8];   // failed logins per 15 minutes
const ECHO_DUMMY_HASH='$2y$12$BSUyEs6Yd84TG6TR75CwwuyBlzLbA7ADQK.OtXW4cDkAvCjbkZhhy';

function echo_auth_mode(array $cfg): string {
    $mode=$cfg['auth']['mode']??'basic';
    return in_array($mode,['basic','session'],true)?$mode:'invalid';
}
function echo_auth_db_path(array $cfg): string {
    $p=$cfg['auth']['db']??null;
    return is_string($p)&&$p!==''?$p:rtrim((string)($cfg['private_dir']??''),'/').'/state/auth.sqlite';
}
function echo_auth_db(array $cfg): PDO {
    static $open=[];
    $path=echo_auth_db_path($cfg);
    if (isset($open[$path])) return $open[$path];
    $db=new PDO('sqlite:'.$path,null,null,[PDO::ATTR_ERRMODE=>PDO::ERRMODE_EXCEPTION,PDO::ATTR_DEFAULT_FETCH_MODE=>PDO::FETCH_ASSOC]);
    $db->exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;');
    $db->exec('CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, hash TEXT NOT NULL, disabled INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS sessions (digest TEXT PRIMARY KEY, id TEXT NOT NULL UNIQUE, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            kind TEXT NOT NULL CHECK (kind IN (\'web\',\'bearer\')), csrf TEXT NOT NULL, label TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
        CREATE TABLE IF NOT EXISTS resets (user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, digest TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS failures (bucket TEXT NOT NULL, at INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS failures_bucket ON failures(bucket, at);');
    return $open[$path]=$db;
}

/* ---------- accounts (also used by tools/echo_users.php) ---------- */
function echo_valid_name(string $name): bool { return (bool)preg_match('/\A[a-z0-9][a-z0-9._-]{0,31}\z/D',$name); }
function echo_hash_password(string $password): string {
    if (strlen($password)<10 || strlen($password)>1024) throw new InvalidArgumentException('Password must be 10 to 1024 bytes');
    if (defined('PASSWORD_ARGON2ID')) return password_hash($password,PASSWORD_ARGON2ID);
    if (strlen($password)>72) throw new InvalidArgumentException('Without Argon2id, passwords are limited to 72 bytes (bcrypt)');
    return password_hash($password,PASSWORD_BCRYPT,['cost'=>12]);
}
function echo_user_add(PDO $db,string $name,string $password): int {
    if (!echo_valid_name($name)) throw new InvalidArgumentException('Name: 1 to 32 of a-z 0-9 . _ - starting with a letter or digit');
    $db->prepare('INSERT INTO users (name,hash,created) VALUES (?,?,?)')->execute([$name,echo_hash_password($password),time()]);
    return (int)$db->lastInsertId();
}
function echo_user_id(PDO $db,string $name): int {
    $s=$db->prepare('SELECT id FROM users WHERE name=?');$s->execute([$name]);$id=$s->fetchColumn();
    if ($id===false) throw new InvalidArgumentException('No such user');
    return (int)$id;
}
/* Password change, disable and explicit revoke all end every session of that user. The first two also cancel a reset link. */
function echo_user_passwd(PDO $db,string $name,string $password): void {
    $id=echo_user_id($db,$name);
    $db->prepare('UPDATE users SET hash=? WHERE id=?')->execute([echo_hash_password($password),$id]);
    echo_revoke_user($db,$id);
    echo_reset_cancel($db,$id);
}
function echo_user_disable(PDO $db,string $name,bool $disabled): void {
    $id=echo_user_id($db,$name);
    $db->prepare('UPDATE users SET disabled=? WHERE id=?')->execute([$disabled?1:0,$id]);
    if ($disabled) { echo_revoke_user($db,$id);echo_reset_cancel($db,$id); }
}
function echo_revoke_user(PDO $db,int $id): int {
    $s=$db->prepare('DELETE FROM sessions WHERE user_id=?');$s->execute([$id]);return $s->rowCount();
}

/* ---------- password reset links ---------- */
/* One live link per account: a new one replaces the old. Only its digest is stored, and making
 * one changes nothing else, so the old password and sessions work until the link is used. */
function echo_reset_create(PDO $db,string $name,int $now): string {
    $s=$db->prepare('SELECT id,disabled FROM users WHERE name=?');$s->execute([$name]);$u=$s->fetch();
    if (!$u) throw new InvalidArgumentException('No such user');
    if ($u['disabled']) throw new InvalidArgumentException('That account is disabled; enable it first');
    $token=echo_b64url(random_bytes(32));
    $db->prepare('INSERT OR REPLACE INTO resets (user_id,digest,expires) VALUES (?,?,?)')->execute([(int)$u['id'],echo_digest($token),$now+ECHO_RESET_TTL]);
    return $token;
}
function echo_reset_cancel(PDO $db,int $id): void { $db->prepare('DELETE FROM resets WHERE user_id=?')->execute([$id]); }
/* Returns the account name, or null when the link is unknown, used or expired. A password that
 * is refused (InvalidArgumentException) does not use the link up. */
function echo_reset_use(PDO $db,string $token,string $password,int $now): ?string {
    if (!preg_match('/\A[A-Za-z0-9_-]{43}\z/D',$token)) return null;
    $digest=echo_digest($token);
    $s=$db->prepare('SELECT u.id,u.name FROM resets r JOIN users u ON u.id=r.user_id WHERE r.digest=? AND r.expires>? AND u.disabled=0');
    $s->execute([$digest,$now]);$u=$s->fetch();
    if (!$u) return null;
    $hash=echo_hash_password($password);
    $db->beginTransaction();
    try {
        // The delete decides who used the link when two requests race.
        $d=$db->prepare('DELETE FROM resets WHERE digest=?');$d->execute([$digest]);
        if (!$d->rowCount()) { $db->rollBack();return null; }
        $db->prepare('UPDATE users SET hash=? WHERE id=?')->execute([$hash,$u['id']]);
        echo_revoke_user($db,(int)$u['id']);
        $db->prepare('DELETE FROM failures WHERE bucket=?')->execute(['name:'.$u['name']]);
        $db->commit();
    } catch (Throwable $e) { if ($db->inTransaction()) $db->rollBack();throw $e; }
    return $u['name'];
}

/* ---------- tokens and sessions ---------- */
function echo_b64url(string $bytes): string { return rtrim(strtr(base64_encode($bytes),'+/','-_'),'='); }
function echo_digest(string $token): string { return hash('sha256',$token); }
function echo_session_create(PDO $db,int $userId,string $kind,string $label,int $now): array {
    $token=echo_b64url(random_bytes(32));
    $row=['digest'=>echo_digest($token),'id'=>echo_b64url(random_bytes(9)),'user_id'=>$userId,'kind'=>$kind,'csrf'=>echo_b64url(random_bytes(32)),'label'=>$label,'created'=>$now,'seen'=>$now];
    $db->prepare('INSERT INTO sessions (digest,id,user_id,kind,csrf,label,created,seen) VALUES (:digest,:id,:user_id,:kind,:csrf,:label,:created,:seen)')->execute($row);
    return ['token'=>$token]+$row;
}
function echo_session_expiry(array $s): int {
    $l=ECHO_LIFETIME[$s['kind']];
    return min((int)$s['created']+$l['absolute'],(int)$s['seen']+$l['idle']);
}
/* Looks a token up by digest; deletes it when expired or its user is disabled. */
function echo_session_lookup(PDO $db,string $token,string $kind,int $now): ?array {
    if (!preg_match('/\A[A-Za-z0-9_-]{43}\z/D',$token)) return null;
    $s=$db->prepare('SELECT s.*, u.name, u.disabled FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.digest=?');
    $s->execute([echo_digest($token)]);$row=$s->fetch();
    if (!$row || $row['kind']!==$kind) return null;
    if ($row['disabled'] || echo_session_expiry($row)<=$now) {
        $db->prepare('DELETE FROM sessions WHERE digest=?')->execute([$row['digest']]);return null;
    }
    if ($now-(int)$row['seen']>=ECHO_SEEN_WRITE) {
        $db->prepare('UPDATE sessions SET seen=? WHERE digest=?')->execute([$now,$row['digest']]);$row['seen']=$now;
    }
    return $row;
}

/* ---------- request model ---------- */
/* Builds the request array from PHP globals. Headers come from $_SERVER HTTP_* only for
 * Authorization, Cookie-independent CSRF and fetch metadata; identity never comes from a header. */
function echo_request(): array {
    $h=[];
    foreach (['HTTP_AUTHORIZATION'=>'authorization','HTTP_ORIGIN'=>'origin','HTTP_SEC_FETCH_SITE'=>'sec-fetch-site','HTTP_X_ECHO_CSRF'=>'x-echo-csrf','CONTENT_TYPE'=>'content-type','HTTP_HOST'=>'host','HTTP_ACCEPT'=>'accept','HTTP_USER_AGENT'=>'user-agent'] as $k=>$v)
        if (isset($_SERVER[$k]) && is_string($_SERVER[$k])) $h[$v]=$_SERVER[$k];
    // Apache drops Authorization for PHP unless CGIPassAuth or a rewrite copies it.
    if (!isset($h['authorization']) && isset($_SERVER['REDIRECT_HTTP_AUTHORIZATION'])) $h['authorization']=(string)$_SERVER['REDIRECT_HTTP_AUTHORIZATION'];
    return ['method'=>(string)($_SERVER['REQUEST_METHOD']??'GET'),'query'=>$_GET,'headers'=>$h,'cookies'=>$_COOKIE,
        'https'=>($_SERVER['HTTPS']??'')==='on','addr'=>(string)($_SERVER['REMOTE_ADDR']??''),
        'remote_user'=>(string)($_SERVER['REMOTE_USER']??''),'auth_type'=>strtolower((string)($_SERVER['AUTH_TYPE']??'')),
        'sapi'=>PHP_SAPI,'now'=>time(),'body_reader'=>fn()=>(string)file_get_contents('php://input',false,null,0,8192)];
}

/* Who is calling. Returns null when not authenticated. Shape:
 * ['mode','user','name','kind'(basic|web|bearer),'session'?,'csrf'?]. 'user' keys per-user grants. */
function echo_identity(array $cfg,array $req): ?array {
    if (!$req['https']) return null;
    $mode=echo_auth_mode($cfg);
    if ($mode==='basic') {
        $u=(string)($cfg['auth_user']??'');
        if ($req['sapi']!=='apache2handler' || $u==='' || $req['remote_user']!==$u || $req['auth_type']!=='basic') return null;
        return ['mode'=>'basic','user'=>'basic','name'=>$u,'kind'=>'basic'];
    }
    if ($mode!=='session') return null;
    $db=echo_auth_db($cfg);
    $auth=$req['headers']['authorization']??'';
    if ($auth!=='') {
        // A bearer request never falls back to the cookie, so a bad token is a clear 401.
        if (!preg_match('/\ABearer ([A-Za-z0-9_-]{43})\z/D',$auth,$m)) return null;
        $row=echo_session_lookup($db,$m[1],'bearer',$req['now']);
    } else {
        $c=$req['cookies'][ECHO_COOKIE]??'';
        $row=is_string($c)?echo_session_lookup($db,$c,'web',$req['now']):null;
    }
    if (!$row) return null;
    return ['mode'=>'session','user'=>'u'.$row['user_id'],'name'=>$row['name'],'kind'=>$row['kind'],'session'=>$row['id'],'digest'=>$row['digest'],'csrf'=>$row['csrf'],'expires'=>echo_session_expiry($row)];
}

/* Grants keep their exact URL format and signature input; only the HMAC key is derived per
 * user, so a grant issued to one account fails for every other account. Basic mode keeps the
 * raw key (one shared user). */
function echo_grant_key(string $key,array $who): string {
    return $who['mode']==='basic'?$key:hash_hmac('sha256',"echo-grant-user-v1\n".$who['user'],$key,true);
}

/* ---------- endpoint ---------- */
function echo_response(int $status,?array $body=null,array $headers=[]): array {
    return ['status'=>$status,'headers'=>$headers,'body'=>$body===null?'':json_encode($body,JSON_UNESCAPED_SLASHES|JSON_THROW_ON_ERROR)];
}
function echo_cookie(string $value,int $expires): string {
    return ECHO_COOKIE.'='.$value.'; Path=/; Expires='.gmdate('D, d M Y H:i:s \G\M\T',$expires).'; Secure; HttpOnly; SameSite=Strict';
}
/* Same-origin proof for cookie-carrying POSTs: Sec-Fetch-Site when sent, else Origin must equal the Host. */
function echo_same_origin(array $req): bool {
    $site=$req['headers']['sec-fetch-site']??null;
    if ($site!==null) return $site==='same-origin';
    $origin=$req['headers']['origin']??null;$host=$req['headers']['host']??null;
    return is_string($origin)&&is_string($host)&&hash_equals('https://'.strtolower($host),strtolower($origin));
}
function echo_rate_bucket_ip(string $addr): string {
    // IPv6 clients usually control a whole /64; count them together.
    if (filter_var($addr,FILTER_VALIDATE_IP,FILTER_FLAG_IPV6)) return 'ip:'.substr(bin2hex(inet_pton($addr)),0,16);
    return 'ip:'.$addr;
}
function echo_rate_check(PDO $db,array $buckets,int $now): int {
    $db->prepare('DELETE FROM failures WHERE at<?')->execute([$now-ECHO_RATE['window']]);
    $retry=0;
    foreach ($buckets as $bucket=>$limit) {
        $s=$db->prepare('SELECT COUNT(*) AS n, MIN(at) AS first FROM failures WHERE bucket=?');$s->execute([$bucket]);$r=$s->fetch();
        if ((int)$r['n']>=$limit) $retry=max($retry,(int)$r['first']+ECHO_RATE['window']-$now);
    }
    return $retry;
}
function echo_label(array $req,string $kind,?string $asked): string {
    if (is_string($asked) && preg_match('/\A[\p{L}\p{N} ._()-]{1,40}\z/u',$asked)) return $asked;
    $ua=$req['headers']['user-agent']??'';
    foreach (['iPhone','iPad','Android','Mac OS','Windows','Linux','CrOS'] as $os) if (str_contains($ua,$os)) return ($kind==='web'?'Browser':'App').' on '.$os;
    return $kind==='web'?'Browser':'App';
}

function echo_auth_handle(array $cfg,array $req): array {
    $no=['Cache-Control'=>'no-store'];
    if (!$req['https']) return echo_response(403,['error'=>'https'],$no);
    $mode=echo_auth_mode($cfg);
    $action=$req['query']['action']??'';
    if (!is_string($action)) return echo_response(400,['error'=>'action'],$no);
    $who=echo_identity($cfg,$req);
    if ($action==='me' && $req['method']==='GET') {
        if (!$who) return echo_response(401,['mode'=>$mode],$no+['WWW-Authenticate'=>'Bearer']);
        $out=['mode'=>$mode,'name'=>$who['name'],'kind'=>$who['kind']];
        if ($who['kind']==='web') $out['csrf']=$who['csrf'];
        return echo_response(200,$out,$no);
    }
    if ($mode!=='session') return echo_response(404,['error'=>'mode'],$no);
    $db=echo_auth_db($cfg);
    if ($req['method']!=='POST') return echo_response(405,['error'=>'method'],$no+['Allow'=>'POST']);
    if (!str_starts_with(strtolower($req['headers']['content-type']??''),'application/json')) return echo_response(415,['error'=>'content-type'],$no);
    $body=json_decode(($req['body_reader'])(),true,4);
    if (!is_array($body)) return echo_response(400,['error'=>'body'],$no);

    if ($action==='login') {
        $client=$body['client']??'web';$name=$body['name']??null;$password=$body['password']??null;
        if (!in_array($client,['web','native'],true) || !is_string($name) || !is_string($password) || strlen($password)>1024 || strlen($name)>64) return echo_response(400,['error'=>'body'],$no);
        // Login CSRF: a cookie login must come from this origin. Native logins set no cookie
        // and the token is in a body that cross-site pages cannot read (no CORS headers).
        if ($client==='web' && !echo_same_origin($req)) return echo_response(403,['error'=>'origin'],$no);
        $name=strtolower(trim($name));
        $buckets=[echo_rate_bucket_ip($req['addr'])=>ECHO_RATE['ip'],'name:'.$name=>ECHO_RATE['name']];
        if ($retry=echo_rate_check($db,$buckets,$req['now'])) return echo_response(429,['error'=>'rate'],$no+['Retry-After'=>(string)max(1,$retry)]);
        $s=$db->prepare('SELECT id,hash,disabled FROM users WHERE name=?');$s->execute([$name]);$u=$s->fetch();
        // Spend the same hashing work whether or not the account exists.
        $ok=password_verify($password,$u['hash']??ECHO_DUMMY_HASH) && $u && !$u['disabled'];
        if (!$ok) {
            $ins=$db->prepare('INSERT INTO failures (bucket,at) VALUES (?,?)');
            foreach (array_keys($buckets) as $b) $ins->execute([$b,$req['now']]);
            return echo_response(401,['error'=>'credentials'],$no);
        }
        $db->prepare('DELETE FROM failures WHERE bucket=?')->execute(['name:'.$name]);
        if (password_needs_rehash($u['hash'],defined('PASSWORD_ARGON2ID')?PASSWORD_ARGON2ID:PASSWORD_BCRYPT)) {
            try { $db->prepare('UPDATE users SET hash=? WHERE id=?')->execute([echo_hash_password($password),$u['id']]); } catch (InvalidArgumentException) {}
        }
        $kind=$client==='web'?'web':'bearer';
        $label=echo_label($req,$kind,is_string($body['label']??null)?$body['label']:null);
        // A web login replaces the browser's previous session (fixation defense).
        if ($kind==='web' && $who && $who['kind']==='web') $db->prepare('DELETE FROM sessions WHERE digest=?')->execute([$who['digest']]);
        $sess=echo_session_create($db,(int)$u['id'],$kind,$label,$req['now']);
        $exp=echo_session_expiry($sess);
        // The cookie lives to the absolute limit; the server enforces the idle limit.
        if ($kind==='web') return echo_response(200,['name'=>$name,'csrf'=>$sess['csrf'],'expires'=>$exp],$no+['Set-Cookie'=>echo_cookie($sess['token'],(int)$sess['created']+ECHO_LIFETIME['web']['absolute'])]);
        return echo_response(200,['name'=>$name,'token'=>$sess['token'],'token_type'=>'Bearer','expires'=>$exp],$no);
    }

    if ($action==='reset') {
        // No sign-in needed: the 256-bit token from the link is the proof, so guessing needs no rate limit.
        if (!echo_same_origin($req)) return echo_response(403,['error'=>'origin'],$no);
        $token=$body['token']??null;$new=$body['password']??null;
        if (!is_string($token) || !is_string($new)) return echo_response(400,['error'=>'body'],$no);
        try { $name=echo_reset_use($db,$token,$new,$req['now']); } catch (InvalidArgumentException) { return echo_response(400,['error'=>'password'],$no); }
        if ($name===null) return echo_response(410,['error'=>'link'],$no);
        return echo_response(200,['name'=>$name],$no);
    }

    if (!$who) return echo_response(401,['error'=>'auth'],$no+['WWW-Authenticate'=>'Bearer']);
    // Cookie sessions need the per-session synchronizer token and a same-origin request.
    if ($who['kind']==='web' && (!echo_same_origin($req) || !hash_equals($who['csrf'],(string)($req['headers']['x-echo-csrf']??'')))) return echo_response(403,['error'=>'csrf'],$no);
    $clear=$who['kind']==='web'?['Set-Cookie'=>echo_cookie('',1)]:[];
    $uid=(int)substr($who['user'],1);

    if ($action==='logout') {
        $db->prepare('DELETE FROM sessions WHERE digest=?')->execute([$who['digest']]);
        return echo_response(200,['signedOut'=>true],$no+$clear);
    }
    if ($action==='logout-all') {
        echo_revoke_user($db,$uid);
        return echo_response(200,['signedOut'=>true],$no+$clear);
    }
    if ($action==='password') {
        $old=$body['current']??null;$new=$body['password']??null;
        if (!is_string($old) || !is_string($new) || strlen($old)>1024) return echo_response(400,['error'=>'body'],$no);
        // Guesses count against the same limits as sign-in, so a borrowed session cannot try passwords freely.
        $buckets=[echo_rate_bucket_ip($req['addr'])=>ECHO_RATE['ip'],'name:'.$who['name']=>ECHO_RATE['name']];
        if ($retry=echo_rate_check($db,$buckets,$req['now'])) return echo_response(429,['error'=>'rate'],$no+['Retry-After'=>(string)max(1,$retry)]);
        $s=$db->prepare('SELECT hash FROM users WHERE id=?');$s->execute([$uid]);
        if (!password_verify($old,(string)$s->fetchColumn())) {
            $ins=$db->prepare('INSERT INTO failures (bucket,at) VALUES (?,?)');
            foreach (array_keys($buckets) as $b) $ins->execute([$b,$req['now']]);
            return echo_response(403,['error'=>'credentials'],$no);
        }
        try { $hash=echo_hash_password($new); } catch (InvalidArgumentException) { return echo_response(400,['error'=>'password'],$no); }
        $db->prepare('UPDATE users SET hash=? WHERE id=?')->execute([$hash,$uid]);
        echo_reset_cancel($db,$uid);
        // Every other device signs in again; this one stays.
        $db->prepare('DELETE FROM sessions WHERE user_id=? AND digest<>?')->execute([$uid,$who['digest']]);
        return echo_response(200,['changed'=>true],$no);
    }
    if ($action==='sessions') {
        $s=$db->prepare('SELECT * FROM sessions WHERE user_id=? ORDER BY seen DESC');$s->execute([$uid]);$out=[];
        foreach ($s->fetchAll() as $r) {
            if (echo_session_expiry($r)<=$req['now']) continue;
            $out[]=['id'=>$r['id'],'kind'=>$r['kind'],'label'=>$r['label'],'created'=>(int)$r['created'],'seen'=>(int)$r['seen'],'current'=>$r['id']===$who['session']];
        }
        return echo_response(200,['sessions'=>$out],$no);
    }
    if ($action==='revoke') {
        $id=$body['id']??null;
        if (!is_string($id) || !preg_match('/\A[A-Za-z0-9_-]{12}\z/D',$id)) return echo_response(400,['error'=>'id'],$no);
        $s=$db->prepare('DELETE FROM sessions WHERE id=? AND user_id=?');$s->execute([$id,$uid]);
        if (!$s->rowCount()) return echo_response(404,['error'=>'id'],$no);
        return echo_response(200,['revoked'=>$id],$no+($id===$who['session']?$clear:[]));
    }
    return echo_response(400,['error'=>'action'],$no);
}

function echo_emit(array $r): void {
    http_response_code($r['status']);
    header('X-Content-Type-Options: nosniff');header('Referrer-Policy: no-referrer');
    foreach ($r['headers'] as $k=>$v) header($k.': '.$v);
    if ($r['body']!=='') header('Content-Type: application/json');
    header('Content-Length: '.strlen($r['body']));
    echo $r['body'];
}
