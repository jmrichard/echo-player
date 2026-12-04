# Echo Player

Echo Player (repository `echo-player`) is a small, private, self-hosted music player for a few albums and one live
radio stream. It is a static site (HTML, CSS, vanilla JavaScript) plus two short PHP
endpoints, built for a handful of listeners behind HTTP Basic authentication.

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
| `auth_user` | `server/*.php`, `editor/admin.php` | Required Basic-auth `REMOTE_USER` |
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

1. Serve `site/` at `/echo/` over HTTPS with Basic auth for `auth_user`.
2. Copy `server/*.php`, a `manifest.json`, `signing.key` (32 random bytes) and
   `audio/` into `private_dir`, outside the web root, readable by the PHP user only.
3. Point `ECHO_CONFIG` at your config. Deny direct access to `media/` and `manifest.json`.
4. Installable app: serve `app.webmanifest` as `application/manifest+json`
   (Apache: `AddType application/manifest+json .webmanifest`) and `sw.js` with
   `Cache-Control: no-cache`. Install and the service worker need HTTPS. The manifest link
   uses `crossorigin="use-credentials"` so it is fetched with the Basic-auth login.
   After changing any file in `sw.js`'s `SHELL` list, run `python3 tools/pwa.py`
   (`library.py` does this) so browsers pick up the new shell.

## Tests

```sh
mkdir -p evidence                      # some tests write JSON results here (git-ignored)
node tools/test_player.js && node tools/test_life.js && node tools/test_text_life.js
node tools/test_theme.js && node tools/test_life_gif.js && node tools/test_live_meta.js site/live.js
node tools/test_pwa.js                 # manifest, icons, service worker, install prompt, Media Session
php -d zend.assertions=1 -d assert.exception=1 tools/test_live.php server/live.php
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
