<?php
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Tap sign-in: Echo as a Watermelon Auth tap-gated surface (session mode only).
 * A record's NTAG 424 DNA chip is verified by the Watermelon verifier, which then redirects the
 * phone here with a single-use v2 grant: ?c=<credential public id>&g=v2.<expires>.<nonce>.<mac>.
 * Echo never sees chip keys. It holds only the surface subkey
 * HMAC-SHA256(tenant chain key, "watermelon-surface-url-v1"), and checks
 *   mac = first 32 hex of HMAC-SHA256(subkey, "v2\n<tenant>\n<surface>\n<credential>\n<expires>\n<nonce>")
 * exactly as Watermelon's grants.verify_v2 does. Single use is enforced here (wm_nonces).
 * A linked record signs its listener in. An unlinked one leaves a short claim that the
 * listener confirms from the account page while signed in (a GET never links a record). */
declare(strict_types=1);

const ECHO_TAP_CLAIM_COOKIE='__Host-wmclaim';
const ECHO_TAP_CLAIM_TTL=600;
const ECHO_TAP_RATE=20;                // failed taps per client address per ECHO_RATE window

/* ['tenant','surface','key'] or null when tap sign-in is not configured (feature off). */
function echo_tap_cfg(array $cfg): ?array {
    $w=$cfg['auth']['watermelon']??null;
    if (!is_array($w)) return null;
    $tenant=$w['tenant']??'';$surface=$w['surface']??'';$file=$w['subkey_file']??'';
    if (!is_string($tenant)||!is_string($surface)||!is_string($file)||$tenant===''||$surface===''||$file==='') return null;
    $hex=@file_get_contents($file);
    if (!is_string($hex) || !preg_match('/\A([0-9a-f]{64})\s*\z/D',$hex,$m)) return null;
    return ['tenant'=>$tenant,'surface'=>$surface,'key'=>hex2bin($m[1])];
}
function echo_tap_schema(PDO $db): void {
    $db->exec('CREATE TABLE IF NOT EXISTS wm_nonces (nonce TEXT PRIMARY KEY, expires INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS wm_links (credential TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            label TEXT NOT NULL, created INTEGER NOT NULL, last_tap INTEGER);
        CREATE INDEX IF NOT EXISTS wm_links_user ON wm_links(user_id);
        CREATE TABLE IF NOT EXISTS wm_sessions (digest TEXT PRIMARY KEY REFERENCES sessions(digest) ON DELETE CASCADE, credential TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS wm_claims (digest TEXT PRIMARY KEY, credential TEXT NOT NULL, expires INTEGER NOT NULL);');
}
function echo_tap_valid_credential(string $c): bool { return (bool)preg_match('/\A[A-Za-z0-9._:-]{1,64}\z/D',$c); }

/* Port of grants.verify_v2: [nonce, expires] or null, the same null for every failure. */
function echo_tap_mac(string $key,string $tenant,string $surface,string $credential,int $expires,string $nonce): string {
    return substr(hash_hmac('sha256',"v2\n$tenant\n$surface\n$credential\n$expires\n$nonce",$key),0,32);
}
function echo_tap_verify(string $key,string $token,string $tenant,string $surface,string $credential,int $now): ?array {
    if (!preg_match('/\Av2\.(\d{1,12})\.([0-9a-f]{8})\.([0-9a-f]{32})\z/D',$token,$m)) return null;
    $expires=(int)$m[1];
    if ($expires<$now) return null;
    return hash_equals(echo_tap_mac($key,$tenant,$surface,$credential,$expires,$m[2]),$m[3])?[$m[2],$expires]:null;
}
/* Marks a grant nonce used; false if it was already used. */
function echo_tap_burn(PDO $db,string $nonce,int $expires,int $now): bool {
    $db->prepare('DELETE FROM wm_nonces WHERE expires<?')->execute([$now]);
    $s=$db->prepare('INSERT OR IGNORE INTO wm_nonces (nonce,expires) VALUES (?,?)');$s->execute([$nonce,$expires]);
    return $s->rowCount()===1;
}

/* ---------- small HTML pages (the tap lands on a page, not JSON) ---------- */
function echo_tap_page(int $status,string $title,string $body,array $headers=[]): array {
    $e=fn(string $s)=>htmlspecialchars($s,ENT_QUOTES|ENT_HTML5,'UTF-8');
    $html='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">'
        .($headers['refresh']??'').'<title>'.$e($title).' | Echo</title><link rel="stylesheet" href="/echo/style.css"></head><body><main><div id="content"><section class="intro"><h1>'.$e($title).'</h1>'.$body.'</section></div></main></body></html>';
    unset($headers['refresh']);
    return ['status'=>$status,'headers'=>$headers+['Cache-Control'=>'no-store','Content-Type'=>'text/html; charset=utf-8',
        'Content-Security-Policy'=>"default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"],'body'=>$html];
}
function echo_tap_refused(): array {
    return echo_tap_page(403,'Tap not accepted','<p>This tap could not be used. Hold your phone to the record again, or <a href="/echo/login/">sign in with your password</a>.</p>');
}
function echo_tap_claim_cookie(string $value,int $expires): string {
    return ECHO_TAP_CLAIM_COOKIE.'='.$value.'; Path=/; Expires='.gmdate('D, d M Y H:i:s \G\M\T',$expires).'; Secure; HttpOnly; SameSite=Strict';
}

/* GET /echo/tap.php?c=...&g=... from the verifier's redirect. */
function echo_tap_land(array $cfg,array $req): array {
    $wm=echo_tap_cfg($cfg);
    if (!$req['https'] || echo_auth_mode($cfg)!=='session' || !$wm) return echo_tap_page(404,'Not found','<p>Tap sign-in is not set up here.</p>');
    if ($req['method']!=='GET') return echo_tap_page(405,'Not allowed','',['Allow'=>'GET']);
    $db=echo_auth_db($cfg);echo_tap_schema($db);
    $bucket=['tap-'.echo_rate_bucket_ip($req['addr'])=>ECHO_TAP_RATE];
    if ($retry=echo_rate_check($db,$bucket,$req['now'])) return echo_tap_page(429,'Too many taps','<p>Wait a few minutes and try again.</p>',['Retry-After'=>(string)max(1,$retry)]);
    $c=$req['query']['c']??null;$g=$req['query']['g']??null;
    $grant=is_string($c)&&is_string($g)&&echo_tap_valid_credential($c)?echo_tap_verify($wm['key'],$g,$wm['tenant'],$wm['surface'],$c,$req['now']):null;
    if (!$grant || !echo_tap_burn($db,$grant[0],$grant[1],$req['now'])) {
        $db->prepare('INSERT INTO failures (bucket,at) VALUES (?,?)')->execute([array_key_first($bucket),$req['now']]);
        return echo_tap_refused();
    }
    $s=$db->prepare('SELECT l.user_id,l.label,u.name,u.disabled FROM wm_links l JOIN users u ON u.id=l.user_id WHERE l.credential=?');$s->execute([$c]);$link=$s->fetch();
    if (!$link) {
        // Unlinked record: remember it briefly; the listener confirms the link while signed in.
        $token=echo_b64url(random_bytes(32));
        $db->prepare('DELETE FROM wm_claims WHERE expires<?')->execute([$req['now']]);
        $db->prepare('INSERT INTO wm_claims (digest,credential,expires) VALUES (?,?,?)')->execute([echo_digest($token),$c,$req['now']+ECHO_TAP_CLAIM_TTL]);
        return echo_tap_page(200,'New record','<p>This record is not linked to an account yet. <a href="/echo/login/?claim=1">Sign in to link it</a>.</p>',
            ['Set-Cookie'=>echo_tap_claim_cookie($token,$req['now']+ECHO_TAP_CLAIM_TTL),'refresh'=>'<meta http-equiv="refresh" content="0;url=/echo/login/?claim=1">']);
    }
    if ($link['disabled']) return echo_tap_refused();
    // A tap replaces this browser's previous web session (fixation defense, as password login does).
    $old=$req['cookies'][ECHO_COOKIE]??'';
    if (is_string($old) && preg_match('/\A[A-Za-z0-9_-]{43}\z/D',$old)) $db->prepare('DELETE FROM sessions WHERE digest=?')->execute([echo_digest($old)]);
    $sess=echo_session_create($db,(int)$link['user_id'],'web','Record: '.$link['label'],$req['now']);
    $db->prepare('INSERT INTO wm_sessions (digest,credential) VALUES (?,?)')->execute([$sess['digest'],$c]);
    $db->prepare('UPDATE wm_links SET last_tap=? WHERE credential=?')->execute([$req['now'],$c]);
    // A page, not a redirect: a browser that counts the cross-site redirect chain would withhold the
    // SameSite=Strict session cookie on a 303, so the move into the library starts from this page.
    $e=htmlspecialchars((string)$link['name'],ENT_QUOTES|ENT_HTML5,'UTF-8');
    return echo_tap_page(200,'Signed in',"<p>Signed in as <b>$e</b>. <a href=\"/echo/\">Open the library →</a></p>",
        ['Set-Cookie'=>echo_cookie($sess['token'],(int)$sess['created']+ECHO_LIFETIME['web']['absolute']),'refresh'=>'<meta http-equiv="refresh" content="1;url=/echo/">']);
}

/* POST /echo/tap.php?action=claim|links|unlink: JSON, signed-in cookie or bearer, CSRF as in auth.php. */
function echo_tap_handle(array $cfg,array $req): array {
    $no=['Cache-Control'=>'no-store'];
    if (($req['query']['action']??'')==='' ) return echo_tap_land($cfg,$req);
    if (!$req['https'] || echo_auth_mode($cfg)!=='session' || !echo_tap_cfg($cfg)) return echo_response(404,['error'=>'off'],$no);
    $action=$req['query']['action'];
    if (!is_string($action)) return echo_response(400,['error'=>'action'],$no);
    if ($req['method']!=='POST') return echo_response(405,['error'=>'method'],$no+['Allow'=>'POST']);
    if (!str_starts_with(strtolower($req['headers']['content-type']??''),'application/json')) return echo_response(415,['error'=>'content-type'],$no);
    $body=json_decode(($req['body_reader'])(),true,4);
    if (!is_array($body)) return echo_response(400,['error'=>'body'],$no);
    $who=echo_identity($cfg,$req);
    if (!$who) return echo_response(401,['error'=>'auth'],$no+['WWW-Authenticate'=>'Bearer']);
    if ($who['kind']==='web' && (!echo_same_origin($req) || !hash_equals($who['csrf'],(string)($req['headers']['x-echo-csrf']??'')))) return echo_response(403,['error'=>'csrf'],$no);
    $db=echo_auth_db($cfg);echo_tap_schema($db);$uid=(int)substr($who['user'],1);

    if ($action==='claim') {
        $t=$req['cookies'][ECHO_TAP_CLAIM_COOKIE]??'';
        $clear=['Set-Cookie'=>echo_tap_claim_cookie('',1)];
        if (!is_string($t) || !preg_match('/\A[A-Za-z0-9_-]{43}\z/D',$t)) return echo_response(404,['error'=>'claim'],$no);
        $s=$db->prepare('SELECT credential,expires FROM wm_claims WHERE digest=?');$s->execute([echo_digest($t)]);$claim=$s->fetch();
        $db->prepare('DELETE FROM wm_claims WHERE digest=?')->execute([echo_digest($t)]);
        if (!$claim || (int)$claim['expires']<$req['now']) return echo_response(404,['error'=>'claim'],$no+$clear);
        $label=$body['label']??'';
        $label=is_string($label)&&preg_match('/\A[\p{L}\p{N} ._()#-]{1,40}\z/u',$label)?$label:'Record';
        $s=$db->prepare('INSERT OR IGNORE INTO wm_links (credential,user_id,label,created) VALUES (?,?,?,?)');$s->execute([$claim['credential'],$uid,$label,$req['now']]);
        if (!$s->rowCount()) return echo_response(409,['error'=>'linked'],$no+$clear);
        return echo_response(200,['linked'=>true,'label'=>$label],$no+$clear);
    }
    if ($action==='links') {
        $s=$db->prepare('SELECT credential,label,created,last_tap FROM wm_links WHERE user_id=? ORDER BY created');$s->execute([$uid]);$out=[];
        foreach ($s->fetchAll() as $r) $out[]=['id'=>substr(hash('sha256',"echo-link\n".$r['credential']),0,16),'label'=>$r['label'],'created'=>(int)$r['created'],'lastTap'=>$r['last_tap']===null?null:(int)$r['last_tap']];
        return echo_response(200,['records'=>$out],$no);
    }
    if ($action==='unlink') {
        $id=$body['id']??null;
        if (!is_string($id) || !preg_match('/\A[0-9a-f]{16}\z/D',$id)) return echo_response(400,['error'=>'id'],$no);
        $s=$db->prepare('SELECT credential FROM wm_links WHERE user_id=?');$s->execute([$uid]);
        foreach ($s->fetchAll(PDO::FETCH_COLUMN) as $cred) {
            if (!hash_equals(substr(hash('sha256',"echo-link\n".$cred),0,16),$id)) continue;
            // Unlinking also ends every session that record started.
            $db->prepare('DELETE FROM sessions WHERE digest IN (SELECT digest FROM wm_sessions WHERE credential=?)')->execute([$cred]);
            $db->prepare('DELETE FROM wm_links WHERE credential=?')->execute([$cred]);
            $cur=$who['kind']==='web'&&!echo_identity($cfg,$req);
            return echo_response(200,['unlinked'=>$id],$no+($cur?['Set-Cookie'=>echo_cookie('',1)]:[]));
        }
        return echo_response(404,['error'=>'id'],$no);
    }
    return echo_response(400,['error'=>'action'],$no);
}

function echo_tap_emit(array $r): void {
    http_response_code($r['status']);
    header('X-Content-Type-Options: nosniff');header('Referrer-Policy: no-referrer');
    foreach ($r['headers'] as $k=>$v) header($k.': '.$v);
    if ($r['body']!=='' && !isset($r['headers']['Content-Type'])) header('Content-Type: application/json');
    header('Content-Length: '.strlen($r['body']));
    echo $r['body'];
}
