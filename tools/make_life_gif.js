#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
'use strict';
/* Render the live-radio Life board to an animated GIF with the exact runtime rules
   (site/life-core.js): text seed held 11 s, then Conway B3/S23 at 400 ms per step.
   Used as the no-JavaScript fallback image. No dependencies, no network.

   node tools/make_life_gif.js [--title T --artist A] [--out site/life-fallback.gif]
        [--scale 6] [--generations 150] [--dark] [--random [--seed S]]
   Defaults to the page's idle text (live title / source label from the Echo config). --random uses the
   QR-style seed instead (fixed --seed keeps output reproducible). */
const fs=require('fs'),path=require('path'),core=require('../site/life-core.js');
const cols=64,rows=40;
// Same lookup as tools/echo_config.py: ECHO_CONFIG, config/echo.json, config/echo.example.json.
function config(){for(const p of [process.env.ECHO_CONFIG,path.join(__dirname,'../config/echo.json'),path.join(__dirname,'../config/echo.example.json')])if(p&&fs.existsSync(p))return JSON.parse(fs.readFileSync(p,'utf8'));return {};}

function args(argv){
 const o={out:path.join(__dirname,'../site/life-fallback.gif'),scale:6,generations:150,dark:false,random:false,seed:'echo-life-fallback'};
 for(let i=2;i<argv.length;i++){const k=argv[i];
  if(k==='--dark'||k==='--random'){o[k.slice(2)]=true;continue;}
  if(!k.startsWith('--')||i+1>=argv.length)throw Error('Bad argument '+k);
  o[k.slice(2)]=argv[++i];}
 o.scale=Number(o.scale);o.generations=Number(o.generations);
 if(!Number.isInteger(o.scale)||o.scale<1||o.scale>16)throw Error('--scale 1..16');
 if(!Number.isInteger(o.generations)||o.generations<1||o.generations>2000)throw Error('--generations 1..2000');
 if(!!o.title!==!!o.artist)throw Error('Give both --title and --artist, or neither');
 if(!o.random&&!o.title){const live=config().live||{};o.title=live.title||'Live Radio';o.artist=live.source_label||'';}
 if(o.random)o.title=o.artist=undefined;
 return o;
}

// Same seeding as site/life.js reseed().
function seed(o){
 if(o.title)return {grid:core.textSeed(o.title,o.artist,cols,rows),hold:true};
 const m=core.matrix(o.seed,33),g=new Uint8Array(cols*rows);
 for(let y=0;y<33;y++)for(let x=0;x<33;x++)g[(y+3)*cols+x+15]=Number(m[y][x]);
 return {grid:core.step(g,cols,rows),hold:false};
}

// Minimal GIF89a encoder: 2-colour global table, LZW, looping.
function lzw(pixels,minCode){
 const out=[];let cur=0,bits=0;
 const emit=(code,size)=>{cur|=code<<bits;bits+=size;while(bits>=8){out.push(cur&255);cur>>>=8;bits-=8;}};
 const clear=1<<minCode,end=clear+1;let size=minCode+1,next=end+1,dict=new Map();
 emit(clear,size);let prefix=pixels[0];
 for(let i=1;i<pixels.length;i++){
  const k=pixels[i],key=prefix*4096+k;
  if(dict.has(key)){prefix=dict.get(key);continue;}
  emit(prefix,size);
  if(next<4096){dict.set(key,next++);if(next>(1<<size)&&size<12)size++;}
  else{emit(clear,size);dict=new Map();size=minCode+1;next=end+1;}
  prefix=k;
 }
 emit(prefix,size);emit(end,size);if(bits)out.push(cur&255);
 const blocks=[];for(let i=0;i<out.length;i+=255){const c=out.slice(i,i+255);blocks.push(c.length,...c);}
 return [minCode,...blocks,0];
}
function encode(frames,w,h,colors){
 const b=[...Buffer.from('GIF89a'),w&255,w>>8,h&255,h>>8,0x80,0,0];
 for(const c of colors)b.push(...c);
 b.push(0x21,0xff,11,...Buffer.from('NETSCAPE2.0'),3,1,0,0,0);
 // Frames after the first carry only the rectangle that changed (disposal: keep).
 let prev=null;
 for(const f of frames){
  let x0=0,y0=0,x1=w-1,y1=h-1;
  if(prev){x0=w;y0=h;x1=-1;y1=-1;for(let y=0;y<h;y++)for(let x=0;x<w;x++)if(f.pixels[y*w+x]!==prev[y*w+x]){if(x<x0)x0=x;if(x>x1)x1=x;if(y<y0)y0=y;if(y>y1)y1=y;}if(x1<0){x0=y0=x1=y1=0;}}
  const rw=x1-x0+1,rh=y1-y0+1,sub=new Uint8Array(rw*rh);for(let y=0;y<rh;y++)sub.set(f.pixels.subarray((y0+y)*w+x0,(y0+y)*w+x0+rw),y*rw);
  b.push(0x21,0xf9,4,1<<2,f.delay&255,f.delay>>8,0,0);
  b.push(0x2c,x0&255,x0>>8,y0&255,y0>>8,rw&255,rw>>8,rh&255,rh>>8,0);
  b.push(...lzw(sub,2));prev=f.pixels;
 }
 b.push(0x3b);return Buffer.from(b);
}
function raster(grid,s){
 const w=cols*s,h=rows*s,p=new Uint8Array(w*h);
 for(let y=0;y<rows;y++)for(let x=0;x<cols;x++)if(grid[y*cols+x])for(let dy=0;dy<s;dy++)p.fill(1,(y*s+dy)*w+x*s,(y*s+dy)*w+x*s+s);
 return p;
}
const hex=c=>[1,3,5].map(i=>parseInt(c.slice(i,i+2),16));

function build(o){
 // Colours match site/life.js draw(): Day and Night.
 const colors=o.dark?[hex('#30291f'),hex('#f1e4c8')]:[hex('#e9ddbd'),hex('#362d20')];
 let {grid,hold}=seed(o);const frames=[{grid,delay:hold?1100:40}],history=[];
 for(let g=0;g<o.generations;g++){
  grid=core.step(grid,cols,rows);const h=core.hash(grid);
  if(!grid.some(Boolean)||history.includes(h)){frames.push({grid,delay:200});break;}
  history.push(h);if(history.length>16)history.shift();frames.push({grid,delay:40});
 }
 frames[frames.length-1].delay=Math.max(frames[frames.length-1].delay,200);
 return encode(frames.map(f=>({delay:f.delay,pixels:raster(f.grid,o.scale)})),cols*o.scale,rows*o.scale,colors);
}

if(require.main===module){
 const o=args(process.argv),gif=build(o);
 fs.writeFileSync(o.out,gif);
 console.log(JSON.stringify({out:o.out,bytes:gif.length,width:cols*o.scale,height:rows*o.scale,text:o.title?[o.title,o.artist]:null}));
}
module.exports={build,encode,lzw,args};
