# Echo catalog schemaVersion 1

Input is a UTF-8 JSON object read locally, maximum 16 MiB:

```json
{
  "schemaVersion": 1,
  "albums": [
    {
      "id": "album-one",
      "title": "Album One",
      "artist": "Artist",
      "url": "?album=album-one",
      "cover": null,
      "tracks": [
        {
          "id": "album-one-01",
          "number": 1,
          "title": "Track One",
          "artist": "Artist",
          "duration": 123.5,
          "url": "?album=album-one&track=album-one-01",
          "audio": {},
          "cards": []
        }
      ]
    }
  ]
}
```

- `schemaVersion` must be integer 1 (boolean true is not a valid version).
- `albums` and each album's `tracks` must be arrays. Empty arrays are supported.
- Every album/track must be an object, with nonblank string `id` and `title`.
- Album IDs are unique library-wide; **track IDs are also unique library-wide**, not
  merely within an album. Prefix track IDs with an album identifier as necessary.
  Duplicate IDs invalidate the whole snapshot; never silently choose one.
- `artist` may be a string/null/absent. Tracks inherit album artist when absent/null/empty.
- `number` may be a nonnegative integer/null/absent. Booleans are invalid.
- `duration` is seconds, finite nonnegative number/null/absent. Booleans and strings
  are invalid. The server does not infer duration from audio files.
- `url` may be a string/null/absent. Unsafe, non-page, or unrecognized URL values
  become null, not an error. Only HTTPS pages under the configured public origin's `/echo/` are returned.
  Relative page URLs resolve against `<public_origin>/echo/`.
- Query selectors, if present, must be `album` and/or `track`, each once, with values
  matching `[A-Za-z0-9_.:-]{1,200}`. Other query keys are rejected, not stripped into
  a misleading different link. Fragments must be a safe anchor using the same
  character set, or the same album/track selector syntax. No credential parameters.
- `cover` is ignored regardless of shape (null, string, object or future extension).
- `audio`, `cards`, `source` and **all other unknown fields** are ignored and never
  returned. The agreed producer may retain them for the web player.
- Invalid required/core fields invalidate the whole snapshot with a generic safe
  `invalid_catalog` error. An unreadable/missing file gives `catalog_unavailable`.
- IDs are catalog keys, not filesystem paths. Tool inputs never influence the file
  opened. Matching is exact/case-sensitive. IDs used by tool clients should fit the
  documented 200-character limit.

Responses deliberately omit cover/audio/cards because they may contain private
file paths, raw-media links or future credentials. Album responses do not nest
tracks; enumerate `list_tracks(album_id=...)` with explicit pagination.

Catalog operators should write to a temporary neighboring file then atomically
replace `library.json`. No mtime cache or hidden manifest fallback is used, so each
call validates the complete current snapshot. A call during a non-atomic write may
receive `invalid_catalog`, then recover automatically on the next call.
