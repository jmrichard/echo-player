# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2026 The Echo Player authors
"""Run with the isolated MCP Python: python -m unittest discover -s mcp -p 'test_*.py' -v."""
import asyncio
import copy
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

from catalog import BASE_HOST as HOST, BASE_URL as BASE, Catalog, MAX_BYTES, page_url

HERE = Path(__file__).resolve().parent
FIXTURE = HERE / "fixtures" / "library.json"
TOOLS = {"list_albums", "get_album", "list_tracks", "search_tracks", "get_track"}


class CatalogTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=HERE)
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "library.json"
        self.data = json.loads(FIXTURE.read_text())
        self.save()
        self.catalog = Catalog(self.path)

    def save(self):
        self.path.write_text(json.dumps(self.data))

    def error(self, code):
        self.assertEqual(self.catalog.call("list_albums")["error"]["code"], code)

    def test_two_albums_three_tracks(self):
        self.assertEqual(self.catalog.list_albums()["total"], 2)
        self.assertEqual(self.catalog.list_tracks()["total"], 3)

    def test_pagination(self):
        first = self.catalog.list_tracks(limit=2)
        self.assertEqual((first["count"], first["total"], first["offset"], first["next_offset"], first["has_more"]), (2, 3, 0, 2, True))
        last = self.catalog.list_tracks(limit=2, offset=2)
        self.assertEqual((last["count"], last["next_offset"], last["has_more"]), (1, None, False))
        self.assertEqual(self.catalog.list_tracks(offset=30)["count"], 0)

    def test_limit_validation(self):
        for limit, offset in [(0, 0), (101, 0), (True, 0), (1, -1), (1, False)]:
            self.assertEqual(self.catalog.call("list_tracks", limit=limit, offset=offset)["error"]["code"], "invalid_arguments")

    def test_search_casefold_and_substrings(self):
        self.assertEqual(self.catalog.search_tracks("MOON")["total"], 2)
        self.assertEqual(self.catalog.search_tracks("eChO aRtIsT")["total"], 2)
        self.assertEqual(self.catalog.search_tracks("night SKY")["total"], 1)
        self.assertEqual(self.catalog.search_tracks("missing")["total"], 0)
        self.assertEqual(self.catalog.search_tracks("")["total"], 3)

    def test_album_and_artist_filters(self):
        self.assertEqual(self.catalog.search_tracks("moon", album_id="first")["total"], 1)
        self.assertEqual(self.catalog.list_tracks(artist="guEST")["total"], 1)
        self.assertEqual(self.catalog.list_albums(query="LIGHT", artist="EcHo")["total"], 1)

    def test_exact_ids(self):
        self.assertEqual(self.catalog.get_album("first")["track_count"], 2)
        self.assertEqual(self.catalog.get_track("first-02")["artist"], "Echo Artist")
        for method, args in [("get_album", {"album_id": "FIRST"}), ("get_track", {"track_id": "../../secret"}), ("list_tracks", {"album_id": "absent"})]:
            self.assertEqual(self.catalog.call(method, **args)["error"]["code"], "not_found")

    def test_duplicate_album_ids(self):
        self.data["albums"][1]["id"] = "first"
        self.save()
        self.error("invalid_catalog")

    def test_duplicate_track_ids_global(self):
        self.data["albums"][1]["tracks"][0]["id"] = "first-01"
        self.save()
        self.error("invalid_catalog")

    def test_invalid_schema(self):
        for value in [{}, [], {"schemaVersion": 2, "albums": []}, {"schemaVersion": True, "albums": []}, {"schemaVersion": 1, "albums": {}}, {"schemaVersion": 1, "albums": [None]}]:
            self.data = value
            self.save()
            self.error("invalid_catalog")

    def test_invalid_track_fields(self):
        base = copy.deepcopy(self.data)
        for field, value in [("id", 1), ("id", ""), ("title", []), ("artist", {}), ("number", True), ("duration", -1), ("duration", float("nan"))]:
            self.data = copy.deepcopy(base)
            self.data["albums"][0]["tracks"][0][field] = value
            self.save()
            self.error("invalid_catalog")

    def test_missing_file(self):
        self.path.unlink()
        result = self.catalog.call("get_track", track_id="first-01")
        self.assertEqual(result["error"]["code"], "catalog_unavailable")
        self.assertNotIn(str(self.path), json.dumps(result))

    def test_invalid_json_and_encoding(self):
        for raw in [b"{", b"\xff"]:
            self.path.write_bytes(raw)
            self.error("invalid_catalog")

    def test_catalog_size_bound(self):
        with patch("catalog.MAX_BYTES", 10):
            self.error("invalid_catalog")

    def test_unknown_fields_cover_and_assets_ignored(self):
        self.data["albums"][0]["cover"] = ["deliberately unrecognized shape"]
        self.data["password"] = "fixture-secret"
        self.save()
        all_results = [self.catalog.list_albums(), self.catalog.list_tracks(), self.catalog.get_album("first"), self.catalog.get_track("first-01")]
        serialized = json.dumps(all_results)
        for forbidden in ["fixture-secret", "/private/", "audio", "cards", "cover", "password", "source"]:
            self.assertNotIn(forbidden, serialized)

    def test_urls_allow_only_pages(self):
        self.assertEqual(page_url("albums/first/#track-1"), BASE + "albums/first/#track-1")
        self.assertEqual(page_url("/echo/index.html#one"), BASE + "index.html#one")
        self.assertEqual(page_url("?album=first&track=first-01"), BASE + "?album=first&track=first-01")
        self.assertEqual(page_url("#album=first&track=first-01"), BASE + "#album=first&track=first-01")
        for unsafe in ["https://user:pass@" + HOST + "/echo/", "https://evil.example/echo/", "//evil.example/echo/", "../private/", "%2e%2e/private/", "%252e%252e/private/", "/other/", "index.html?token=secret", "index.html%3ftoken=secret", "file:///private/file", "media/01.mp3", "artwork/secret", "library.json", ".env", "index.html\n", "\\evil/", "index.html#token=secret"]:
            self.assertIsNone(page_url(unsafe), unsafe)

    def test_url_invalid_omitted_without_exposing(self):
        self.data["albums"][0]["tracks"][0]["url"] = "https://user:pass@" + HOST + "/echo/?token=secret"
        self.save()
        self.assertIsNone(self.catalog.get_track("first-01")["url"])

    def test_fresh_per_call(self):
        self.assertEqual(self.catalog.get_album("first")["title"], "First Light")
        self.data["albums"][0]["title"] = "Changed"
        self.save()
        self.assertEqual(self.catalog.get_album("first")["title"], "Changed")

    def test_unsupported_tool(self):
        self.assertEqual(self.catalog.call("load")["error"]["code"], "unsupported_tool")

    def test_empty_catalog(self):
        self.data["albums"] = []
        self.save()
        self.assertEqual(self.catalog.list_tracks()["total"], 0)


