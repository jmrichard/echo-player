#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2026 The Echo Player authors
"""Private metadata engine. Fixed stdin JSON RPC; no network, shell or audio writes.

One durable current symlink commits a release's public metadata and private policy.
Production routing MUST select that release for both readers before enabling writes.
"""
import copy, fcntl, hashlib, html, io, json, os, pathlib, re, shutil, sys, time, uuid, warnings
from PIL import Image, ImageOps
Image.MAX_IMAGE_PIXELS = 16_000_000
warnings.simplefilter('error', Image.DecompressionBombWarning)
ID = re.compile(r'^[a-z0-9]+(?:-[a-z0-9]+)*$')
class Rejected(Exception):
    def __init__(self, message, status=422): self.status=status; super().__init__(message)
def sha(b): return hashlib.sha256(b).hexdigest()
def read(p): return json.loads(p.read_text())
def atomic(p, value):
    tmp=p.with_name('.'+p.name+'.'+uuid.uuid4().hex)
    with open(tmp,'x') as f:
        os.chmod(tmp,0o600); json.dump(value,f,ensure_ascii=False); f.write('\n'); f.flush(); os.fsync(f.fileno())
    os.replace(tmp,p); sync(p.parent)
def sync(p):
    fd=os.open(p,os.O_DIRECTORY); os.fsync(fd); os.close(fd)
def text(v, n=4000, required=False):
    if not isinstance(v,str) or len(v)>n or any(ord(c)<32 and c not in '\n\t' for c in v) or (required and not v.strip()): raise Rejected('Invalid text')
    return v
