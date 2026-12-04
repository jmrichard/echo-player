# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2026 The Echo Player authors
"""Read-only catalog projection. Standard library only; no network or media access."""
from __future__ import annotations

import json
import math
import re
from pathlib import Path
from urllib.parse import parse_qsl, unquote, urljoin, urlsplit, urlunsplit
from typing import NoReturn

def _base_url() -> str:
    """Public origin from ECHO_PUBLIC_ORIGIN, else the Echo config file (see config/echo.example.json)."""
    import os
    origin = os.environ.get("ECHO_PUBLIC_ORIGIN")
    if not origin:
        root = Path(__file__).resolve().parent.parent
        for candidate in [os.environ.get("ECHO_CONFIG"), root / "config" / "echo.json", root / "config" / "echo.example.json"]:
            if candidate and Path(candidate).is_file():
                origin = json.loads(Path(candidate).read_text()).get("public_origin")
                break
    return (origin or "https://music.example.org").rstrip("/") + "/echo/"


BASE_URL = _base_url()
BASE_HOST = urlsplit(BASE_URL).netloc
DEFAULT_CATALOG = Path(__file__).resolve().parent.parent / "site" / "library.json"
MAX_BYTES = 16 * 1024 * 1024


class CatalogError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def invalid() -> NoReturn:
    raise CatalogError("invalid_catalog", "Catalog does not satisfy schemaVersion 1.")


def text(value, *, required=False):
    if value is None and not required:
        return None
    if not isinstance(value, str) or (required and not value.strip()):
        invalid()
    return value


def selectors(value):
    """Only album/track page selectors, not signed links or credential parameters."""
    if not value:
        return True
    try:
        pairs = parse_qsl(value, strict_parsing=True)
        return bool(pairs) and len(pairs) <= 2 and len({key for key, _ in pairs}) == len(pairs) and all(
            key in {"album", "track"} and re.fullmatch(r"[A-Za-z0-9_.:-]{1,200}", val)
            for key, val in pairs)
    except ValueError:
        return False


def page_url(value):
    """Only credential-free same-origin Echo HTML/page URLs; never raw assets."""
    if not isinstance(value, str) or not value or any(ord(c) < 32 for c in value):
        return None
    try:
        # Decode before joining so encoded traversal, queries and userinfo cannot hide.
        decoded = value
        for _ in range(5):
            new = unquote(decoded)
            if new == decoded:
                break
            decoded = new
        if "%" in decoded or "\\" in decoded or any(c.isspace() for c in decoded):
            return None
        original = urlsplit(decoded)
        if not selectors(original.query) or original.username or original.password:
            return None
        if original.fragment and not (re.fullmatch(r"[A-Za-z0-9_.:-]{1,200}", original.fragment) or selectors(original.fragment)):
            return None
        if any(part in (".", "..") for part in original.path.split("/")):
            return None
        target = urlsplit(urljoin(BASE_URL, decoded))
        if target.scheme != "https" or target.netloc != BASE_HOST:
            return None
        if not target.path.startswith("/echo/"):
            return None
        # Pages only. No media, cover, catalog, credentials or other file URLs.
        suffix = Path(target.path).suffix.lower()
        if suffix not in ("", ".html", ".htm"):
            return None
        if any(p.casefold() in ("media", "audio", "artwork", "cards", "private")
               or p.startswith(".") for p in target.path.split("/") if p):
            return None
        # Preserve original percent-encoding for normal URL rendering.
        safe = urlsplit(urljoin(BASE_URL, value))
        return urlunsplit((safe.scheme, safe.netloc, safe.path, safe.query, safe.fragment))
    except (ValueError, TypeError):
        return None


