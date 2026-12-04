#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2026 The Echo Player authors
"""Real synthetic second-album import fixture, never published."""
import json,pathlib,tempfile,subprocess,sys,shutil,unittest
sys.path.insert(0,str(pathlib.Path(__file__).parent))
import import_album as module
from library import P,build
from build import sha
class ImportTests(unittest.TestCase):
 def test_actual_import(self):
  with tempfile.TemporaryDirectory() as tmp:
   root=pathlib.Path(tmp);site=root/'site';site.mkdir();private=root/'project';private.mkdir();src=root/'input';src.mkdir()
   shutil.copy(P/'site/style.css',site/'style.css')
   shutil.copy(P/'site/library.json',site/'library.json');old=module.P;module.P=private
   subprocess.run(['ffmpeg','-nostdin','-v','error','-f','lavfi','-i','anullsrc=r=44100:cl=stereo','-t','0.2',str(src/'fixture.wav')],check=True)
   from PIL import Image
   Image.new('RGB',(700,500),'red').save(src/'cover.png')
   meta=root/'meta.json';m=dict(id='synthetic-test-only',title='Synthetic test fixture',artist='Test only',tracks=[dict(number=1,title='Silent fixture',file='fixture.wav')]);meta.write_text(json.dumps(m))
   before=sha(src/'fixture.wav')
   try:
    a=module.import_album(src,meta,src/'cover.png',site);lib=json.loads((site/'library.json').read_text());self.assertEqual(len(lib['albums']),2);self.assertEqual(sha(src/'fixture.wav'),before);self.assertEqual(a['cover']['sizes'][0]['sizes'],'320x320');self.assertTrue((site/'albums/synthetic-test-only/tracks/01-silent-fixture/index.html').exists());self.assertNotIn(str(src),(site/'library.json').read_text())
    self.assertNotIn('audio',a['tracks'][0]);self.assertIs(a['downloadsEnabled'],False)
    derivative=private/'imports/delivery64/audio/synthetic-test-only/01-silent-fixture.mp3';self.assertTrue(derivative.exists());self.assertFalse((site/'media/synthetic-test-only').exists());self.assertEqual(module.probe(derivative)['streams'][0]['bit_rate'],'64000')
    self.assertIs(json.loads((private/'imports/delivery64/manifest.json').read_text())['albums']['synthetic-test-only']['tracks']['01-silent-fixture']['downloadsEnabled'],False)
    with self.assertRaises(ValueError):module.import_album(src,meta,site=site)
    m['id']='invalid-policy';m['downloadsEnabled']='true';meta.write_text(json.dumps(m))
    with self.assertRaises(ValueError):module.import_album(src,meta,site=site)
    del m['downloadsEnabled']
    for bad in ['../escape','/absolute','UPPER']:
     m['id']=bad;meta.write_text(json.dumps(m))
     with self.assertRaises(ValueError):module.import_album(src,meta,site=site)
    m['id']='new-album';m['tracks'][0]['file']='../escape';meta.write_text(json.dumps(m))
    with self.assertRaises(ValueError):module.import_album(src,meta,site=site)
    m['tracks'][0]['file']='fixture.wav';m['tracks']*=2;meta.write_text(json.dumps(m))
    with self.assertRaises(ValueError):module.import_album(src,meta,site=site)
   finally:module.P=old
 def test_demo_catalog(self):
  lib=json.loads((P/'site/library.json').read_text());self.assertEqual(len(lib['albums']),1);a=lib['albums'][0];self.assertEqual(a['id'],'demo-sessions')
  self.assertEqual([t['number'] for t in a['tracks']],list(range(1,9)));self.assertTrue(all(len(t['cards'])==2 for t in a['tracks']))
  self.assertTrue(all((P/'site'/c['path'].removeprefix('/echo/')).is_file() for t in a['tracks'] for c in t['cards']))
  self.assertNotIn('audio',a['tracks'][0]);self.assertIs(a['downloadsEnabled'],False)
if __name__=='__main__':unittest.main()
