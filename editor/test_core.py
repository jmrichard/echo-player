#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2026 The Echo Player authors
"""Isolated actual generator, image and release pointer tests (no live mutation)."""
import base64,copy,io,json,os,pathlib,sys,tempfile,unittest
from PIL import Image
sys.path.insert(0,str(pathlib.Path(__file__).parent));from core import Engine,Rejected,atomic,read,sha
P=pathlib.Path(__file__).resolve().parents[1]
def fixture(root):
    import shutil
    site=root/'source'/'site';shutil.copytree(P/'site',site,ignore=shutil.ignore_patterns('media','manifest.json'))
    # Real two-album metadata and generated pages, not fixed API responses.
    lib=read(site/'library.json');lib['albums'][0]['tracks']=lib['albums'][0]['tracks'][:2]
    # Synthetic editor starts unbound; reconciled production cover assets are not fixture uploads.
    lib['albums'][0]['cover']=None
    b=copy.deepcopy(lib['albums'][0]);b['id']='fixture-two';b['title']='Second fixture';b['url']='/echo/albums/fixture-two/'
    for t in b['tracks']:t['url']=b['url']+'tracks/'+t['id']+'/'
    lib['albums'].append(b);atomic(site/'library.json',lib)
    manifest={'schemaVersion':1,'downloadsEnabled':False,'albums':{a['id']:{'downloadsEnabled':False,'tracks':{t['id']:{'file':a['id']+'/'+t['id']+'.mp3','version':'mono64-v1','sha256':'0'*64,'downloadsEnabled':False} for t in a['tracks']}} for a in lib['albums']}}
    atomic(root/'manifest.json',manifest);cfg=dict(state=str(root/'state'),site=str(site),manifest=str(root/'manifest.json'),generator=str(P/'tools'),publicationMode='release-pointer');atomic(root/'engine.json',cfg);return root/'engine.json'