class ProtocolTests(unittest.TestCase):
    def test_real_stdio_sdk_protocol(self):
        async def exercise():
            from mcp import ClientSession, StdioServerParameters
            from mcp.client.stdio import stdio_client
            params = StdioServerParameters(command=sys.executable,
                args=[str(HERE / "server.py"), "--catalog", str(FIXTURE)])
            async with stdio_client(params) as (reader, writer):
                async with ClientSession(reader, writer) as session:
                    initialized = await session.initialize()
                    self.assertEqual(initialized.serverInfo.name, "Echo music library")
                    tools = (await session.list_tools()).tools
                    self.assertEqual({tool.name for tool in tools}, TOOLS)
                    for tool in tools:
                        self.assertTrue(tool.annotations.readOnlyHint)
                        self.assertFalse(tool.annotations.destructiveHint)
                        self.assertFalse(tool.annotations.openWorldHint)
                    cases = [
                        ("list_albums", {}, "total", 2),
                        ("get_album", {"album_id": "first"}, "track_count", 2),
                        ("list_tracks", {"album_id": "first", "limit": 1}, "total", 2),
                        ("search_tracks", {"query": "mOOn"}, "total", 2),
                        ("get_track", {"track_id": "second-01"}, "title", "Moon Song"),
                    ]
                    for name, arguments, field, expected in cases:
                        result = await session.call_tool(name, arguments)
                        self.assertFalse(result.isError)
                        self.assertEqual(result.structuredContent[field], expected)
                    for arguments in [{"limit": 0}, {"offset": -1}, {"limit": True}, {"catalog": "/etc/passwd"}]:
                        result = await session.call_tool("list_tracks", arguments)
                        self.assertTrue(result.isError)
                    unknown = await session.call_tool("play_track", {})
                    self.assertTrue(unknown.isError)
                    missing = await session.call_tool("get_track", {"track_id": "../../etc/passwd"})
                    self.assertEqual(missing.structuredContent["error"]["code"], "not_found")
                    self.assertEqual((await session.list_resources()).resources, [])
                    self.assertEqual((await session.list_prompts()).prompts, [])
                    print("PROTOCOL: initialize OK; tools/list 5 read-only tools; tools/call all 5 OK; invalid/unknown/extra arguments rejected; no resources/prompts", flush=True)
        asyncio.run(asyncio.wait_for(exercise(), timeout=30))

    def test_missing_catalog_protocol(self):
        async def exercise():
            from mcp import ClientSession, StdioServerParameters
            from mcp.client.stdio import stdio_client
            params = StdioServerParameters(command=sys.executable,
                args=[str(HERE / "server.py"), "--catalog", str(HERE / "fixtures" / "absent.json")])
            async with stdio_client(params) as (reader, writer):
                async with ClientSession(reader, writer) as session:
                    await session.initialize()
                    result = await session.call_tool("list_albums", {})
                    self.assertFalse(result.isError)
                    self.assertEqual(result.structuredContent["error"]["code"], "catalog_unavailable")
                    print("PROTOCOL: absent catalog returns safe catalog_unavailable; server stays available", flush=True)
        asyncio.run(asyncio.wait_for(exercise(), timeout=30))


if __name__ == "__main__":
    unittest.main()
