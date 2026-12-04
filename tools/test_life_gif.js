// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
'use strict';
/* Decodes make_life_gif.js output with an independent LZW decoder and checks every
   frame against life-core.js generations. */
const assert=require('assert'),core=require('../site/life-core.js'),{build}=require('./make_life_gif.js');
function decode(buf){
 let i=6;const w=buf.readUInt16LE(i),h=buf.readUInt16LE(i+2),flags=buf[i+4];i+=7;
 assert(flags&0x80,'global colour table');const gct=2<<(flags&7);i+=gct*3;
 const canvas=new Uint8Array(w*h),frames=[];let delay=0,loops=false;
 while(buf[i]!==0x3b){
  if(buf[i]===0x21){const label=buf[i+1];i+=2;
   if(label===0xf9)delay=buf.readUInt16LE(i+2);
   if(label===0xff&&buf.toString('latin1',i+1,i+12)==='NETSCAPE2.0')loops=true;
   while(buf[i]){i+=buf[i]+1;}i++;continue;}
  assert.equal(buf[i],0x2c);const x0=buf.readUInt16LE(i+1),y0=buf.readUInt16LE(i+3),rw=buf.readUInt16LE(i+5),rh=buf.readUInt16LE(i+7);i+=10;
  const min=buf[i++],data=[];while(buf[i]){data.push(...buf.subarray(i+1,i+1+buf[i]));i+=buf[i]+1;}i++;
  const clear=1<<min,end=clear+1,out=[];let size=min+1,dict=[],prev=null,pos=0;
  const reset=()=>{dict=[];for(let c=0;c<clear;c++)dict[c]=[c];dict[clear]=null;dict[end]=null;size=min+1;prev=null;};reset();
  for(;;){let code=0;for(let b=0;b<size;b++,pos++)code|=((data[pos>>3]>>(pos&7))&1)<<b;
   if(code===clear){reset();continue;}if(code===end)break;
   let entry=dict[code];if(!entry){assert.equal(code,dict.length);entry=[...prev,prev[0]];}
   out.push(...entry);if(prev)dict.push([...prev,entry[0]]);prev=entry;
   if(dict.length===(1<<size)&&size<12)size++;}
  assert.equal(out.length,rw*rh);
  for(let y=0;y<rh;y++)for(let x=0;x<rw;x++)canvas[(y0+y)*w+x0+x]=out[y*rw+x];
  frames.push({delay,pixels:canvas.slice()});
 }
 return {w,h,frames,loops};
}
const cells=(p,w,s)=>{const g=new Uint8Array(64*40);for(let y=0;y<40;y++)for(let x=0;x<64;x++)g[y*64+x]=p[(y*s+(s>>1))*w+x*s+(s>>1)];return g;};
for(const [o,label] of [[{title:'Everybody Wants to Rule the World',artist:'Tears for Fears',scale:6,generations:150,dark:false},'3x5 text'],[{title:'Hello',artist:'Adele',scale:3,generations:40,dark:true},'double-size text']]){
 const gif=decode(build(o));assert(gif.loops);assert.equal(gif.w,64*o.scale);assert.equal(gif.frames[0].delay,1100);
 let grid=core.textSeed(o.title,o.artist);
 gif.frames.forEach((f,n)=>{if(n)grid=core.step(grid,64,40);assert.deepEqual(cells(f.pixels,gif.w,o.scale),grid,label+' frame '+n);if(n&&n<gif.frames.length-1)assert.equal(f.delay,40);});
 assert(gif.frames.at(-1).delay>=200);
}
console.log('Life GIF: independent LZW decode, every frame equals life-core generations, 11 s title hold, 400 ms steps, loop, Day/Night passed');
