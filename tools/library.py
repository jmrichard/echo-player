#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2026 The Echo Player authors
"""Static Echo library generator. Public catalog contains URLs, never source paths."""
import html,json,pathlib,re
from presentation import social,USING,DOCS,guide,palettes,ORIGIN,LIVE,PLAYER
import pwa
LIVE_LABEL=LIVE.get('source_label','')
# Roadmap P1.4 flag: the meta is emitted only when on, so pages are byte-identical when off.
PRELOAD_META='<meta name="echo-preload-next" content="on">' if PLAYER.get('preload_next') is True else ''
P=pathlib.Path(__file__).resolve().parents[1]
def slug(s): return re.sub('[^a-z0-9]+','-',s.lower()).strip('-')[:100] or 'track'
def write(p,data):
 p.parent.mkdir(parents=True,exist_ok=True);p.write_text(data)
def dump(p,data): write(p,json.dumps(data,ensure_ascii=False,indent=2)+'\n')
def initial(site):
 m=json.loads((site/'manifest.json').read_text());c=json.loads((site/'cards.json').read_text())
 info=m['album'];a=dict(id=info['id'],title=info['title'],artist=info['artist'],url='/echo/albums/'+info['id']+'/',cover=None,tracks=[])
 for t in m['tracks']:
  title=t['title'].split(' - '+a['title']+' - ',1)[-1];i=f"{t['number']:02d}-"+slug(title)
  a['tracks'].append(dict(id=i,number=t['number'],title=title,originalTitle=t['title'],artist=a['artist'],duration=t['duration'],url=a['url']+'tracks/'+i+'/',audio='/echo/'+t['url'],cards=[dict(v,path='/echo/'+v['path']) for v in c['tracks'][str(t['number'])]]))
 return dict(schemaVersion=1,albums=[a])
