<?php
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Public entry point for tap sign-in with a record's NFC chip (see server/tap.php). */
declare(strict_types=1);
$path=getenv('ECHO_CONFIG') ?: dirname(__DIR__).'/config/echo.json';
$raw=@file_get_contents($path);
$cfg=$raw===false?null:json_decode($raw,true,16);
if (!is_array($cfg) || !is_string($cfg['private_dir']??null)) {http_response_code(503);header('Content-Length: 0');return;}
$private=rtrim($cfg['private_dir'],'/');
require $private.'/identity.php';
require $private.'/tap.php';
try { echo_tap_emit(echo_tap_handle($cfg,echo_request())); }
catch (Throwable) { if (!headers_sent()) {http_response_code(503);header('Cache-Control: no-store');header('Content-Length: 0');} }
