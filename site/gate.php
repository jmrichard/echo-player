<?php
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Public entry point for session mode: serves site files to signed-in listeners (server/gate.php). */
declare(strict_types=1);
$path=getenv('ECHO_CONFIG') ?: dirname(__DIR__).'/config/echo.json';
$raw=@file_get_contents($path);
$cfg=$raw===false?null:json_decode($raw,true,16);
if (!is_array($cfg) || !is_string($cfg['private_dir']??null) || ($cfg['auth']['mode']??'basic')!=='session') {http_response_code(503);header('Content-Length: 0');return;}
$private=rtrim($cfg['private_dir'],'/');
require $private.'/identity.php';
require $private.'/gate.php';
try { echo_gate($cfg,echo_request(),__DIR__,(string)parse_url((string)($_SERVER['REQUEST_URI']??''),PHP_URL_PATH)); }
catch (Throwable) { if (!headers_sent()) {http_response_code(503);header('Content-Length: 0');} }
