<?php
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Listener accounts for auth.mode "session". Run as the PHP user (the database must stay
 * writable by it). Passwords are read from stdin, never from arguments or the environment.
 *   php tools/echo_users.php add NAME          (prompts for a password)
 *   php tools/echo_users.php passwd NAME       (new password; signs NAME out everywhere)
 *   php tools/echo_users.php reset NAME        (prints a one-time link, good for 24 hours, that lets NAME choose a new password)
 *   php tools/echo_users.php disable|enable NAME
 *   php tools/echo_users.php revoke NAME       (signs NAME out everywhere)
 *   php tools/echo_users.php list
 * Config: ECHO_CONFIG, else config/echo.json. Database: auth.db, else <private_dir>/state/auth.sqlite. */
declare(strict_types=1);
if (PHP_SAPI!=='cli') exit(1);
require dirname(__DIR__).'/server/identity.php';

function users_fail(string $msg): never { fwrite(STDERR,$msg."\n"); exit(2); }
function users_password(): string {
    $tty=stream_isatty(STDIN);
    if ($tty) { fwrite(STDERR,'Password: '); shell_exec('stty -echo'); }
    $a=rtrim((string)fgets(STDIN),"\r\n");
    if ($tty) { fwrite(STDERR,"\nRepeat: "); $b=rtrim((string)fgets(STDIN),"\r\n"); shell_exec('stty echo'); fwrite(STDERR,"\n"); if (!hash_equals($a,$b)) users_fail('Passwords differ'); }
    return $a;
}

$path=getenv('ECHO_CONFIG') ?: dirname(__DIR__).'/config/echo.json';
$cfg=is_file($path)?json_decode((string)file_get_contents($path),true,16):null;
if (!is_array($cfg) || !is_string($cfg['private_dir']??null)) users_fail("No usable config at $path (set ECHO_CONFIG)");
$dbPath=echo_auth_db_path($cfg);
if (!is_dir(dirname($dbPath))) users_fail('Missing directory '.dirname($dbPath));
$db=echo_auth_db($cfg);
@chmod($dbPath,0600);

[$cmd,$name]=[$argv[1]??'',strtolower($argv[2]??'')];
try {
    switch ($cmd) {
        case 'add': echo_user_add($db,$name,users_password()); echo "added $name\n"; break;
        case 'passwd': echo_user_passwd($db,$name,users_password()); echo "password changed for $name; all sessions ended\n"; break;
        case 'reset':
            $origin=$cfg['public_origin']??'';
            if (echo_auth_mode($cfg)!=='session') users_fail('Reset links need auth.mode "session"');
            if (!is_string($origin) || !preg_match('~\Ahttps?://[^/\s]+/?\z~D',$origin)) users_fail('Set public_origin in the config first');
            echo rtrim($origin,'/').'/echo/login/#reset='.echo_reset_create($db,$name,time())."\n";
            fwrite(STDERR,"Works once, for 24 hours. Anyone who has it can take over $name's account, so send it privately.\n");
            break;
        case 'disable': echo_user_disable($db,$name,true); echo "disabled $name; all sessions ended\n"; break;
        case 'enable': echo_user_disable($db,$name,false); echo "enabled $name\n"; break;
        case 'revoke': $n=echo_revoke_user($db,echo_user_id($db,$name)); echo "ended $n session(s) for $name\n"; break;
        case 'list':
            $now=time();
            foreach ($db->query('SELECT u.id,u.name,u.disabled,(SELECT COUNT(*) FROM sessions s WHERE s.user_id=u.id) AS n FROM users u ORDER BY u.name') as $u)
                printf("%-32s %-8s %d session(s)\n",$u['name'],$u['disabled']?'disabled':'active',$u['n']);
            break;
        default: users_fail('usage: echo_users.php add|passwd|reset|disable|enable|revoke NAME | list');
    }
} catch (InvalidArgumentException|PDOException $e) { users_fail($e->getMessage()); }
