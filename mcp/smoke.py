#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2026 The Echo Player authors
"""Bounded real SDK stdio verification; never substitutes fixture for missing live catalog."""
import argparse
import asyncio
import hashlib
import json
from pathlib import Path
import sys

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from catalog import DEFAULT_CATALOG

HERE = Path(__file__).resolve().parent
EXPECTED = {"list_albums", "get_album", "list_tracks", "search_tracks", "get_track"}


async def verify(path):
    before = hashlib.sha256(path.read_bytes()).hexdigest()
    params = StdioServerParameters(command=sys.executable,
        args=[str(HERE / "server.py"), "--catalog", str(path)])
    async with stdio_client(params) as (reader, writer):
        async with ClientSession(reader, writer) as session:
            initialized = await session.initialize()
            tools = (await session.list_tools()).tools
            assert {t.name for t in tools} == EXPECTED
            assert all(t.annotations and t.annotations.readOnlyHint and not t.annotations.destructiveHint and not t.annotations.openWorldHint for t in tools)
            called = set()

            async def call(name, **arguments):
                called.add(name)
                result = await session.call_tool(name, arguments)
                assert not result.isError, "Protocol tool error"
                data = result.structuredContent
                assert data is not None, "Missing structured output"
                if "error" in data:
                    raise RuntimeError(data["error"]["code"])
                return data

            async def collect(name):
                items, offset, total = [], 0, None
                for _ in range(10000):
                    page = await call(name, limit=100, offset=offset)
                    assert page["offset"] == offset and page["count"] == len(page["items"])
                    if total is None:
                        total = page["total"]
                    assert page["total"] == total, "Catalog changed during verification"
                    items.extend(page["items"])
                    if not page["has_more"]:
                        break
                    assert page["next_offset"] > offset
                    offset = page["next_offset"]
                else:
                    raise RuntimeError("Pagination bound exceeded")
                assert len(items) == total
                assert len({i["id"] for i in items}) == total
                return items

            albums = await collect("list_albums")
            tracks = await collect("list_tracks")
            assert sum(a["track_count"] for a in albums) == len(tracks)
            if albums:
                album = await call("get_album", album_id=albums[0]["id"])
                assert album == albums[0]
            if tracks:
                track = await call("get_track", track_id=tracks[0]["id"])
                assert track == tracks[0]
                found = await call("search_tracks", query=track["title"].swapcase(), limit=100)
                assert found["total"] >= 1
            else:
                assert (await call("search_tracks", query=""))["total"] == 0
            assert (await session.list_resources()).resources == []
            assert (await session.list_prompts()).prompts == []
    assert hashlib.sha256(path.read_bytes()).hexdigest() == before, "Catalog changed during verification"
    return {"ok": True, "protocolVersion": initialized.protocolVersion,
            "tools": sorted(EXPECTED), "called": sorted(called),
            "albums": len(albums), "tracks": len(tracks),
            "page_urls": sum(bool(i["url"]) for i in albums + tracks),
            "catalog_unchanged": True}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--catalog", type=Path, default=DEFAULT_CATALOG)
    args = parser.parse_args()
    if not args.catalog.is_file():
        print(json.dumps({"ok": False, "error": "catalog_unavailable", "note": "No fallback used"}))
        return 2
    try:
        result = asyncio.run(asyncio.wait_for(verify(args.catalog.resolve()), timeout=60))
    except Exception:
        # No local paths, private catalog content or subprocess exception details.
        print(json.dumps({"ok": False, "error": "verification_failed"}))
        return 1
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
