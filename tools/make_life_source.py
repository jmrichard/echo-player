#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2026 The Echo Player authors
"""One-off reproducible extraction of owner's BBBUDS Life primitives, no network seeds.
Input is a saved homepage, not executed. Kept for provenance/review, not runtime.
"""
import pathlib,sys
s=pathlib.Path(sys.argv[1]).read_text()
helpers=s[s.index('function xmur3(str)'):s.index('/* ============================================================\n   QR-style')]
qr=s[s.index('function makeQrStyleMatrix'):s.index('\n/* ============================================================',s.index('function makeQrStyleMatrix'))]
step=s[s.index('  function step(){'):s.index('\n  function draw(){',s.index('  function step(){'))]
step=step.replace('function step(){','function step(grid,cols,rows){\n    const next=new Uint8Array(cols*rows),idx=(x,y)=>y*cols+x;').replace('const tmp = grid; grid = next; next = tmp;','return next;')
print("/* Adapted from owner-supplied https://bbbuds.com homepage Life (2026-11-05).\n   xmur3/sfc32/QR-style matrix/FNV and toroidal B3/S23 step retained.\n   No IP lookup, QR verifier, auth code or remote seeds are included. */\nconst EchoLifeCore=(()=>{\n"+helpers+qr+step+"\nreturn {step,hash:fnv1a32,matrix:makeQrStyleMatrix};})();\nif(typeof module!=='undefined')module.exports=EchoLifeCore;")
