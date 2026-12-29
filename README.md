# Echo Player

Echo Player (repository `echo-player`) is a small, private, self-hosted music player for a few albums and one live
radio stream. It is a static site (HTML, CSS, vanilla JavaScript) plus two short PHP
endpoints, built for a handful of listeners. Listeners sign in either with one shared
HTTP Basic login or with their own accounts (see [Listener accounts](#listener-accounts)).

- One persistent `<audio>` element survives internal navigation (Library, album,
  song, docs pages) without reloading.
- Audio is never linked directly: the browser asks `audio.php` for a short-lived
  HMAC-signed URL (10 minutes for songs, 3 minutes for live HLS), and the private
  backend checks the signature, expiry, track version and byte ranges.
- Live radio reflects one existing HLS program through a strict playlist grammar
  (`server/live.php`), with hls.js where the browser lacks native HLS.
- Conway's Game of Life visual for the live station (`site/life-core.js`, `site/life.js`).
- Optional owner editor (`editor/`) for catalog metadata and covers, with revisions,
  preview, publish and rollback.
- Read-only stdio MCP server (`mcp/`) for catalog discovery.
- Installable web app: manifest, app-shell service worker (never audio, catalog or pages),
  Install button where the browser offers one, and lock-screen Media Session controls
  (play, pause, stop, previous, next, seek, 10 s skips, position state).

This repository ships a **silent demo catalog**: placeholder cover and cards, eight
track entries, and no audio files. Pressing Play on a demo track fails cleanly until
you add your own audio as described in `demo/private/README.md`.

## Layout

| Path | What |
|---|---|
| `site/` | Static player served under `/echo/`. `index.html`, `albums/`, `og/`, `pages.json` are generated. |
| `server/` | `delivery.php` (signed song delivery) and `live.php` (signed HLS reflection). Install outside the web root. |
| `editor/` | Owner metadata editor (PHP front, Python engine). |
| `mcp/` | Read-only catalog MCP server (Python, stdio). |
| `tools/` | Catalog/page builders, demo generator, tests. |
| `config/echo.example.json` | Every host, path and user name, as placeholders. |
| `demo/private/` | Example private directory layout and how to add audio. |

## Configuration

Nothing host-specific is in the code. Copy `config/echo.example.json` to
`config/echo.json` (git-ignored), or put it anywhere and set `ECHO_CONFIG`
(for Apache: `SetEnv ECHO_CONFIG /etc/echo/echo.json`).

| Key | Used by | Meaning |
|---|---|---|
| `public_origin` | `tools/presentation.py`, `mcp/catalog.py` | Origin for canonical and Open Graph URLs (`ECHO_PUBLIC_ORIGIN` overrides for MCP) |
| `base_path` | documentation | The player is served at `/echo/` |
| `site_name` | `tools/presentation.py` | `og:site_name` |
| `private_dir` | `site/audio.php` | Directory holding `delivery.php`, `live.php`, `manifest.json`, `signing.key`, `audio/` |
| `auth_user` | `server/identity.php` | Required Basic-auth `REMOTE_USER` when `auth.mode` is `basic` |
| `auth.mode` | `server/identity.php` | `basic` (default, one shared Apache login) or `session` (per-user accounts) |
| `auth.db` | `server/identity.php`, `tools/echo_users.php` | SQLite file for accounts and sessions; empty means `<private_dir>/state/auth.sqlite` |
| `player.preload_next` | `tools/library.py`, `site/player.js` | `true` buffers the next song's grant and audio 30 s before the current one ends (default `false`; a listener can override with `localStorage['echo-preload-next']='on'` or `'off'`) |
| `live.upstream` | `server/live.php` | `http://host:port` of the HLS source (plain HTTP on a private network) |
| `live.title`, `live.source_label` | `tools/library.py`, `site/live.js`, `tools/make_life_gif.js` | Text shown for the live station |
| `build.source_dir` | `tools/build.py` | Folder of FLAC masters to convert |
| `preview.live_segment` | `tools/preview.py` | Optional local `.ts` file for the mock live stream |

The tools fall back to `config/echo.example.json`, so the demo builds with no setup.

## Build the demo

Requires Python 3.11+ with Pillow, Node.js 18+, PHP 8.1+ (for tests).

```sh
python3 tools/make_demo.py       # placeholder cover, cards, catalog JSON
python3 tools/make_icons.py      # generic radio app icons (then: exiftool -all= -overwrite_original site/icons/*.png)
python3 tools/library.py         # HTML pages, social images, pages.json, sw.js VERSION stamp
node tools/make_life_gif.js --out site/life-fallback.gif
node tools/make_life_gif.js --dark --out site/life-fallback-dark.gif
python3 tools/preview.py         # http://127.0.0.1:8769/echo/ (static preview)
```

## Deploy (outline)

1. Serve `site/` at `/echo/` over HTTPS with Basic auth for `auth_user`
   (or per-user accounts, see [Listener accounts](#listener-accounts)).
2. Copy `server/*.php` (including `identity.php`), a `manifest.json`, `signing.key` (32 random bytes) and
   `audio/` into `private_dir`, outside the web root, readable by the PHP user only.
3. Point `ECHO_CONFIG` at your config. Deny direct access to `media/` and `manifest.json`.
4. Installable app: serve `app.webmanifest` as `application/manifest+json`
   (Apache: `AddType application/manifest+json .webmanifest`) and `sw.js` with
   `Cache-Control: no-cache`. Install and the service worker need HTTPS. The manifest link
   uses `crossorigin="use-credentials"` so it is fetched with the listener login (Basic or session cookie).
   After changing any file in `sw.js`'s `SHELL` list, run `python3 tools/pwa.py`
   (`library.py` does this) so browsers pick up the new shell.

## Listener accounts

With `"auth": {"mode": "session"}` each listener has an account and Apache no longer does
the login. `server/identity.php` implements it; `site/auth.php` is its HTTP endpoint and
`site/gate.php` serves the site files.

- **Web**: `POST /echo/auth.php?action=login` with JSON `{"name","password"}` sets
  `__Host-session` (`Secure; HttpOnly; SameSite=Strict; Path=/`). The sign-in and account
  page is `/echo/login/`. Signed-out page requests redirect there; scripted requests get 401.
- **Native apps**: the same call with `"client": "native"` (optional `"label"`) returns
  `{"token", "token_type": "Bearer", "expires"}` and sets no cookie. Send
  `Authorization: Bearer <token>` on every request, media included.
- **Other actions** (POST, JSON body): `logout`, `logout-all`, `sessions` (this account's
  devices), `revoke` (`{"id"}`), `password` (`{"current","password"}`), `reset`
  (`{"token","password"}`, no sign-in, same origin only). `GET ?action=me` returns the signed-in name and, for
  cookie sessions, the CSRF token. Cookie-authenticated POSTs need the
  `X-Echo-CSRF` header and a same-origin request (`Sec-Fetch-Site`, else `Origin`).
- **Lifetimes**: web 14 days idle, 30 days absolute; bearer 30 days idle, 90 days absolute.
- **Storage**: only SHA-256 digests of tokens; passwords with `password_hash` (Argon2id
  where PHP has it, else bcrypt cost 12, rehashed on login when the default changes).
- **Rate limits**: 8 failed logins per name and 20 per client address (IPv6 per /64)
  in 15 minutes, then 429 with `Retry-After`. Unknown names cost the same hashing work.
- **Media grants** keep their URL format. In session mode the HMAC key is derived per
  account (`HMAC(signing.key, "echo-grant-user-v1\n" + user)`), so a grant only plays for
  the account that requested it, and every media request also needs a live session.

Manage accounts on the server, as the PHP user (passwords are read from stdin):

```sh
php tools/echo_users.php add NAME       # also: passwd, reset, disable, enable, revoke, list
```

`passwd`, `disable` and `revoke` end all of that listener's sessions.

Listeners change their own password on `/echo/login/`. For one who forgot it,
`reset NAME` prints a link to send them privately. It works once, for 24 hours, and lets them
choose a new password, which ends all their sessions. Until it is used nothing changes. A newer
link, a password change or `disable` cancels it. Only its digest is stored; the token sits after
`#`, so it stays out of server logs.

### Switching an install to accounts

1. Copy `server/identity.php` and `server/gate.php` into `private_dir` with the other
   backend files, and create `private_dir/state/` owned by the PHP user, mode 700.
2. Add accounts with `tools/echo_users.php`.
3. Set `"auth": {"mode": "session"}` in the config.
4. Replace the Basic-auth block for `/echo/` with a rewrite to the gate (Apache 2.4,
   inside the `<Directory>` that serves `site/`):

   ```apache
   RewriteEngine On
   RewriteCond %{REQUEST_URI} !^/echo/(?:audio|auth|gate|tap|listener)\.php$
   RewriteCond %{REQUEST_URI} !^/echo/admin/
   RewriteRule ^ /echo/gate.php [L]
   CGIPassAuth On   # PHP-FPM/CGI: pass Authorization: Bearer through to PHP
   ```

5. Reload Apache. To roll back, set `auth.mode` to `basic` and restore the Basic-auth
   block; accounts stay in the database for later.

The owner editor still needs its own owner login on top of a listener login.

### Tap sign-in with a record (Watermelon Auth)

Optional, session mode only. Each record carries an NTAG 424 DNA chip managed by a
Watermelon Auth tenant. The Watermelon verifier checks the
chip's signed tap (CMAC, rising counter) and redirects the phone to `/echo/tap.php` with a
single-use grant (`?c=<credential>&g=v2.<expires>.<nonce>.<mac>`). `server/tap.php` checks it
with the tenant's surface subkey, so Echo never holds chip keys.

- **Config**: `auth.watermelon` = `{"tenant", "surface", "subkey_file"}`. The key file holds
  the 32-byte surface subkey as 64 hex characters, mode 600, outside the web root. Any field
  empty turns the feature off (404).
- **First tap** of a record leaves a 10-minute claim and opens `/echo/login/?claim=1`, where a
  signed-in listener confirms **Link record**. A tap never links a record by itself.
- **Later taps** sign that listener in (a web session labelled `Record: <name>`), replacing
  the browser's previous session. The account page lists linked records; **Unlink** also
  ends every session that record started.
- **Limits**: each grant works once (`wm_nonces`), 20 failed taps per address per 15 minutes.
- **Deploy**: copy `server/tap.php` into `private_dir`, add `tap` to the gate rewrite
  exception above, and point the Watermelon surface at `https://<host>/echo/tap.php`.

## Listener pages

Session mode only: `/echo/me/` (My Echo) and `/echo/listeners/`, with `server/listener.php`
behind `site/listener.php`. In `basic` mode the endpoint answers 404 and the pages say so.

- **Private by default.** Favorites, history, the resume point, playlists and songs belong to
  the account. A listener can choose to be listed under a separate name, and choose whether to
  show favorites and a count of linked records. History, resume point, sign-in name, devices and
  record names are never shown to anyone else. Private and nonexistent pages answer the same 404.
- **Playlists** hold catalog songs and the listener's own songs, and can be shared by link with
  signed-in listeners while the owner's page is listed. Making the page private ends all
  sharing, and listing it again creates a new address.
- **Own songs** (`listeners.uploads`): MP3, M4A, WAV or FLAC, identified by content, converted
  by ffmpeg to 64 kbps mono without metadata; the sent file is deleted. Songs can be grouped
  into albums. Artwork (JPEG, PNG, WebP) for songs, albums and playlists is cropped, re-encoded
  at 640 px and shown in the player, pop-out and lock screen. Catalog artwork stays the owner's.
- **Sharing songs and artwork** (`listeners.share_uploads`) also needs `copyright_contact`, which
  is shown on listener pages. Each song and image waits until a host approves it under My Echo.
  Hosts can also take a song down or remove a page from the list. US operators should read
  <https://www.copyright.gov/dmca-directory/> about designating a DMCA agent first.

Setup: copy `server/listener.php` and the updated `server/delivery.php`, `gate.php` and
`identity.php` into `private_dir`, and add `listener` to the gate rewrite exception above. Own
songs also need ffmpeg, PHP GD with JPEG, PNG and WebP, `upload_max_filesize` of at least
`max_upload_mb`, a slightly larger `post_max_size`, and a web server timeout that allows for conversion.

| `listeners` key | Default | Meaning |
| --- | --- | --- |
| `uploads` | `false` | Listeners may add songs and artwork |
| `share_uploads` | `false` | They may ask to share them (needs `copyright_contact`) |
| `copyright_contact` | empty | Address shown for copyright complaints |
| `hosts` | none | Sign-in names that approve shared songs and artwork |
| `max_songs`, `max_upload_mb` | 50, 100 | Per listener, per file |
| `ffmpeg` | `ffmpeg` | Path to ffmpeg |

Data lives in the accounts database and `private_dir/state/listener/`; back up both together.
The album id `uploads` is reserved. `tools/preview_listener.php` runs all of this locally.

## Tests

```sh
mkdir -p evidence                      # some tests write JSON results here (git-ignored)
node tools/test_player.js && node tools/test_life.js && node tools/test_text_life.js
node tools/test_theme.js && node tools/test_life_gif.js && node tools/test_live_meta.js site/live.js
node tools/test_preload.js             # next-song grant prefetch and preload (flag on and off)
node tools/test_pwa.js                 # manifest, icons, service worker, install prompt, Media Session
php -d zend.assertions=1 -d assert.exception=1 tools/test_live.php server/live.php
php tools/test_auth.php                # accounts, sessions, bearer, CSRF, rate limits, reset links, gate paths
php tools/test_listener.php            # listener pages: privacy, sharing, uploads, artwork, password change
node tools/test_listener_browser.js    # the same in real browsers (php, ffmpeg, Playwright; makes its own audio)
php tools/test_tap.php                 # tap sign-in: Watermelon v2 grants, claims, unlink
(cd tools && python3 test_presentation.py && python3 test_library.py)
(cd editor && python3 -m unittest test_core test_original_png)
(cd mcp && .venv/bin/python -m unittest test_echo)
```

`tools/test_*_browser.js`, `tools/test_popout.js` and `editor/test_*browser.js`
drive a real Chromium against a local fixture. They need user-supplied audio (the demo
is silent): put MP3s and a delivery `manifest.json` under `imports/delivery64/` first.

## License

Apache-2.0, see `LICENSE` and `NOTICE`. Third-party parts: `THIRD_PARTY.md`.
Files carry SPDX headers; `REUSE.toml` covers generated and binary files.
