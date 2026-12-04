<?php
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Public entry point. Only configuration selects the private backend directory. */
declare(strict_types=1);
$path=getenv('ECHO_CONFIG') ?: dirname(__DIR__).'/config/echo.json';
$raw=@file_get_contents($path);
$cfg=$raw===false?null:json_decode($raw,true,16);
if (!is_array($cfg) || !is_string($cfg['private_dir']??null) || !is_string($cfg['auth_user']??null)) {
    http_response_code(503); header('Content-Length: 0'); return;
}
$private=rtrim($cfg['private_dir'],'/');
if (isset($_GET['station'])) {
    require $private.'/live.php';
    echo_live($private,$cfg['auth_user'],(string)($cfg['live']['upstream']??''));
    return;
}
require $private.'/delivery.php';
echo_delivery($private,$cfg['auth_user']);