def build(site):
 p=site/'library.json';lib=json.loads(p.read_text()) if p.exists() else initial(site);lib['stations']=[dict(id='radio',title='Live Radio',url='/echo/live/radio/',delivery='/echo/audio.php?station=radio&action=issue',live=True,downloadsEnabled=False)];dump(p,lib)
 e=lambda x:html.escape(str(x),quote=True)
 def link(url,label):return f'<a href="{e(url)}">{e(label)}</a>'
 def cover(a):return f'<figure><img class="cover" src="{e(a["cover"]["src"])}" alt="{e(a["cover"].get("alt",a["title"]+" album artwork"))}"><figcaption>{e(a["cover"].get("credit",""))}</figcaption></figure>' if a.get('cover') else '<div class="cover placeholder" role="img" aria-label="Album artwork not supplied">ECHO<span>Artwork not supplied</span></div>'
 def play(a,t,label='Play'):
  aria=f' aria-label="Play {e(t["title"])}"' if label=='Play' else ''
  return f'<button class="{"primary" if label!="Play" else "track-play"}" data-album="{a["id"]}" data-play="{t["id"]}"{aria}>{e(label)}</button>'
 def hero(a,details=True):
  duration=int(sum(t['duration'] for t in a['tracks']))
  art=cover(a).replace('<figure>','<figure class="hero-art">').replace('</figure>',f'<span class="seal"><span><b>{len(a["tracks"])}</b> selections<br>One good place<br>to start.</span></span></figure>')
  return f'<section class="album-hero"><div class="hero-copy"><p class="eyebrow">Filed under: good listening</p><h1>{e(a["title"])}</h1><p class="artist">{e(a["artist"])}</p><p class="album-intro">A little room for a whole lot of sound.</p><div class="album-meta"><span>{len(a["tracks"])} SELECTIONS</span><span>64 kbps · MONO</span><span>{duration//60}:{duration%60:02d} TOTAL</span></div><div class="hero-actions">{play(a,a["tracks"][0],"▶ Listen to the album")}{link(a["url"],"Album & song details →") if details else ""}</div></div>{art}</section>'
 def rows(a):return '<ol class="tracks">'+''.join(f'<li data-track="{t["id"]}" data-album="{a["id"]}"><span class="number">{t["number"]:02d}</span>{link(t["url"],t["title"])}<span>{int(t["duration"])//60}:{int(t["duration"])%60:02d}</span>{play(a,t)}<a href="{e(t["url"])}" aria-label="Details for {e(t["title"])}">Details →</a></li>' for t in a['tracks'])+'</ol>'
 def page(url,title,body,description=None):
  if description is None:
   for a in lib['albums']:
    if url==a['url']:description=f"{a['title']} by {a['artist']} · {len(a['tracks'])} tracks · private mono listening edition."
    for t in a['tracks']:
     if url==t['url']:description=f"{t['title']} by {t['artist']} · {a['title']} · song {t['number']} · private mono MP3."
  description=description or (title+" — private Echo mono music library.")
  colors=palettes((site/'style.css').read_text())
  metadata=social(site,url,title,description)+f'<meta name="theme-color" content="{colors["light"]["bg"]}" data-light="{colors["light"]["bg"]}" data-dark="{colors["dark"]["bg"]}"><link rel="manifest" href="/echo/app.webmanifest" crossorigin="use-credentials"><link rel="apple-touch-icon" href="/echo/icons/apple-touch-icon.png"><meta name="apple-mobile-web-app-title" content="Echo">'
  shell='''<section class="player" aria-label="Persistent music player"><div class="now-playing"><figure class="tv-card"><img id="artwork" width="296" height="128" alt="" hidden><div id="art-fallback">Select a song to begin</div><figcaption>NOW-PLAYING CARD · NOT ALBUM ART</figcaption></figure><div><p class="eyebrow" id="position">READY WHEN YOU ARE</p><h2 id="title">Choose a track</h2><p id="artist"></p><a id="current-details" href="/echo/">Song details</a><p id="playback-state">READY</p></div></div><audio id="audio" controls controlsList="nodownload" preload="none" aria-label="Audio playback, seek and volume"></audio><label id="live-volume" hidden>Live volume <input type="range" min="0" max="1" step="0.05" value="1" aria-label="Live volume"></label><button id="download" hidden>Download 64 kbps mono MP3</button><div class="buttons"><button id="previous">← Previous</button><button id="play">Play</button><button id="next">Next →</button><label><input type="checkbox" id="shuffle"> Shuffle</label><label><input type="checkbox" id="repeat"> Repeat album</label><button id="install" type="button" hidden>Install app</button></div><p id="status" role="status">No autoplay. Select Play to begin. Space: play/pause; Alt + arrows: previous/next.</p></section>'''
  text=f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><meta name="echo-live-source" content="{e(LIVE_LABEL)}">{PRELOAD_META}<title>{e(title)} | Echo</title>{metadata}<script src="/echo/theme.js"></script><link rel="stylesheet" href="/echo/style.css"><script defer src="/echo/vendor/hls-1.6.13.light.min.js"></script><script defer src="/echo/player.js"></script><script defer src="/echo/live.js"></script><script defer src="/echo/life-core.js"></script><script defer src="/echo/life.js"></script><script defer src="/echo/listener.js"></script><script defer src="/echo/pwa.js"></script></head><body><a class="skip" href="#content">Skip to content</a><main><header><a href="/echo/">echo<span>The private listening catalog</span></a><nav aria-label="Primary">{link("/echo/","Library")} {link("/echo/live/radio/","Live Radio")} {link("/echo/docs/","Docs")} {link("/echo/style/","Design")}</nav><label>Room lighting <select id="theme" aria-label="Color theme"><option value="system">System</option><option value="light">Light</option><option value="dark">Night</option></select></label></header><div id="content" tabindex="-1">{body}</div>{shell}<footer>Private mono editions. Original masters unchanged.</footer><noscript>Browsing works without JavaScript. Playback controls require JavaScript.</noscript></main></body></html>'
  write(site/url.removeprefix('/echo/')/'index.html',text)
 cards=''.join(f'<article data-search="{e((a["title"]+" "+a["artist"]+" "+" ".join(t["title"] for t in a["tracks"])).lower())}">{link(a["url"],a["title"])}{cover(a)}<h2>{link(a["url"],a["title"])}</h2><p>{e(a["artist"])}'+(f' · {a["year"]}' if a.get('year') else '')+f' · {len(a["tracks"])} tracks</p>{play(a,a["tracks"][0],"Play album")}</article>' for a in lib['albums'])
 cards+='<article data-search="live radio '+e(LIVE_LABEL)+'"><p class="eyebrow">LIVE · RADIO</p><h2><a href="/echo/live/radio/">Live Radio</a></h2><figure class="life-art" data-life><picture><source media="(prefers-reduced-motion: reduce)" srcset="/echo/life-poster.svg"><source media="(prefers-color-scheme: dark)" srcset="/echo/life-fallback-dark.gif"><img class="life-poster" src="/echo/life-fallback.gif" width="640" height="400" alt="Conway’s Game of Life growing from the words Live Radio"></picture><figcaption>Conway’s Game of Life · 1970</figcaption><noscript>Without JavaScript this is a recorded preview. With JavaScript the board is seeded from the current song.</noscript></figure><p>The existing '+e(LIVE_LABEL)+' program. Not an album or a download.</p><button data-live-play>Play live</button> <a href="/echo/live/radio/">Details →</a></article>'
 page('/echo/live/radio/','Live Radio','<article class="prose"><p class="eyebrow">LIVE · RADIO</p><h1>Live Radio</h1><p>The existing '+e(LIVE_LABEL)+' / program, privately reflected here.</p><button class="primary" data-live-play>Play live</button><figure class="life-art life-hero" data-life><picture><source media="(prefers-reduced-motion: reduce)" srcset="/echo/life-poster.svg"><source media="(prefers-color-scheme: dark)" srcset="/echo/life-fallback-dark.gif"><img class="life-poster" src="/echo/life-fallback.gif" width="640" height="400" alt="Conway’s Game of Life growing from the words Live Radio"></picture><figcaption>Conway’s Game of Life · 1970</figcaption><noscript>Without JavaScript this is a recorded preview. With JavaScript the board is seeded from the current song.</noscript></figure><details class="life-about"><summary>About the pattern</summary><p>Created by mathematician J. H. Conway; introduced to readers by Martin Gardner in <a href="https://www.scientificamerican.com/article/mathematical-games-1970-10/">Scientific American, October 1970</a>.</p><p>Adapted from the BBBUDS implementation. A decorative cellular pattern, not an audio visualizer. Pause animation does not pause the radio.</p></details><h2>Now, not on demand.</h2><p>The player shows the current title and artist after Play. No autoplay, track duration, seeking, downloads, shuffle or repeat. Pause disconnects; Play rejoins the live edge.</p><p>Expect a few seconds of buffering delay. Now-playing metadata may lead what you hear. Off-air and connection failures are reported; Play reconnects after a failed connection.</p><p>Native HLS is preferred on Safari; other supported browsers use the bundled hls.js. Safari reconnects briefly about every two and a half minutes to renew private access.</p><p>The live artwork is Conway’s Game of Life. When a new title and artist arrive, their block-pixel lettering holds for about 11 visible seconds, then those exact cells evolve. There is no card background. Reseed shows the current lettering again; Pause animation is separate from audio, and reduced motion keeps the lettering still until Resume. Long names may be shortened inside the small grid; full metadata remains beside it. Metadata is polled every 10 seconds and may lead buffered audio: this cue follows detection, not an exact song-start timestamp. Joining mid-song shows its current title; identical consecutive title/artist pairs cannot be distinguished. This is the same private program, not a new encoder or phone listener. Private access does not grant rebroadcast rights.</p><p><a href="/echo/">← Library</a></p></article>','The existing private live radio program, with current title and artist. Buffered live listening, not an album.')
 page('/echo/','Library','<section class="intro">'+hero(lib['albums'][0])+'<label class="search">Search albums, artists and songs<input id="search" type="search" placeholder="Find something to listen to…"></label><p id="search-status" role="status"></p><button id="search-clear" type="button" hidden>Clear search</button></section><div class="albums">'+cards+'</div>'+USING,'Browse albums and songs. Private mono listening editions with a player that stays with you.')
 for a in lib['albums']:
  page(a['url'],a['title'],f'<p class="breadcrumb">{link("/echo/","← Library")}</p>'+hero(a,details=False)+''.join(f'<section class="album-notes"><h2>{key.title()}</h2><p>{e(a[key])}</p></section>' for key in ['description','credits'] if a.get(key))+f'<h2>The complete selection. All {len(a["tracks"])}.</h2>'+rows(a))
  for i,t in enumerate(a['tracks']):
   adjacent=' · '.join(link(a['tracks'][j]['url'],label) for j,label in [(i-1,'← Previous song'),(i+1,'Next song →')] if 0<=j<len(a['tracks']))
   body=f'<p class="breadcrumb">{link("/echo/","Library")} / {link(a["url"],a["title"])}</p><section class="song"><p class="eyebrow">SONG / {t["number"]:02d}</p><h1>{e(t["title"])}</h1><p>{e(t["artist"])} · {link(a["url"],a["title"])}</p><p>{int(t["duration"])//60}:{int(t["duration"])%60:02d} · Mono MP3</p>{play(a,t,"Play song")}</section>'
   for key in ['credits','notes','lyrics']:
    if t.get(key):body+=f'<h2>{key.title()}</h2><p>{e(t[key])}</p>'
   if t.get('originalTitle'):body+=f'<details><summary>Original source title</summary><p>{e(t["originalTitle"])}</p></details>'
   page(t['url'],t['title'],body+f'<nav class="song-nav" aria-label="Songs">{adjacent}</nav><p>{link(a["url"],"← Back to album")}</p>')
 # Listener pages are empty shells. site/listener.js fills them from listener.php for the signed-in listener.
 def shell_page(url,title,name,eyebrow,description):page(url,title,f'<section class="song listener-head"><p class="eyebrow">{eyebrow}</p><h1 id="listener-title">{title}</h1></section><div class="listener" data-listener="{name}"><p>Loading…</p><noscript>This page needs JavaScript.</noscript></div>',description)
 shell_page('/echo/me/','My Echo','me','YOUR PAGE','Favorites, playlists and your own songs. Private unless you choose to share.')
 shell_page('/echo/listeners/','Listeners','listeners','WHO ELSE IS LISTENING','Listeners who chose to be listed, and what they share.')
 page("/echo/docs/","Using Echo",DOCS,"Listening controls, private links, verified cover imports and read-only local MCP boundaries.")
 page("/echo/style/","Design guide",guide((site/"style.css").read_text()),"Echo design tokens, light and dark palettes, accessible components and artwork rules.")
 import hashlib
 records=[]
 for f in sorted(site.rglob('index.html')):
  if f==site/'login/index.html':continue # static sign-in page (P0.3): not generated, no social card
  text=f.read_text();image=re.search(r'property="og:image" content="'+re.escape(ORIGIN)+r'/echo/([^"]+)"',text).group(1)
  records.append(dict(url='/echo/'+str(f.parent.relative_to(site)).replace('.','').strip('/')+'/',html=str(f.relative_to(site)),htmlSha256=hashlib.sha256(f.read_bytes()).hexdigest(),image='/echo/'+image,imageSha256=hashlib.sha256((site/image).read_bytes()).hexdigest(),width=1200,height=630))
 for r in records:r['url']=r['url'].replace('/echo//','/echo/')
 dump(site/'pages.json',dict(schemaVersion=1,pages=records))
 pwa.stamp()
 return lib
if __name__=='__main__':build(P/'site')
