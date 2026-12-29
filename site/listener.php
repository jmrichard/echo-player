<?php
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Public entry point for listener pages and their artwork (see server/listener.php). */
declare(strict_types=1);
$path=getenv('ECHO_CONFIG') ?: dirname(__DIR__).'/config/echo.json';
$raw=@file_get_contents($path);
$cfg=$raw===false?null:json_decode($raw,true,16);
if (!is_array($cfg) || !is_string($cfg['private_dir']??null)) {http_response_code(503);header('Content-Length: 0');return;}
$private=rtrim($cfg['private_dir'],'/');
require $private.'/identity.php';
require $private.'/listener.php';
try {
    $req=echo_request();
    if (!isset($_GET['art'])) { echo_emit(echo_listener_handle($cfg,$req,$_FILES,$_POST)); return; }
    $who=echo_identity($cfg,$req);
    $file=$who&&$req['method']==='GET'&&is_string($_GET['art'])?echo_art_file($cfg,$who,$_GET['art']):null;
    header('X-Content-Type-Options: nosniff');header('Referrer-Policy: no-referrer');header('Cache-Control: private, no-cache');header('Vary: Cookie, Authorization');
    if (!$file || !is_file($file)) {http_response_code($who?404:401);header('Content-Length: 0');return;}
    // The id changes with every new image; no-cache makes the browser ask, so a withdrawn share stops here.
    $etag='"'.$_GET['art'].'"';header('ETag: '.$etag);
    if (trim((string)($_SERVER['HTTP_IF_NONE_MATCH']??''))===$etag) {http_response_code(304);return;}
    header('Content-Type: image/jpeg');header('Content-Length: '.filesize($file));readfile($file);
}
catch (Throwable) { if (!headers_sent()) {http_response_code(503);header('Cache-Control: no-store');header('Content-Length: 0');} }
