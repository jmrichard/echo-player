<?php
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Session-mode static gate. Apache routes every /echo/ request that is not a PHP endpoint here.
 * Only files under the site directory with an allowlisted extension are served; a small set of
 * generic app-shell files is public so the sign-in page and installed app can load. */
declare(strict_types=1);

const ECHO_GATE_TYPES=['html'=>'text/html; charset=utf-8','css'=>'text/css; charset=utf-8','js'=>'text/javascript; charset=utf-8',
    'json'=>'application/json','webmanifest'=>'application/manifest+json','png'=>'image/png','gif'=>'image/gif','svg'=>'image/svg+xml',
    'woff2'=>'font/woff2','txt'=>'text/plain; charset=utf-8'];

/* Maps a request path to [relative file, public?] or null. No query, no dot segments, no PHP. */
function echo_gate_resolve(string $path): ?array {
    if (!str_starts_with($path,'/echo/') || strlen($path)>512 || preg_match('#//|/\.|\\\\|%|\x00#',$path)) return null;
    $rel=substr($path,6);
    if ($rel==='' || str_ends_with($rel,'/')) $rel.='index.html';
    if (!preg_match('#\A(?:[A-Za-z0-9_-][A-Za-z0-9._-]*/)*[A-Za-z0-9_-][A-Za-z0-9._-]*\.([a-z0-9]+)\z#D',$rel,$m) || !isset(ECHO_GATE_TYPES[$m[1]])) return null;
    return [$rel,echo_gate_public($rel)];
}
function echo_gate_public(string $rel): bool {
    if (in_array($rel,['login/index.html','login.js','sw.js','app.webmanifest','style.css','theme.js','pwa.js','player.js','listener.js','live.js','life-core.js','life.js'],true)) return true;
    return (bool)preg_match('#\A(?:icons|fonts|vendor)/[^/]+\z#D',$rel);
}
function echo_gate_next(string $path): string {
    return '/echo/login/?next='.rawurlencode($path);
}
function echo_gate(array $cfg,array $req,string $site,string $path): void {
    header('X-Content-Type-Options: nosniff');header('Referrer-Policy: no-referrer');
    $deny=function(int $code,array $h=[]) {http_response_code($code);foreach($h as $k=>$v)header("$k: $v");header('Cache-Control: no-store');header('Content-Length: 0');exit;};
    if (!in_array($req['method'],['GET','HEAD'],true)) $deny(405,['Allow'=>'GET, HEAD']);
    if (!$req['https']) $deny(403);
    $r=echo_gate_resolve($path);
    if (!$r) $deny(404);
    [$rel,$public]=$r;
    if (!$public && !echo_identity($cfg,$req)) {
        // Pages send people to sign in; scripted fetches get a plain 401.
        if (str_ends_with($rel,'.html') && str_contains($req['headers']['accept']??'','text/html')) {
            // A link to a shared playlist or listener page survives signing in.
            $q=(string)($_SERVER['QUERY_STRING']??'');
            $deny(302,['Location'=>echo_gate_next($path.(preg_match('/\A[lp]=[0-9a-f]{32}\z/D',$q)?'?'.$q:''))]);
        }
        $deny(401,['WWW-Authenticate'=>'Bearer']);
    }
    clearstatcache(true);
    $base=realpath($site);$file=realpath($site.'/'.$rel);
    if (!$base || !$file || !str_starts_with($file,$base.'/') || !is_file($file)) $deny(404);
    $ext=pathinfo($file,PATHINFO_EXTENSION);$size=filesize($file);$mtime=filemtime($file);
    $etag='"'.dechex($mtime).'-'.dechex($size).'"';
    // Gated files may be cached by this browser only, and must be revalidated (so a sign-out holds).
    header('Cache-Control: '.($public?'no-cache':'private, no-cache'));
    header('ETag: '.$etag);header('Last-Modified: '.gmdate('D, d M Y H:i:s \G\M\T',$mtime));
    if (!$public) header('Vary: Cookie, Authorization');
    if ($rel==='login/index.html') {
        header("Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
        header('X-Frame-Options: DENY');
    }
    if (trim((string)($_SERVER['HTTP_IF_NONE_MATCH']??''))===$etag) {http_response_code(304);exit;}
    header('Content-Type: '.ECHO_GATE_TYPES[$ext]);header('Content-Length: '.$size);
    if ($req['method']==='HEAD') return;
    while (ob_get_level()) ob_end_clean();
    readfile($file);
}
