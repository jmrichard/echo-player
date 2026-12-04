#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2026 The Echo Player authors
"""Echo metadata-only MCP. Entrypoint always uses stdio, never HTTP."""
import argparse
from typing import Annotated, Any

from mcp.server.fastmcp import FastMCP
from mcp.types import ToolAnnotations
from pydantic import Field

from catalog import Catalog, DEFAULT_CATALOG

Limit = Annotated[int, Field(strict=True, ge=1, le=100)]
Offset = Annotated[int, Field(strict=True, ge=0)]
Identifier = Annotated[str, Field(strict=True, min_length=1, max_length=200)]
Query = Annotated[str, Field(strict=True, max_length=200)]


class StrictFastMCP(FastMCP):
    """The SDK defaults to ignoring extra inputs; explicitly reject them."""
    async def list_tools(self):
        tools = await super().list_tools()
        for tool in tools:
            tool.inputSchema["additionalProperties"] = False
        return tools

    async def call_tool(self, name, arguments):
        for tool in await self.list_tools():
            if tool.name == name and set(arguments) - set(tool.inputSchema.get("properties", {})):
                raise ValueError("Unsupported tool argument.")
        return await super().call_tool(name, arguments)


def make_server(catalog):
    server = StrictFastMCP(
        "Echo music library",
        instructions="Read-only album and track metadata; page links require existing site authentication. No playback, file access or writes.",
        log_level="ERROR",
    )
    annotations = ToolAnnotations(readOnlyHint=True, destructiveHint=False,
                                  idempotentHint=True, openWorldHint=False)

    @server.tool(annotations=annotations, structured_output=True)
    def list_albums(query: Query = "", artist: Query | None = None,
                    limit: Limit = 25, offset: Offset = 0) -> dict[str, Any]:
        """List albums; optional case-insensitive title/artist search and artist substring filter."""
        return catalog.call("list_albums", query=query, artist=artist, limit=limit, offset=offset)

    @server.tool(annotations=annotations, structured_output=True)
    def get_album(album_id: Identifier) -> dict[str, Any]:
        """Get one exact stable album ID, metadata and track count; use list_tracks for tracks."""
        return catalog.call("get_album", album_id=album_id)

    @server.tool(annotations=annotations, structured_output=True)
    def list_tracks(album_id: Identifier | None = None, artist: Query | None = None,
                    limit: Limit = 25, offset: Offset = 0) -> dict[str, Any]:
        """List track metadata, optionally by exact album ID and case-insensitive artist substring."""
        return catalog.call("list_tracks", album_id=album_id, artist=artist, limit=limit, offset=offset)

    @server.tool(annotations=annotations, structured_output=True)
    def search_tracks(query: Query, album_id: Identifier | None = None,
                      artist: Query | None = None, limit: Limit = 25, offset: Offset = 0) -> dict[str, Any]:
        """Case-insensitive substring search across track title, artist and album title; empty query matches all."""
        return catalog.call("search_tracks", query=query, album_id=album_id,
                            artist=artist, limit=limit, offset=offset)

    @server.tool(annotations=annotations, structured_output=True)
    def get_track(track_id: Identifier) -> dict[str, Any]:
        """Get one exact globally unique stable track ID; returns metadata and page URL, never audio."""
        return catalog.call("get_track", track_id=track_id)

    return server


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--catalog", default=str(DEFAULT_CATALOG),
                        help="Operator-selected schemaVersion 1 catalog; not a tool argument.")
    args = parser.parse_args()
    make_server(Catalog(args.catalog)).run(transport="stdio")


if __name__ == "__main__":
    main()