class Tests(unittest.TestCase):
    def setUp(self):self.tmp=tempfile.TemporaryDirectory(prefix='echo-editor-',dir=os.environ.get('TMPDIR'));self.root=pathlib.Path(self.tmp.name);self.config=fixture(self.root);self.e=Engine(self.config);self.r=self.e.run({'op':'get'},'fixture-owner')
    def tearDown(self):self.tmp.cleanup()
    def op(self,op,**kw):return self.e.run(dict(op=op,revision=self.r['id'],**kw),'fixture-owner')
    def test_two_album_save_publish_and_restore(self):
        old=self.r;lib=copy.deepcopy(old['library']);a=lib['albums'][0];a.update(title='Duplicate title',description='<script>evil</script>',credits='Owner credit',downloadsEnabled=True)
        a['tracks'].reverse();a['tracks'][0].update(title='Duplicate title',artist='',lyrics='New lyrics',cardVariant='dots',downloadsEnabled=None);a['tracks'][1]['downloadsEnabled']=False
        self.r=self.op('save',library=lib);self.assertEqual(self.r['library']['albums'][0]['tracks'][0]['number'],1)
        self.op('preview');self.op('publish');release=(self.e.root/'current').resolve();public=read(release/'site/library.json');policy=read(release/'manifest.json')
        self.assertEqual(public['albums'][0]['tracks'][0]['artist'],a['artist']);self.assertEqual(len(public['albums'][0]['tracks'][0]['cards']),1)
        self.assertNotIn('downloadsEnabled',policy['albums'][a['id']]['tracks'][a['tracks'][0]['id']]);self.assertFalse(policy['albums'][a['id']]['tracks'][a['tracks'][1]['id']]['downloadsEnabled'])
        page=(release/'site/albums/demo-sessions/index.html').read_text();self.assertIn('&lt;script&gt;evil',page);self.assertNotIn('<script>evil',page)
        before=read(self.root/'manifest.json');now=copy.deepcopy(policy)
        for ma in now['albums'].values():
            ma.pop('downloadsEnabled',None)
            for t in ma['tracks'].values():t.pop('downloadsEnabled',None)
        for ma in before['albums'].values():
            ma.pop('downloadsEnabled',None)
            for t in ma['tracks'].values():t.pop('downloadsEnabled',None)
        self.assertEqual(before,now)
        restored=self.op('restore',target=old['id']);self.assertNotEqual(restored['id'],old['id']);self.assertEqual(restored['library'],old['library']);self.assertGreaterEqual(len(self.op('history')),3)
    def test_application_release_preserves_metadata(self):
        import hashlib
        self.op('publish');before=(self.e.root/'current').resolve();oldfiles=read(before/'release.json')['files'];draft=(self.e.root/'draft.json').read_bytes()
        cfg=read(self.config);cfg['applicationRelease']='a'*40;atomic(self.config,cfg);e=Engine(self.config)
        preview=e.run(dict(op='preview',revision=self.r['id']),'fixture')
        candidate=e.candidate(self.r);self.assertNotEqual(candidate,before)
        self.assertIn(candidate.name,preview['url']);self.assertEqual(read(candidate/'release.json')['revision'],self.r['id'])
        e.run(dict(op='publish',revision=self.r['id']),'fixture')
        self.assertEqual((e.root/'current').resolve(),candidate);self.assertEqual((e.root/'draft.json').read_bytes(),draft)
        self.assertEqual(read(candidate/'manifest.json'),read(before/'manifest.json'))
        self.assertEqual(read(candidate/'site/library.json'),read(before/'site/library.json'))
        self.assertEqual(oldfiles,read(before/'release.json')['files'])
        # A later owner publication rolls back via metadata linkage, not design ID.
        changed=e.run(dict(op='save',revision=self.r['id'],library=self.r['library']),'fixture')
        e.run(dict(op='publish',revision=changed['id']),'fixture')
        restored=e.run(dict(op='rollback',revision=changed['id'],published=e.release_id(changed)),'fixture')
        self.assertTrue(restored['published'])
    def test_stale(self):
        self.op('save',library=self.r['library'])
        with self.assertRaises(Rejected) as c:self.op('save',library=self.r['library'])
        self.assertEqual(c.exception.status,409)
    def test_immutable_paths_and_ids(self):
        for field,value in [('id','other'),('url','/evil/'),('duration',3),('audio','file:///etc/passwd'),('encoding',{})]:
            lib=copy.deepcopy(self.r['library']);lib['albums'][0]['tracks'][0][field]=value
            with self.assertRaises(Rejected):self.op('save',library=lib)
    def test_operator_retirement(self):
        self.op('publish');old=self.r;aid='demo-sessions';tid=old['library']['albums'][0]['tracks'][0]['id']
        cfg=read(self.config);cfg['retiredTracks']=[dict(album=aid,track=tid)];atomic(self.config,cfg)
        e=Engine(self.config);lib=copy.deepcopy(old['library']);lib['albums'][0]['tracks'].pop(0)
        retired=e.run(dict(op='save',revision=old['id'],library=lib),'authorized-track-removal/fixture')
        e.run(dict(op='publish',revision=retired['id']),'authorized-track-removal/fixture')
        release=(e.root/'current').resolve()
        self.assertEqual(len(read(release/'site/library.json')['albums'][0]['tracks']),1)
        self.assertEqual(read(release/'site/library.json')['albums'][0]['tracks'][0]['number'],1)
        self.assertNotIn(tid,read(release/'manifest.json')['albums'][aid]['tracks'])
        self.assertFalse((release/'site/albums'/aid/'tracks'/tid/'index.html').exists())
        self.assertNotIn(old['library']['albums'][0]['tracks'][0]['url'],[p['url'] for p in read(release/'site/pages.json')['pages']])
        self.assertEqual(read(e.root/'revisions'/f'{old["id"]}.json'),old)
        self.assertIn(tid,read(self.root/'manifest.json')['albums'][aid]['tracks'])
        with self.assertRaises(Rejected):e.publish(old,'fixture')
        with self.assertRaises(Rejected):e.run(dict(op='restore',revision=retired['id'],target=old['id']),'fixture')
        with self.assertRaises(Rejected):e.run(dict(op='save',revision=old['id'],library=lib),'fixture')
        # Remaining identity/audio guards and future editor saves still work.
        future=e.run(dict(op='save',revision=retired['id'],library=retired['library']),'fixture')
        first=os.readlink(e.root/'current');e.cfg['testFailure']='before-switch'
        with self.assertRaises(Rejected):e.publish(future,'fixture')
        self.assertEqual(os.readlink(e.root/'current'),first);e.recover('fixture')
        e.cfg['testFailure']='after-switch'
        with self.assertRaises(Rejected):e.publish(future,'fixture')
        e.recover('fixture');self.assertEqual(read(e.root/'publish-receipt.json')['revision'],future['id'])
        e.cfg.pop('testFailure');rolled=e.run(dict(op='rollback',revision=future['id'],published=future['id']),'fixture')
        self.assertNotEqual(rolled['revision'],retired['id'])
        self.assertNotIn(tid,read(e.root/'current/manifest.json')['albums'][aid]['tracks'])
        cfg['retiredTracks'].append(dict(album=aid,track=tid));atomic(self.config,cfg)
        with self.assertRaises(Rejected):Engine(self.config)
    def test_no_deletion(self):
        lib=copy.deepcopy(self.r['library']);lib['albums'][0]['tracks'].pop()
        with self.assertRaises(Rejected):self.op('save',library=lib)
    def test_bad_download_type(self):
        lib=copy.deepcopy(self.r['library']);lib['albums'][0]['downloadsEnabled']='true'
        with self.assertRaises(Rejected):self.op('save',library=lib)
    def test_unknown_variant(self):
        lib=copy.deepcopy(self.r['library']);lib['albums'][0]['tracks'][0]['cardVariant']='../../evil'
        with self.assertRaises(Rejected):self.op('save',library=lib)
    def image(self):
        out=io.BytesIO();Image.new('RGB',(800,600),(80,90,10)).save(out,'PNG');return base64.b64encode(out.getvalue()).decode()
    def test_real_cover(self):
        c=self.op('upload',data=self.image(),crop=[100,0,600,600],alt='Album cover',credit='Fixture')
        for s in [320,640]:
            im=Image.open(self.e.root/'assets'/f'{c["asset"]}-{s}.jpg');self.assertEqual(im.size,(s,s));self.assertEqual(im.format,'JPEG');self.assertFalse(im.getexif())
        lib=copy.deepcopy(self.r['library']);lib['albums'][1]['cover']=c;self.r=self.op('save',library=lib);self.op('publish');self.assertTrue((self.e.root/'current/site/covers'/f'{c["asset"]}-320.jpg').exists())
    def test_invalid_crops(self):
        for crop in [[0,0,600,601],[-1,0,600,600],[0,0,900,900],[0,0,1.5,1.5],[0,0,0,0]]:
            with self.assertRaises(Rejected):self.op('upload',data=self.image(),crop=crop,alt='cover')
    def test_non_image_denied(self):
        for b in [b'<svg xmlns="http://www.w3.org/2000/svg"/>',b'<?php system("x"); ?>',b'<html>cover</html>']:
            with self.assertRaises(Rejected):self.op('upload',data=base64.b64encode(b).decode(),crop=[0,0,1,1],alt='cover')
    def test_forged_cover(self):
        lib=copy.deepcopy(self.r['library']);lib['albums'][0]['cover']={'src':'file:///etc/passwd'}
        with self.assertRaises(Rejected):self.op('save',library=lib)
    def test_interruptions(self):
        self.op('publish');first=os.readlink(self.e.root/'current');self.r=self.op('save',library=self.r['library']);self.e.cfg['testFailure']='before-switch'
        with self.assertRaises(Rejected):self.op('publish')
        self.assertEqual(os.readlink(self.e.root/'current'),first);self.e.recover('fixture-owner')
        self.e.cfg['testFailure']='after-switch'
        with self.assertRaises(Rejected):self.op('publish')
        self.assertNotEqual(os.readlink(self.e.root/'current'),first);self.e.recover('fixture-owner');self.assertEqual(read(self.e.root/'publish-receipt.json')['revision'],self.r['id'])
    def test_rollback_preimage_and_new_revision(self):
        self.op('publish');old=self.r['id'];lib=copy.deepcopy(self.r['library']);lib['albums'][0]['title']='Rollback target';self.r=self.op('save',library=lib);self.op('publish');published=self.r['id']
        with self.assertRaises(Rejected):self.op('rollback',published='f'*32)
        result=self.op('rollback',published=published);self.assertNotEqual(result['revision'],old);self.assertEqual(read(self.e.root/'current/site/library.json')['albums'][0]['title'],'Demo Sessions');self.assertTrue((self.e.root/'revisions'/f'{published}.json').exists())
    def test_recovery_rejects_tampering(self):
        self.e.cfg['testFailure']='after-switch'
        with self.assertRaises(Rejected):self.op('publish')
        (self.e.root/'current/site/library.json').write_text('{}')
        with self.assertRaises(Rejected):self.e.recover('fixture-owner')
    def test_image_caps_and_exif_orientation(self):
        out=io.BytesIO();im=Image.new('RGB',(80,40));exif=im.getexif();exif[274]=6;exif[270]='private EXIF text';im.save(out,'JPEG',exif=exif)
        c=self.op('upload',data=base64.b64encode(out.getvalue()).decode(),crop=[0,0,40,40],alt='Oriented');self.assertFalse(Image.open(self.e.root/'assets'/f'{c["asset"]}-640.jpg').getexif())
        with self.assertRaises(Rejected):self.op('upload',data=base64.b64encode(b'a'*8000001).decode(),crop=[0,0,1,1],alt='large')
        out=io.BytesIO();Image.new('RGB',(5000,4000)).save(out,'PNG')
        with self.assertRaises(Rejected):self.op('upload',data=base64.b64encode(out.getvalue()).decode(),crop=[0,0,1,1],alt='pixels')
    def test_publication_disabled(self):
        self.e.cfg['publicationMode']='unconfigured'
        with self.assertRaises(Rejected) as c:self.op('publish')
        self.assertEqual(c.exception.status,503);self.assertFalse((self.e.root/'current').exists())
    def test_restore_traversal(self):
        with self.assertRaises(Rejected):self.op('restore',target='../../secret')
    def test_lock(self):
        import fcntl
        with open(self.e.root/'lock','a') as f:
            fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
            with self.assertRaises(BlockingIOError):self.op('publish')
if __name__=='__main__':unittest.main(verbosity=2)
