#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2026 The Echo Player authors
"""Build separate web derivatives. Never modifies originals."""
import argparse, hashlib, json, pathlib, re, subprocess
from echo_config import load
P=pathlib.Path(__file__).resolve().parents[1]
def sha(p):
    h=hashlib.sha256()
    with p.open('rb') as f:
        for b in iter(lambda:f.read(1048576),b''): h.update(b)
    return h.hexdigest()
def probe(p):
    return json.loads(subprocess.check_output(['ffprobe','-v','error','-show_format','-show_streams','-of','json',str(p)]))
def main():
    a=argparse.ArgumentParser(); a.add_argument('--source',default=load().get('build',{}).get('source_dir')); args=a.parse_args()
    files=sorted(p for p in pathlib.Path(args.source).iterdir() if re.match(r'^\d{2}-',p.name) and p.suffix.lower()=='.flac')
    assert len(files)==22 and [int(p.name[:2]) for p in files]==list(range(1,23))
    out=P/'site'/'media'; out.mkdir(parents=True,exist_ok=True); tracks=[]
    for f in files:
        src=probe(f); st=src['streams'][0]; assert st['sample_rate']=='44100' and st['channels']==2
        before=sha(f); dest=out/(f.name[:2]+'.mp3')
        subprocess.run(['ffmpeg','-nostdin','-v','error','-y','-i',str(f),'-map','0:a:0','-vn','-map_metadata','0','-af','pan=mono|c0=0.5*c0+0.5*c1','-c:a','libmp3lame','-b:a','128k','-ar','44100','-ac','1',str(dest)],check=True)
        result=probe(dest); s=result['streams'][0]; duration=float(result['format']['duration']); original=float(src['format']['duration'])
        assert (s['codec_name'],s['channels'],s['sample_rate'],s['bit_rate'])==('mp3',1,'44100','128000')
        assert abs(duration-original)<0.1
        subprocess.run(['ffmpeg','-nostdin','-v','error','-xerror','-i',str(dest),'-f','null','-'],check=True)
        assert sha(f)==before
        tags={k.lower():v for k,v in src['format'].get('tags',{}).items()}
        title=tags.get('title',f.stem)
        tracks.append(dict(number=int(f.name[:2]),title=title,artist=tags.get('artist',''),album=tags.get('album',''),url='media/'+dest.name,duration=duration,bytes=dest.stat().st_size,sha256=sha(dest),source=dict(filename=f.name,sha256=before,bytes=f.stat().st_size,duration=original,tags=src['format'].get('tags',{})),audio=dict(codec='mp3',channels=1,sample_rate=44100,bitrate=128000)))
        print('verified',f.name[:2],flush=True)
    data=dict(schema=1,count=len(tracks),conversion='pan=mono|c0=0.5*c0+0.5*c1; MP3 128kbps 44100Hz; no loudness processing',tracks=tracks)
    (P/'site'/'manifest.json').write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n')
    print(json.dumps(dict(count=len(tracks),bytes=sum(t['bytes'] for t in tracks),duration=sum(t['duration'] for t in tracks))))
if __name__=='__main__': main()
