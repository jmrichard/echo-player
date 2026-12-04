#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2026 The Echo Player authors
"""Every-route static social, link, theme and WCAG regression checks."""
import hashlib,json,pathlib,re,subprocess,sys
from html.parser import HTMLParser
from urllib.parse import urlsplit
from PIL import Image
from presentation import palettes,ORIGIN
P=pathlib.Path(__file__).resolve().parents[1]
class Page(HTMLParser):
 def __init__(self,text):self.tags=[];super().__init__();self.feed(text)
 def handle_starttag(self,tag,attrs):self.tags.append((tag,dict(attrs)))
def test():
 lib=json.loads((P/'site/library.json').read_text());routes=['/echo/','/echo/docs/','/echo/style/']
 routes += [s['url'] for s in lib.get('stations',[])]
 for a in lib['albums']:routes += [a['url']]+[t['url'] for t in a['tracks']]
 actual=sorted('/echo/'+str(p.parent.relative_to(P/'site')).replace('.','')+'/' for p in (P/'site').rglob('index.html'))
 actual=[x.replace('/echo//','/echo/') for x in actual];assert sorted(routes)==actual
 images=[]
 colors=palettes((P/'site/style.css').read_text())
 for route in routes:
  path=P/'site'/route.removeprefix('/echo/')/'index.html';text=path.read_text();page=Page(text)
  meta={a.get('property',a.get('name')):a.get('content') for t,a in page.tags if t=='meta'}
  canon=[a['href'] for t,a in page.tags if t=='link' and a.get('rel')=='canonical'];assert canon==[ORIGIN+route]
  for key in ['og:title','og:description','og:site_name','og:type','og:url','og:image','og:image:width','og:image:height','og:image:alt','twitter:card','twitter:title','twitter:description','twitter:image','twitter:image:alt','description']:assert meta.get(key),(route,key)
  assert meta['og:url']==canon[0] and meta['twitter:image']==meta['og:image'];assert meta['og:title']==meta['twitter:title']
  for a in lib['albums']:
   if route==a['url']:assert meta['description']==f"{a['title']} by {a['artist']} · {len(a['tracks'])} tracks · private mono listening edition."
   for t in a['tracks']:
    if route==t['url']:
     assert meta['og:title']==t['title']+' | Echo'
     assert meta['description']==f"{t['title']} by {t['artist']} · {a['title']} · song {t['number']} · private mono MP3."
  theme=next(a for t,a in page.tags if t=='meta' and a.get('name')=='theme-color')
  assert theme['data-light']==colors['light']['bg'] and theme['data-dark']==colors['dark']['bg']
  assert meta['og:image:width']=='1200' and meta['og:image:height']=='630'
  image=urlsplit(meta['og:image']);assert image.scheme=='https' and image.netloc==urlsplit(ORIGIN).netloc
  img=P/'site'/image.path.removeprefix('/echo/');assert Image.open(img).size==(1200,630);images.append(img)
  png=Image.open(img).convert('RGB')
  assert png.getpixel((0,0))==tuple(bytes.fromhex(colors['light']['bg'][1:]))
  for y,c in [(30,'#9f361b'),(41,'#d2762c'),(52,'#d4a635'),(63,'#66743d')]:assert png.getpixel((50,y))==tuple(bytes.fromhex(c[1:]))
  assert sum(t=='audio' for t,a in page.tags)==1
  assert 'noindex' in meta['robots'] and '/echo/theme.js' in text
  assert not any(s in text for s in ['/home/','/root/','htpasswd','password='])
  for tag,a in page.tags:
   if tag=='a' and a.get('href','').startswith('/echo/'):
    u=urlsplit(a['href']);target=P/'site'/u.path.removeprefix('/echo/');target=target/'index.html' if u.path.endswith('/') else target
    assert target.exists(),(route,a)
    if u.fragment:assert f'id="{u.fragment}"' in target.read_text()
 assert len(set(images))==len(routes)
 before={str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in images}
 subprocess.run([sys.executable,str(P/'tools/library.py')],check=True)
 assert before=={str(p):hashlib.sha256(p.read_bytes()).hexdigest() for p in images}
 css=(P/'site/style.css').read_text();results={}
 def lum(hex):
  vals=[int(hex[i:i+2],16)/255 for i in (1,3,5)];vals=[x/12.92 if x<=.04045 else ((x+.055)/1.055)**2.4 for x in vals]
  return sum(x*y for x,y in zip(vals,[.2126,.7152,.0722]))
 def ratio(a,b):
  x,y=sorted([lum(a),lum(b)]);return (y+.05)/(x+.05)
 for mode in ['light','dark']:
  block=re.search(r'/\* '+mode+r' tokens \*/\s*[^{}]+\{([^}]+)',css).group(1);tokens=dict(re.findall(r'--([\w-]+):\s*(#[a-fA-F0-9]{6})',block));checks={}
  for fg in ['text','muted','accent','playing']:
   for bg in ['bg','panel','hover','selected']:
    n=ratio(tokens[fg],tokens[bg]);assert n>=4.5,(mode,fg,bg,n);checks[fg+'/'+bg]=round(n,3)
  n=ratio(tokens['on-accent'],tokens['accent']);assert n>=4.5;checks['primary-button']=round(n,3)
  for fg in ['focus','line']:
   for bg in ['bg','panel','hover','selected']:
    n=ratio(tokens[fg],tokens[bg]);assert n>=3,(mode,fg,bg,n);checks[fg+'/'+bg]=round(n,3)
  n=ratio(tokens['brown'],tokens['mustard']);assert n>=4.5;checks['mustard-chip']=round(n,3)
  results[mode]=checks
 result=dict(routes=len(routes),social_pngs=len(images),deterministic=True,all_links_valid=True,contrast=results)
 (P/'evidence/presentation-tests.json').write_text(json.dumps(result,indent=2)+'\n');print(json.dumps(result,indent=2))
if __name__=='__main__':test()
