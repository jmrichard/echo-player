<?php
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Local session-mode preview with real accounts, for trying the listener pages. Loopback only:
 *   ECHO_CONFIG=/path/to/echo.json php -S 127.0.0.1:8770 tools/preview_listener.php
 * Open http://localhost:8770/echo/. private_dir in that config needs copies of server/*.php, manifest.json
 * and an audio/ folder, as on a real server (README, "Listener pages"). It pretends requests came over
 * HTTPS, which browsers accept for localhost, so never expose this port. */
declare(strict_types=1);
if (PHP_SAPI!=='cli-server' || !in_array($_SERVER['REMOTE_ADDR'],['127.0.0.1','::1'],true)) {http_response_code(403);exit;}
$_SERVER['HTTPS']='on';
$path=(string)parse_url($_SERVER['REQUEST_URI'],PHP_URL_PATH);$site=dirname(__DIR__).'/site';
if ($path==='/') {header('Location: /echo/');exit;}
if (preg_match('#\A/echo/(audio|auth|tap|listener)\.php\z#D',$path,$m)) {require "$site/$m[1].php";return true;}
require $site.'/gate.php';
return true;
