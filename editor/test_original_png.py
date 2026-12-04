#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# SPDX-FileCopyrightText: 2026 The Echo Player authors
"""Original PNG extension exercises real revision/candidate/restore machinery."""
import base64,copy,io,os,struct,unittest,zlib
from test_core import Tests,read,sha,Rejected
from PIL import Image
class OriginalPNG(Tests):
    def png(self,size=(64,64),fmt='PNG'):
        b=io.BytesIO();Image.new('RGB',size,'#babe75').save(b,fmt);return b.getvalue()
    def upload_png(self,data=None):
        return self.op('upload',data=base64.b64encode(data if data is not None else self.png()).decode(),mode='original-png',alt='Original square cover',credit='')
    def test_original_roundtrip_restore_and_rollback(self):
        old=self.r;data=self.png();c=self.upload_png(data)
        self.assertEqual(c['asset'],sha(data));self.assertEqual(c['src'],c['src640'])
        self.assertEqual((self.e.root/'assets'/(c['asset']+'.png')).read_bytes(),data)
        self.op('publish');prior=(self.e.root/'current').resolve()
        lib=copy.deepcopy(self.r['library']);lib['albums'][0]['cover']=c;self.r=self.op('save',library=lib)
        preview=self.op('preview');candidate=self.e.candidate(self.r);self.assertIn(candidate.name,preview['url'])
        self.assertEqual((candidate/'site/covers'/(c['asset']+'.png')).read_bytes(),data)
        self.assertEqual(read(candidate/'release.json')['files']['site/covers/'+c['asset']+'.png'],sha(data))
        self.op('publish');self.assertEqual((self.e.root/'current').resolve(),candidate)
        self.assertIn(c['src'],(candidate/'site/albums/demo-sessions/index.html').read_text())
        restored=self.op('restore',target=old['id']);self.assertNotEqual(restored['id'],old['id']);self.r=restored
        self.op('publish');self.assertIsNone(self.r['library']['albums'][0]['cover'])
        self.assertEqual((candidate/'site/covers'/(c['asset']+'.png')).read_bytes(),data)
        self.assertTrue(prior.exists())
    def test_png_rejections(self):
        for data in [b'',b'not png',self.png(fmt='JPEG'),self.png((40,41)),self.png((4001,4001)),self.png()[:-20],b'\x89PNG\r\n\x1a\n'+b'x'*8_000_000]:
            with self.subTest(length=len(data)),self.assertRaises(Rejected):self.upload_png(data)
        # Valid CRC with bomb-sized IHDR is rejected before decode allocation.
        data=self.png();chunk=b'IHDR'+struct.pack('>II',100000,100000)+data[24:29]
        bomb=data[:16]+chunk[4:]+struct.pack('>I',zlib.crc32(chunk))+data[33:]
        with self.assertRaises(Rejected):self.upload_png(bomb)
    def test_png_binding_tamper_and_permissions(self):
        c=self.upload_png();lib=copy.deepcopy(self.r['library']);lib['albums'][0]['cover']=c
        for key,value in [('src','/echo/covers/../secret'),('asset','../secret'),('src640',c['src']+'.jpg'),('sizes',[])]:
            bad=copy.deepcopy(lib);bad['albums'][0]['cover'][key]=value
            with self.assertRaises(Rejected):self.op('save',library=bad)
        p=self.e.root/'assets'/(c['asset']+'.png');original=p.read_bytes();p.write_bytes(self.png((63,63)))
        with self.assertRaises(Rejected):self.op('save',library=lib)
        p.write_bytes(original);p.chmod(0o666)
        with self.assertRaises(Rejected):self.op('save',library=lib)
        p.chmod(0o600);p.unlink();p.symlink_to(self.root/'manifest.json')
        with self.assertRaises(Rejected):self.op('save',library=lib)
if __name__=='__main__':unittest.main()