class Catalog:
    def __init__(self, path=DEFAULT_CATALOG):
        self.path = Path(path)

    def load(self):
        try:
            with self.path.open("rb") as stream:
                raw = stream.read(MAX_BYTES + 1)
            if len(raw) > MAX_BYTES:
                invalid()
            data = json.loads(raw)
        except OSError:
            raise CatalogError("catalog_unavailable", "Catalog is unavailable.") from None
        except (ValueError, UnicodeError, RecursionError):
            invalid()
        if not isinstance(data, dict) or type(data.get("schemaVersion")) is not int or data["schemaVersion"] != 1:
            invalid()
        if not isinstance(data.get("albums"), list):
            invalid()
        albums, tracks, album_ids, track_ids = [], [], set(), set()
        for album in data["albums"]:
            if not isinstance(album, dict) or not isinstance(album.get("tracks"), list):
                invalid()
            aid = text(album.get("id"), required=True)
            if aid in album_ids:
                invalid()
            album_ids.add(aid)
            public_album = {
                "id": aid, "title": text(album.get("title"), required=True),
                "artist": text(album.get("artist")), "url": page_url(album.get("url")),
                "track_count": len(album["tracks"]),
            }
            albums.append(public_album)
            for track in album["tracks"]:
                if not isinstance(track, dict):
                    invalid()
                tid = text(track.get("id"), required=True)
                if tid in track_ids:
                    invalid()
                track_ids.add(tid)
                number = track.get("number")
                if number is not None and (type(number) is not int or number < 0):
                    invalid()
                duration = track.get("duration")
                if duration is not None and (type(duration) not in (int, float) or not math.isfinite(duration) or duration < 0):
                    invalid()
                tracks.append({
                    "id": tid, "album_id": aid, "album_title": public_album["title"],
                    "title": text(track.get("title"), required=True),
                    "artist": text(track.get("artist")) or public_album["artist"],
                    "number": number, "duration": duration, "url": page_url(track.get("url")),
                })
        return albums, tracks

    @staticmethod
    def paginate(items, limit=25, offset=0):
        if type(limit) is not int or not 1 <= limit <= 100 or type(offset) is not int or offset < 0:
            raise CatalogError("invalid_arguments", "limit must be 1..100; offset must be nonnegative.")
        selected = items[offset:offset + limit]
        more = offset + len(selected) < len(items)
        return {"items": selected, "count": len(selected), "total": len(items),
                "limit": limit, "offset": offset, "has_more": more,
                "next_offset": offset + len(selected) if more else None}

    def list_albums(self, query="", artist=None, limit=25, offset=0):
        albums, _ = self.load()
        query = query.casefold()
        items = [a for a in albums if query in (a["title"] + " " + (a["artist"] or "")).casefold()
                 and (artist is None or artist.casefold() in (a["artist"] or "").casefold())]
        return self.paginate(items, limit, offset)

    def get_album(self, album_id):
        albums, _ = self.load()
        return self.find(albums, album_id, "album")

    @staticmethod
    def find(items, item_id, kind):
        for item in items:
            if item["id"] == item_id:
                return item
        raise CatalogError("not_found", f"No matching {kind}.")

    def list_tracks(self, album_id=None, artist=None, limit=25, offset=0, query=""):
        albums, tracks = self.load()
        if album_id is not None:
            self.find(albums, album_id, "album")
        query = query.casefold()
        items = [t for t in tracks if (album_id is None or t["album_id"] == album_id)
                 and (artist is None or artist.casefold() in (t["artist"] or "").casefold())
                 and query in (t["title"] + " " + (t["artist"] or "") + " " + t["album_title"]).casefold()]
        return self.paginate(items, limit, offset)

    def search_tracks(self, query, album_id=None, artist=None, limit=25, offset=0):
        return self.list_tracks(album_id, artist, limit, offset, query)

    def get_track(self, track_id):
        _, tracks = self.load()
        return self.find(tracks, track_id, "track")

    def call(self, method, **arguments):
        try:
            if method not in {"list_albums", "get_album", "list_tracks", "search_tracks", "get_track"}:
                raise CatalogError("unsupported_tool", "Unsupported tool.")
            return getattr(self, method)(**arguments)
        except CatalogError as exc:
            return {"error": {"code": exc.code, "message": str(exc)}}
