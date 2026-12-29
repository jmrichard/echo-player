<?php
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Public entry point. Only configuration selects the private backend directory. */
declare(strict_types=1);
$path=getenv('ECHO_CONFIG') ?: dirname(__DIR__).'/config/echo.json';
$raw=@file_get_contents($path);
$cfg=$raw===false?null:json_decode($raw,true,16);
if (!is_array($cfg) || !is_string($cfg['private_dir']??null)) {
    http_response_code(503); header('Content-Length: 0'); return;
}
$private=rtrim($cfg['private_dir'],'/');
require $private.'/identity.php';
try { $who=echo_identity($cfg,echo_request()); }
catch (Throwable) { http_response_code(503); header('Content-Length: 0'); return; }
if (isset($_GET['station'])) {
    require $private.'/live.php';
    echo_live($private,$who,(string)($cfg['live']['upstream']??''));
    return;
}
require $private.'/delivery.php';
$upload=null;
if (is_file($private.'/listener.php') && $who) {
    require $private.'/listener.php';
    $upload=fn(string $id): ?array=>echo_upload_file($cfg,$who,$id);
}
echo_delivery($private,$who,$upload);
