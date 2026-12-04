<?php
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
declare(strict_types=1);
/* Provider boundary: only server-verified identity and explicitly scoped capabilities.
 * No HTTP identity headers, NFC proofs, JWT parser or tenant authority is accepted. */
interface EchoIdentityProvider { public function verify(string $name, string $password): ?array; }
final class EchoLocalOwner implements EchoIdentityProvider {
    public function __construct(private string $file) {}
    public function verify(string $name, string $password): ?array {
        $o=is_file($this->file)?json_decode(file_get_contents($this->file),true):null;
        // Always spend the bcrypt work factor on missing/mismatched account requests.
        $hash=$o['hash']??'$2y$12$BSUyEs6Yd84TG6TR75CwwuyBlzLbA7ADQK.OtXW4cDkAvCjbkZhhy';
        $valid=password_verify($password,$hash);
        if (!$o || !$valid || $password==='' || !hash_equals($o['name'],$name) || ($o['provider']??'')!=='local-owner' || ($o['capabilities']??[])!==['echo:edit','echo:publish']) return null;
        return ['subject'=>'local-owner:'.$o['name'],'capabilities'=>$o['capabilities'],'epoch'=>hash('sha256',json_encode($o))];
    }
}
final class EchoExternalIdentityUnconfigured implements EchoIdentityProvider {
    public function verify(string $name, string $password): ?array { return null; }
}
function echo_owner_principal(array $session, string $owner): ?array {
    if (!isset($session['principal'],$session['issued'],$session['seen']) || time()-$session['issued']>1800 || time()-$session['seen']>900 || !is_file($owner))return null;
    $o=json_decode(file_get_contents($owner),true);
    $p=$session['principal'];
    if (!$o || !hash_equals(hash('sha256',json_encode($o)),$p['epoch']??'') || ($p['capabilities']??[])!==['echo:edit','echo:publish'])return null;
    return $p;
}