class Engine:
    def __init__(self, config):
        self.cfg=read(pathlib.Path(config)); self.root=pathlib.Path(self.cfg['state']); self.root.mkdir(mode=0o700,parents=True,exist_ok=True)
        self.base=read(pathlib.Path(self.cfg['site'])/'library.json'); self.manifest=read(pathlib.Path(self.cfg['manifest']))
        # Root-controlled operator retirement, never accepted from browser metadata.
        # Keep original baseline/audio/history intact; project the active inventory only.
        self.retired_urls=[]
        retirements=self.cfg.get('retiredTracks',[])
        if not isinstance(retirements,list):raise Rejected('Invalid retirement configuration')
        seen=set()
        for item in retirements:
            if not isinstance(item,dict) or set(item)!={'album','track'}:raise Rejected('Invalid retirement configuration')
            aid,tid=item['album'],item['track']
            if not isinstance(aid,str) or not isinstance(tid,str) or not ID.fullmatch(aid) or not ID.fullmatch(tid) or (aid,tid) in seen:raise Rejected('Invalid retirement identity')
            seen.add((aid,tid))
            albums=[a for a in self.base['albums'] if a['id']==aid]
            if len(albums)!=1:raise Rejected('Unknown retirement album')
            a=albums[0];tracks=[t for t in a['tracks'] if t['id']==tid]
            if len(tracks)!=1 or len(a['tracks'])<=1:raise Rejected('Unknown/final retirement track')
            url=tracks[0]['url']
            if url!=f'/echo/albums/{aid}/tracks/{tid}/':raise Rejected('Noncanonical retirement URL')
            self.retired_urls.append(url)
            a['tracks']=[t for t in a['tracks'] if t['id']!=tid]
            for number,t in enumerate(a['tracks'],1):t['number']=number
            if tid not in self.manifest['albums'][aid]['tracks']:raise Rejected('Retirement policy mismatch')
            del self.manifest['albums'][aid]['tracks'][tid]
        for n in ['revisions','assets','releases']: (self.root/n).mkdir(mode=0o700,exist_ok=True)
    def journal(self, action, actor, **kw):
        with open(self.root/'audit.jsonl','a') as f:
            os.chmod(f.name,0o600); f.write(json.dumps(dict(at=time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),action=action,actor=actor,**kw))+'\n'); f.flush(); os.fsync(f.fileno())
    def revision(self, lib, actor, parent, action):
        rid=uuid.uuid4().hex
        r=dict(id=rid,parent=parent,actor=actor,at=time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),action=action,library=lib)
        atomic(self.root/'revisions'/f'{rid}.json',r); atomic(self.root/'draft.json',r)
        self.journal(action,actor,before=parent,after=rid); return r
    def draft(self):
        p=self.root/'draft.json'
        return read(p) if p.exists() else self.revision(self.base,'system:baseline',None,'initialize')
    @staticmethod
    def original_png(data):
        """Validate, but never re-encode, a bounded single-frame square PNG."""
        try:
            if not 0 < len(data) <= 8_000_000 or not data.startswith(b'\x89PNG\r\n\x1a\n'):raise ValueError()
            im=Image.open(io.BytesIO(data))
            if im.format!='PNG' or im.width!=im.height or not 1<=im.width<=4000 or getattr(im,'n_frames',1)!=1:raise ValueError()
            size=im.width;im.verify();im=Image.open(io.BytesIO(data));im.load()
            return size
        except (ValueError,OSError,Image.DecompressionBombWarning,Image.DecompressionBombError):raise Rejected('Original PNG rejected')
    def cover_files(self, c):
        if not isinstance(c,dict) or not isinstance(c.get('asset'),str) or not re.fullmatch('[a-f0-9]{64}',c['asset']):raise Rejected('Invalid cover')
        asset=c['asset']
        if c.get('format')=='original-png':
            if set(c)!={'asset','src','src640','alt','credit','format','sizes'}:raise Rejected('Invalid PNG cover')
            name=asset+'.png';url='/echo/covers/'+name;p=self.root/'assets'/name
            if p.is_symlink() or not p.is_file() or p.stat().st_uid!=self.root.stat().st_uid or p.stat().st_mode&0o022 or p.stat().st_size>8_000_000:raise Rejected('Unknown private PNG')
            data=p.read_bytes();size=self.original_png(data)
            if sha(data)!=asset or c['src']!=url or c['src640']!=url or c['sizes']!=[dict(src=url,sizes=f'{size}x{size}',type='image/png')]:raise Rejected('PNG binding mismatch')
            names=[name]
        else:
            if set(c)!={'asset','src','src640','alt','credit'}:raise Rejected('Invalid cover')
            names=[]
            for size,key in [(320,'src'),(640,'src640')]:
                name=f'{asset}-{size}.jpg';p=self.root/'assets'/name
                if c[key]!='/echo/covers/'+name or p.is_symlink() or not p.is_file():raise Rejected('Unknown private cover')
                names.append(name)
        text(c['alt'],500,True);text(c['credit'],1000)
        return names
    def validate(self, lib):
        # Complete metadata round trips retain every immutable source field verbatim.
        if not isinstance(lib,dict) or set(lib)!=set(self.base): raise Rejected('Catalog structure changed')
        immutable=copy.deepcopy(lib); expected=copy.deepcopy(self.base)
        if len(lib['albums'])!=len(self.base['albums']): raise Rejected('Album addition/removal not supported')
        for a, b in zip(immutable['albums'],expected['albums']):
            if a['id']!=b['id']: raise Rejected('Album identity changed')
            allowed={'title','artist','year','description','credits','cover','downloadsEnabled','tracks'}
            if set(a)-set(b)-allowed: raise Rejected('Unknown album field')
            for k in ['title','artist']: text(a.get(k),250,True)
            if a.get('year') is not None and (type(a['year']) is not int or not 1000<=a['year']<=9999): raise Rejected('Year must be four digits or null')
            for k in ['description','credits']: text(a.get(k,''))
            if type(a.get('downloadsEnabled',False)) is not bool: raise Rejected('Album policy must be boolean')
            c=a.get('cover')
            if c and (c!=b.get('cover') or c.get('format')=='original-png'):
                self.cover_files(c)
            bt={t['id']:t for t in b['tracks']}
            if len(a['tracks'])!=len(bt) or {t['id'] for t in a['tracks']}!=set(bt): raise Rejected('Track addition/removal/identity change')
            a['tracks'].sort(key=lambda t: list(bt).index(t['id']))
            for t in a['tracks']:
                old=bt[t['id']]; allowedt={'title','artist','notes','credits','lyrics','downloadsEnabled','number','cardVariant'}
                if set(t)-set(old)-allowedt: raise Rejected('Unknown track field')
                text(t.get('title'),250,True);text(t.get('artist',''),250)
                for k in ['notes','credits','lyrics']:text(t.get(k,''),20000 if k=='lyrics' else 4000)
                if t.get('downloadsEnabled') is not None and type(t['downloadsEnabled']) is not bool:raise Rejected('Track policy must be inherit/null or boolean')
                if type(t.get('number')) is not int: raise Rejected('Invalid track number')
                if t.get('cardVariant') not in [None]+[x['backgroundId'] for x in old['cards']]:raise Rejected('Unknown card variant')
                for k in allowedt:t.pop(k,None);old.pop(k,None)
            for k in allowed-{'tracks'}: a.pop(k,None);b.pop(k,None)
        if immutable!=expected:raise Rejected('Immutable catalog/source field changed')
        for a in lib['albums']:
            for i,t in enumerate(a['tracks'],1):t['number']=i
        return lib
    def upload(self, q):
        import base64
        try:
            b=base64.b64decode(q['data'],validate=True)
            if not 0<len(b)<=8_000_000:raise ValueError()
            mode=q.get('mode','jpeg-crop')
            if mode not in ['jpeg-crop','original-png']:raise ValueError()
            if mode=='original-png':
                size=self.original_png(b);asset=sha(b);url=f'/echo/covers/{asset}.png'
                # No user-controlled path and no transformed intermediate payload.
                path=self.root/'assets'/(asset+'.png')
                if path.exists():
                    if path.is_symlink() or path.read_bytes()!=b:raise Rejected('Private asset collision')
                else:
                    with open(path,'xb') as f:os.chmod(path,0o600);f.write(b);f.flush();os.fsync(f.fileno())
                    sync(path.parent)
                c=dict(asset=asset,src=url,src640=url,alt=text(q['alt'],500,True),credit=text(q.get('credit',''),1000),format='original-png',sizes=[dict(src=url,sizes=f'{size}x{size}',type='image/png')])
                self.cover_files(c);return c
            im=Image.open(io.BytesIO(b))
            if im.format not in ['JPEG','PNG','WEBP'] or im.width*im.height>16_000_000:raise ValueError()
            im.verify();im=ImageOps.exif_transpose(Image.open(io.BytesIO(b)));im.load()
            box=q['crop']
            if not isinstance(box,list) or len(box)!=4 or any(type(x) is not int for x in box):raise ValueError()
            x,y,w,h=box
            if min(x,y)<0 or min(w,h)<1 or w!=h or x+w>im.width or y+h>im.height:raise ValueError()
            im=im.crop((x,y,x+w,y+h)).convert('RGB')
            outputs={}
            for size in [320,640]:
                out=io.BytesIO();im.resize((size,size),Image.Resampling.LANCZOS).save(out,'JPEG',quality=88);outputs[size]=out.getvalue()
            asset=sha(outputs[640]);
            for size,data in outputs.items():
                path=self.root/'assets'/f'{asset}-{size}.jpg'
                if not path.exists():
                    with open(path,'xb') as f:os.chmod(path,0o600);f.write(data);f.flush();os.fsync(f.fileno())
            return dict(asset=asset,src=f'/echo/covers/{asset}-320.jpg',src640=f'/echo/covers/{asset}-640.jpg',alt=text(q['alt'],500,True),credit=text(q.get('credit',''),1000))
        except (ValueError,KeyError,OSError,Image.DecompressionBombWarning,Image.DecompressionBombError):raise Rejected('Cover decode/crop rejected')
    def release_id(self,r):
        version=self.cfg.get('applicationRelease')
        if version is None:return r['id']
        if not isinstance(version,str) or not re.fullmatch('[a-f0-9]{32,64}',version):raise Rejected('Invalid application release')
        return sha((r['id']+':'+version).encode())[:32]
    def candidate(self,r):
        release=self.root/'releases'/self.release_id(r)
        if release.exists():
            for name,h in read(release/'release.json')['files'].items():
                if sha((release/name).read_bytes())!=h:raise Rejected('Candidate bytes modified; operator review',409)
            return release
        candidate=self.root/'releases'/('.build-'+self.release_id(r)); candidate.mkdir(mode=0o700)
        try:
            site=candidate/'site';site.mkdir()
            baseline=pathlib.Path(self.cfg['site'])
            # Static-only snapshot. No PHP, credentials, retired media or private provenance.
            for p in baseline.rglob('*'):
                rel=p.relative_to(baseline)
                if any(str(rel).startswith(url.removeprefix('/echo/')) for url in self.retired_urls):continue
                if p.is_symlink():raise Rejected('Symlink in baseline')
                if p.is_file() and p.suffix.lower() in ['.html','.css','.js','.json','.png','.jpg','.jpeg','.svg','.woff2','.txt'] and rel.parts[0] not in ['admin','media'] and p.name!='manifest.json':
                    dest=site/rel;dest.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(p,dest)
            public=copy.deepcopy(r['library'])
            for album in public['albums']:
                for track in album['tracks']:
                    track['artist']=track.get('artist') or album['artist']
                    if track.get('cardVariant'):track['cards']=[v for v in track['cards'] if v['backgroundId']==track['cardVariant']]
            atomic(site/'library.json',public)
            (site/'covers').mkdir(exist_ok=True)
            for a in r['library']['albums']:
                if a.get('cover',{} ) and a['cover'].get('asset'):
                    for name in self.cover_files(a['cover']):shutil.copyfile(self.root/'assets'/name,site/'covers'/name)
            sys.path.insert(0,str(pathlib.Path(self.cfg['generator'])))
            import library
            library.build(site)
            m=copy.deepcopy(self.manifest)
            for a in r['library']['albums']:
                ma=m['albums'][a['id']];ma['downloadsEnabled']=a.get('downloadsEnabled',False)
                for t in a['tracks']:
                    mt=ma['tracks'][t['id']];mt.pop('downloadsEnabled',None)
                    if t.get('downloadsEnabled') is not None:mt['downloadsEnabled']=t['downloadsEnabled']
            atomic(candidate/'manifest.json',m)
            for page in read(site/'pages.json')['pages']:
                if sha((site/page['html']).read_bytes())!=page['htmlSha256']:raise Rejected('Candidate page hash failed')
                if sha((site/page['image'].removeprefix('/echo/')).read_bytes())!=page['imageSha256']:raise Rejected('Candidate image hash failed')
            atomic(candidate/'release.json',dict(revision=r['id'],files={str(p.relative_to(candidate)):sha(p.read_bytes()) for p in candidate.rglob('*') if p.is_file()}))
            for p in candidate.rglob('*'):
                if p.is_file():
                    with open(p,'rb') as f:os.fsync(f.fileno())
            for directory in sorted([p for p in candidate.rglob('*') if p.is_dir()],key=lambda p:len(p.parts),reverse=True):sync(directory)
            sync(candidate);os.rename(candidate,release);sync(release.parent);return release
        except BaseException:
            # Retain failed candidate for operator inspection; never alter current pointer.
            raise
    def publish(self,r,actor):
        # Historical revisions cannot bypass a root-controlled retirement policy.
        self.validate(copy.deepcopy(r['library']))
        self.recover(actor)
        if self.cfg.get('publicationMode')!='release-pointer': raise Rejected('Publication readers not configured; fail closed',503)
        release=self.candidate(r);link=self.root/'current';before=os.readlink(link) if link.is_symlink() else None
        intent=dict(before=before,after='releases/'+release.name,revision=r['id'])
        atomic(self.root/'publish-intent.json',intent);self.journal('publish-intent',actor,**intent)
        if self.cfg.get('testFailure')=='before-switch':raise Rejected('Injected interruption',503)
        tmp=self.root/('.current-'+uuid.uuid4().hex);tmp.symlink_to(intent['after']);os.replace(tmp,link);sync(self.root)
        if self.cfg.get('testFailure')=='after-switch':raise Rejected('Injected interruption',503)
        self.journal('publish-commit',actor,**intent);atomic(self.root/'publish-receipt.json',intent);return dict(revision=r['id'],published=True)
    def recover(self,actor):
        p=self.root/'publish-intent.json'
        if not p.exists():return {'recovered':False}
        intent=read(p);receipt=read(self.root/'publish-receipt.json') if (self.root/'publish-receipt.json').exists() else None
        if receipt==intent:return {'recovered':False}
        current=os.readlink(self.root/'current') if (self.root/'current').is_symlink() else None
        if current not in [intent['before'],intent['after']]:raise Rejected('Unknown publication preimage; operator review',409)
        # Commit is one atomic pointer; interrupted post-switch is finalized only after revalidating every byte.
        if current==intent['after']:
            release=self.root/current
            for name,h in read(release/'release.json')['files'].items():
                if sha((release/name).read_bytes())!=h:raise Rejected('Recovery bytes differ; operator review',409)
            atomic(self.root/'publish-receipt.json',intent)
        self.journal('publish-recover',actor,**intent);return {'recovered':True,'current':current}
    def run(self,q,actor):
        with open(self.root/'lock','a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            r=self.draft();op=q['op']
            if op=='get':return r
            if op=='history':return sorted([dict((k,v) for k,v in read(p).items() if k!='library') for p in (self.root/'revisions').glob('*.json')],key=lambda x:x['at'],reverse=True)
            if op=='recover':return self.recover(actor)
            if q.get('revision')!=r['id']:raise Rejected('Stale revision; reload before writing',409)
            if op=='rollback':
                current=os.readlink(self.root/'current') if (self.root/'current').is_symlink() else None
                if current!='releases/'+q.get('published',''):raise Rejected('Published preimage changed',409)
                receipt=read(self.root/'publish-receipt.json');before=receipt.get('before')
                if not before or not re.fullmatch('releases/[a-f0-9]{32}',before):raise Rejected('No reviewed prior publication',409)
                previous=self.root/before
                for name,h in read(previous/'release.json')['files'].items():
                    if sha((previous/name).read_bytes())!=h:raise Rejected('Rollback preimage modified',409)
                prior=read(self.root/'revisions'/(read(previous/'release.json')['revision']+'.json'))
                restored=self.revision(self.validate(prior['library']),actor,r['id'],'rollback-restore')
                return self.publish(restored,actor)
            if op=='upload':return self.upload(q)
            if op in ['save','import']:return self.revision(self.validate(q['library']),actor,r['id'],'save')
            if op=='restore':
                if not re.fullmatch('[a-f0-9]{32}',q.get('target','')):raise Rejected('Invalid revision')
                p=self.root/'revisions'/(q['target']+'.json')
                if not p.exists():raise Rejected('Revision not found',404)
                return self.revision(self.validate(read(p)['library']),actor,r['id'],'restore')
            if op=='preview':return {'revision':r['id'],'url':'?action=preview&revision='+self.candidate(r).name+'&file=index.html'}
            if op=='publish':return self.publish(r,actor)
            raise Rejected('Unknown operation',400)
def main():
    import resource,signal
    resource.setrlimit(resource.RLIMIT_AS,(512*1024*1024,512*1024*1024));resource.setrlimit(resource.RLIMIT_CPU,(45,45));resource.setrlimit(resource.RLIMIT_FSIZE,(32*1024*1024,32*1024*1024));signal.alarm(55)
    os.umask(0o077)
    try:
        q=json.load(sys.stdin);actor=q.pop('_actor');text(actor,200,True)
        result=Engine(sys.argv[1]).run(q,actor);print(json.dumps({'status':200,'result':result}))
    except Rejected as e:print(json.dumps({'status':e.status,'error':str(e)}))
    except BlockingIOError:print(json.dumps({'status':409,'error':'Another edit/publication is active'}))
    except Exception:print(json.dumps({'status':503,'error':'Private editor operation failed; inspect operator logs'}));raise
if __name__=='__main__':main()
