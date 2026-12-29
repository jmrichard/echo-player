#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2026 The Echo Player authors
"""Append a validated album. All conversion completes privately before publication."""
import argparse,fcntl,json,math,pathlib,re,shutil,subprocess,tempfile
from library import P,build,dump,slug
from build import sha,probe
SAFE=re.compile(r'[a-z0-9]+(?:-[a-z0-9]+)*\Z')
def text(v):
 if not isinstance(v,str) or not v.strip() or len(v)>1000 or any(ord(c)<32 for c in v):raise ValueError('Invalid metadata text')
 return v
def inside(root,name):
 if not isinstance(name,str) or pathlib.PurePosixPath(name).is_absolute() or '..' in pathlib.PurePosixPath(name).parts:raise ValueError('Unsafe source path')
 p=root/name
 if p.is_symlink() or not p.resolve().is_relative_to(root.resolve()) or not p.is_file():raise ValueError('Source must be a regular file within source directory')
 return p
 def_unused=None
def import_album(source,metadata,cover=None,site=None):
 site=site or P/'site';source=pathlib.Path(source).resolve();m=json.loads(pathlib.Path(metadata).read_text())
 if not SAFE.fullmatch(m.get('id','')) or m['id']=='uploads':raise ValueError('Invalid album ID')
 ident=m['id'];text(m.get('title'));text(m.get('artist'))
 if 'year'in m and (type(m['year']) is not int or not 1000<=m['year']<=9999):raise ValueError('Invalid year')
 if not isinstance(m.get('tracks'),list) or not m['tracks']:raise ValueError('Tracks required')
 lib=json.loads((site/'library.json').read_text());ids=set();numbers=set();files=set();sources=[]
 for level in [m,*m['tracks']]:
  if 'downloadsEnabled' in level and type(level['downloadsEnabled']) is not bool:raise ValueError('downloadsEnabled must be boolean')
 if any(a['id']==ident for a in lib['albums']) or any((site/x/ident).exists() for x in ['media','covers','albums']):raise ValueError('Album collision; append only')
 for t in m['tracks']:
  n=t.get('number');title=text(t.get('title'));tid=t.get('id',f'{n:02d}-'+slug(title) if type(n)is int else '')
  if type(n)is not int or n<1 or n in numbers or not SAFE.fullmatch(tid) or tid in ids:raise ValueError('Invalid/duplicate track number or ID')
  f=inside(source,t.get('file'))
  if f in files:raise ValueError('Duplicate source file')
  for key in ['artist','credits','notes']:
   if key in t:text(t[key])
  numbers.add(n);ids.add(tid);files.add(f);sources.append((t,tid,f,sha(f)))
 private=P/'imports';private.mkdir(mode=0o700,exist_ok=True);private.chmod(0o700)
 if (private/(ident+'.json')).exists():raise ValueError('Provenance collision')
 with tempfile.TemporaryDirectory(prefix='echo-import-') as tmp:
  stage=pathlib.Path(tmp);(stage/'media').mkdir();a={k:m[k] for k in ['id','title','artist','year'] if k in m};a.update(url=f'/echo/albums/{ident}/',cover=None,tracks=[]);provenance=[]
  for t,tid,f,before in sources:
   dest=stage/'media'/(tid+'.mp3');info=probe(f);channels=next(s['channels'] for s in info['streams'] if s['codec_type']=='audio')
   if channels not in (1,2):raise ValueError('Only mono/stereo sources supported')
   cmd=['ffmpeg','-nostdin','-v','error','-n','-i',str(f),'-map','0:a:0','-vn','-map_metadata','-1']
   if channels==2:cmd+=['-af','pan=mono|c0=0.5*c0+0.5*c1']
   subprocess.run(cmd+['-c:a','libmp3lame','-b:a','64k','-ar','44100','-ac','1',str(dest)],check=True)
   subprocess.run(['ffmpeg','-nostdin','-v','error','-xerror','-i',str(dest),'-f','null','-'],check=True)
   output=probe(dest);s=output['streams'][0];duration=float(output['format']['duration'])
   if (s['codec_name'],s['channels'],s['sample_rate'],s['bit_rate'])!=('mp3',1,'44100','64000') or not math.isfinite(duration) or duration<=0 or abs(duration-float(info['format']['duration']))>=0.1 or sha(f)!=before:raise ValueError('Conversion/source verification failed')
   track=dict(id=tid,number=t['number'],title=t['title'],artist=t.get('artist',a['artist']),duration=duration,url=a['url']+'tracks/'+tid+'/',cards=[],encoding=dict(codec='mp3',bitrate=64000,channels=1,sampleRate=44100,mix='0.5L + 0.5R',gain='unchanged'),downloadsEnabled=t.get('downloadsEnabled',m.get('downloadsEnabled',False)))
   for key in ['credits','notes']:
    if key in t:track[key]=t[key]
   a['tracks'].append(track);provenance.append(dict(id=tid,sourcePath=str(f),sourceSha256=before,audioSha256=sha(dest)))
  cover_record=None
  if cover:
   from PIL import Image,ImageOps
   f=pathlib.Path(cover).resolve();before=sha(f);(stage/'covers').mkdir();sizes=[]
   with Image.open(f) as im:
    if im.width*im.height>40000000:raise ValueError('Cover too large')
    im=ImageOps.exif_transpose(im).convert('RGB')
    for size in [320,640]:
     dest=stage/'covers'/f'{size}.jpg';ImageOps.fit(im,(size,size)).save(dest,'JPEG',quality=88);sizes.append(dict(src=f'/echo/covers/{ident}/{size}.jpg',sizes=f'{size}x{size}',type='image/jpeg'))
   if sha(f)!=before:raise ValueError('Cover source changed')
   a['cover']=dict(src=sizes[-1]['src'],sizes=sizes);cover_record=dict(sourcePath=str(f),sha256=before,processing='EXIF transpose, centered square fit, RGB JPEG 320/640; metadata stripped')
  a['tracks'].sort(key=lambda t:t['number'])
  # Serialize concurrent CLI imports, then recheck catalog/collisions before rename.
  with (private/'.lock').open('a') as lock:
   fcntl.flock(lock,fcntl.LOCK_EX);now=json.loads((site/'library.json').read_text())
   if now!=lib or any((site/x/ident).exists() for x in ['media','covers','albums']):raise ValueError('Concurrent change/collision')
   for name in ['covers']:
    if (stage/name).exists():(site/name).mkdir(exist_ok=True);shutil.move(str(stage/name),str(site/name/ident))
   delivery=private/'delivery64';(delivery/'audio').mkdir(parents=True,exist_ok=True)
   if (delivery/'audio'/ident).exists():raise ValueError('Private audio collision')
   shutil.move(str(stage/'media'),str(delivery/'audio'/ident))
   dp=delivery/'manifest.json';dm=json.loads(dp.read_text()) if dp.exists() else dict(schemaVersion=1,downloadsEnabled=False,albums={})
   if ident in dm['albums']:raise ValueError('Private manifest collision')
   a['downloadsEnabled']=m.get('downloadsEnabled',False)
   dm['albums'][ident]=dict(downloadsEnabled=a['downloadsEnabled'],tracks={t['id']:dict(file=f"{ident}/{t['id']}.mp3",version='mono64-v1',downloadsEnabled=t['downloadsEnabled'],sha256=next(p['audioSha256'] for p in provenance if p['id']==t['id'])) for t in a['tracks']})
   dump(dp,dm);dp.chmod(0o600)
   lib.setdefault('downloadsEnabled',False);lib['delivery']=dict(endpoint='/echo/audio.php',ttlSeconds=600,schemaVersion=1)
   dump(private/(ident+'.json'),dict(album=ident,tracks=provenance,cover=cover_record))
   lib['albums'].append(a);dump(site/'library.json',lib);build(site)
 return a
if __name__=='__main__':
 p=argparse.ArgumentParser();p.add_argument('source');p.add_argument('metadata');p.add_argument('--cover');args=p.parse_args();print(json.dumps(import_album(args.source,args.metadata,args.cover),indent=2))
