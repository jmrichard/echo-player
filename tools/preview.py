#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2026 The Echo Player authors
"""Loopback-only preview. --delivery-mock tests fetch/player, NOT production auth."""
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from pathlib import Path
from urllib.parse import urlsplit,unquote,parse_qs,urlencode
import argparse,json,time,secrets,hmac,hashlib
P=Path(__file__).resolve().parents[1];key=secrets.token_bytes(32)
from echo_config import load
def live_segment():return load().get('preview',{}).get('live_segment')
args=argparse.ArgumentParser();args.add_argument('--delivery-mock',action='store_true');args=args.parse_args()
class Handler(SimpleHTTPRequestHandler):
 def log_message(self,*args):pass
 def do_GET(self):
  if urlsplit(self.path).path=='/echo/audio.php':
   if not args.delivery_mock:self.send_error(404);return
   q={k:v[0] for k,v in parse_qs(urlsplit(self.path).query).items()}
   if q.get('station')=='radio':
    base='/echo/audio.php?station=radio&version=fixture&expires='+str(int(time.time())+180)+'&sig=fixture&kind='
    kind=q.get('kind');mime='application/json'
    if q.get('action')=='issue':body=json.dumps(dict(expires=int(time.time())+180,downloadsEnabled=False,playlist=base+'playlist',metadata=base+'metadata',art=base+'art')).encode()
    elif kind=='playlist':body=('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXTINF:1.002667,\n'+base+'segment\n#EXT-X-ENDLIST\n').encode();mime='application/vnd.apple.mpegurl'
    elif kind=='segment' and not live_segment():self.send_error(404);return
    elif kind=='segment':body=Path(live_segment()).read_bytes();mime='video/mp2t'
    elif kind=='metadata':body=json.dumps(dict(title='Fixture live title',artist='Fixture artist',source='fixture',playing=True)).encode()
    elif kind=='art':body=(P/'site/artwork/01.png').read_bytes();mime='image/png'
    else:self.send_error(404);return
    self.send_response(200);self.send_header('Content-Type',mime);self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body);return
   a=q.get('album');t=q.get('track');m=json.loads((P/'imports/delivery64/manifest.json').read_text());track=m.get('albums',{}).get(a,{}).get('tracks',{}).get(t)
   catalog=json.loads((P/'site/library.json').read_text());active=any(album['id']==a and any(song['id']==t for song in album['tracks']) for album in catalog['albums'])
   if not track or not active:self.send_error(404);return
   if q.get('purpose','stream')!='stream':self.send_error(403);return
   if q.get('action')=='issue':
    q=dict(album=a,track=t,purpose='stream',version='mono64-v1',expires=str(int(time.time())+600));q['sig']=hmac.new(key,urlencode(q).encode(),hashlib.sha256).hexdigest();body=json.dumps(dict(url='/echo/audio.php?'+urlencode(q),expires=int(q['expires']),downloadsEnabled=False)).encode();self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body);return
   sig=q.pop('sig','')
   if int(q.get('expires','0'))<time.time() or not hmac.compare_digest(sig,hmac.new(key,urlencode(q).encode(),hashlib.sha256).hexdigest()):self.send_error(403);return
   data=(P/'imports/delivery64/audio'/track['file']).read_bytes();n=len(data);start=0;end=n-1;rg=self.headers.get('Range')
   if rg:
    import re
    match=re.fullmatch(r'bytes=(\d+)-(\d*)',rg)
    if not match:self.send_error(416);return
    start=int(match[1]);end=min(int(match[2]) if match[2] else n-1,n-1)
    if start>end:self.send_error(416);return
   self.send_response(206 if rg else 200);self.send_header('Content-Type','audio/mpeg');self.send_header('Accept-Ranges','bytes');self.send_header('Content-Length',str(end-start+1));self.send_header('Cache-Control','no-store')
   if rg:self.send_header('Content-Range',f'bytes {start}-{end}/{n}')
   self.end_headers();self.wfile.write(data[start:end+1]);return
  super().do_GET()
 def translate_path(self,path):
  p=unquote(urlsplit(path).path);root=P/'site'
  if not p.startswith('/echo/') or p.startswith('/echo/media/') or p=='/echo/manifest.json':return str(root/'not-found')
  dest=(root/p.removeprefix('/echo/')).resolve();return str(dest if dest.is_relative_to(root) else root/'not-found')
ThreadingHTTPServer(('127.0.0.1',8769),Handler).serve_forever()
