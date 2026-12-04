# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2026 The Echo Player authors
"""Shared configuration loader for build tools.

Reads ECHO_CONFIG, else config/echo.json, else config/echo.example.json (placeholder
values, enough to build the demo catalog). Never hard-code hosts or paths in tools."""
import json, os, pathlib
P = pathlib.Path(__file__).resolve().parents[1]
def load():
    env = os.environ.get('ECHO_CONFIG')
    for p in ([pathlib.Path(env)] if env else []) + [P/'config/echo.json', P/'config/echo.example.json']:
        if p.is_file():
            return json.loads(p.read_text())
    raise SystemExit('No Echo config: set ECHO_CONFIG or create config/echo.json')
