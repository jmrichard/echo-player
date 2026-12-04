# Echo read-only MCP

Local **stdio only** catalog discovery. Five tools; no HTTP listener, downloads,
audio access, publishing, editing, playback control, credentials or authentication
bypass. Connecting it to an MCP client is a separate,
operator-reviewed step. Future write/playback tools are explicitly deferred.

## Runtime / launch

Tested with CPython **3.11.15** and the official SDK **mcp 1.28.0**. Python 3.11+
is recommended. Use a dedicated virtual environment for this server; pydantic and
pydantic-settings are pinned to versions tested with this SDK.

Set up and launch from the repository root:

```sh
uv venv mcp/.venv
uv pip install --python mcp/.venv/bin/python -r mcp/requirements.txt
# stdin/stdout are the MCP protocol, not an interactive shell.
mcp/.venv/bin/python mcp/server.py                                  # site/library.json
mcp/.venv/bin/python mcp/server.py --catalog mcp/fixtures/library.json  # synthetic fixture
```

Default catalog: `site/library.json` relative to the repository, independent of CWD.

Without uv, standard Python provides `python3 -m venv mcp/.venv`, followed by
`mcp/.venv/bin/python -m pip install -r mcp/requirements.txt` from the project root.
`catalog.py` itself uses only the standard library; the MCP transport requires the
pinned SDK. No additional runtime environment variables or secrets are required.
Dependencies are resolved by the package manager; top-level versions are pinned,
not every transitive dependency. See `runtime-lock.txt` for the exercised environment.

## Tool contract

| Tool | Arguments | Result |
|---|---|---|
| `list_albums` | `query=""`, `artist=null`, `limit=25`, `offset=0` | Album page |
| `get_album` | `album_id` | Exact album metadata and `track_count` (not an unbounded track array) |
| `list_tracks` | `album_id=null`, `artist=null`, `limit=25`, `offset=0` | Track page |
| `search_tracks` | `query`, `album_id=null`, `artist=null`, `limit=25`, `offset=0` | Track page |
| `get_track` | `track_id` | Exact track metadata |

All tools advertise read-only, non-destructive, idempotent, closed-world hints.
Unknown tools and extra arguments are rejected. There are no MCP resources/prompts.
IDs are exact, case-sensitive strings, never paths; clients cannot select a catalog.
ID inputs are 1–200 characters, query/filter strings at most 200 characters.

Search is Unicode case-insensitive substring matching over title/artist (albums)
and title/artist/album title (tracks). Empty search matches all. Artist filters use
case-insensitive substrings. Unknown album filters return `not_found` rather than an
ambiguous empty page. Artist falls back to album artist when absent/empty.
Ordering follows the catalog, with no implicit title sorting.

Collection results contain `items`, `count` (this page), `total` (after filters),
`limit` (1–100, integer), `offset` (nonnegative integer), `has_more`, `next_offset`
(null when done). Offset beyond the end returns an empty page and the real total.
Different calls may see a newer catalog; deploy replacements atomically and restart
pagination if editing while enumerating.

Data errors are successful MCP responses carrying
`{"error":{"code":"catalog_unavailable|invalid_catalog|not_found","message":"..."}}`.
Invalid tool arguments/unknown tools use MCP `isError=true`. Errors do not include
catalog paths or raw catalog values. A missing/invalid catalog never prevents
initialization or tool discovery. The catalog size is bounded at 16 MiB.

## Data / security boundary

See [SCHEMA.md](SCHEMA.md). The server projects an explicit allowlist: album
`id,title,artist,url,track_count`; track `id,album_id,album_title,title,artist,number,
duration,url`. It never returns `source`, `audio`, `cards`, `cover`, hashes, private
paths, arbitrary extension fields or embedded media. Cover shapes are intentionally
uninterpreted so string/object/null and future variants do not break discovery.
Trusted catalog operators are responsible for keeping secrets out of titles/IDs.

Returned URLs are only credential-free HTTPS pages under
`<public_origin>/echo/` (from `ECHO_PUBLIC_ORIGIN` or the Echo config file). Relative URLs resolve there, not to the filesystem.
Only extensionless or `.html`/`.htm` pages are allowed; media/artwork/private paths,
traversal, non-Echo origins, userinfo and token query/fragment parameters are rejected
as `url:null`. Album/track selector query parameters and safe page anchors are
allowed. No URL is fetched by the server. Normal site Basic authentication still
applies when opening a link; this server has no passwords or authenticated shares.

The operator's `--catalog` path is local configuration, not a remotely exposed file
read. This is not an OS sandbox: run it as a suitably restricted user if needed.
SDK dependencies contain HTTP support, but this entrypoint unconditionally calls
`run(transport="stdio")` and has no option to open a network listener.

## Verification

```sh
# 21 tests: 19 stdlib catalog tests + 2 subprocess protocol tests.
mcp/.venv/bin/python -m unittest discover -s mcp -p 'test_*.py' -v
# Real SDK initialize / tools/list / all five tools/call against the fixture.
mcp/.venv/bin/python mcp/smoke.py --catalog mcp/fixtures/library.json
```
