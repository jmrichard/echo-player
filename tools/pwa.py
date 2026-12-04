#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2026 The Echo Player authors
"""Stamp site/sw.js with a VERSION derived from its SHELL files.

Any change to a shell file changes sw.js bytes, which makes browsers install the new
service worker and drop the old shell cache. `--check` exits 1 if the stamp is stale."""
import hashlib,json,pathlib,re,sys
P=pathlib.Path(__file__).resolve().parents[1];SITE=P/'site';SW=SITE/'sw.js'
def shell(text):return json.loads(re.search(r'^const SHELL=(\[.*\]);$',text,re.M).group(1))
def version(text):
 h=hashlib.sha256()
 for url in shell(text):
  assert url.startswith('/echo/') and '..' not in url,url
  h.update(url.encode()+b'\0'+(SITE/url.removeprefix('/echo/')).read_bytes()+b'\0')
 return h.hexdigest()[:16]
def stamp(check=False):
 text=SW.read_text();new=re.sub(r"^const VERSION='[0-9a-f]{16}';$",f"const VERSION='{version(text)}';",text,count=1,flags=re.M)
 if check:return new==text
 if new!=text:SW.write_text(new)
 return True
if __name__=='__main__':sys.exit(0 if stamp('--check' in sys.argv) else 1)
