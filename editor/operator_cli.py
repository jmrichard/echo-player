#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2026 The Echo Player authors
"""Private recovery/rollback, dry-run unless --apply. Run under host-lock as www-data."""
import argparse,json,pathlib,sys
from core import Engine,read
p=argparse.ArgumentParser(description=__doc__);p.add_argument('--config',required=True);p.add_argument('action',choices=['recover','rollback']);p.add_argument('--published',help='Exact currently published revision preimage');p.add_argument('--apply',action='store_true');a=p.parse_args();e=Engine(a.config)
if not a.apply:print(json.dumps({'dryRun':True,'action':a.action,'published':str((e.root/'current').readlink()) if (e.root/'current').is_symlink() else None}));sys.exit(0)
r=read(e.root/'draft.json');print(json.dumps(e.run(dict(op=a.action,revision=r['id'],published=a.published),'operator:private-cli')))
