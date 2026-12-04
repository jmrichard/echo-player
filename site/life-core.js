// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
/* Adapted from owner-supplied https://bbbuds.com homepage Life (2026-11-05).
   xmur3/sfc32/QR-style matrix/FNV and toroidal B3/S23 step retained.
   No IP lookup, QR verifier, auth code or remote seeds are included. */
const EchoLifeCore=(()=>{
function xmur3(str){
  let h = 1779033703 ^ str.length;
  for(let i=0;i<str.length;i++){
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return function(){
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return h >>> 0;
  };
}
function sfc32(a,b,c,d){
  return function(){
    a >>>= 0; b >>>= 0; c >>>= 0; d >>>= 0;
    let t = (a + b) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    d = (d + 1) | 0;
    t = (t + d) | 0;
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
}
function makeRng(seedStr){
  const seedFn = xmur3(seedStr);
  return sfc32(seedFn(), seedFn(), seedFn(), seedFn());
}
function fnv1a32(bytes){
  let h = 2166136261 >>> 0;
  for(let i=0;i<bytes.length;i++){
    h ^= (bytes[i] & 255);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function makeQrStyleMatrix(seedStr, size){
  const rng = makeRng(seedStr);
  const n = size;
  const m = Array.from({length:n}, ()=>Array(n).fill(false));

  function set(x,y,v){ if(x>=0&&y>=0&&x<n&&y<n) m[y][x]=v; }

  function addFinder(x0,y0){
    for(let y=0;y<7;y++){
      for(let x=0;x<7;x++){
        const on =
          (x===0||y===0||x===6||y===6) ||
          (x>=2&&x<=4&&y>=2&&y<=4);
        set(x0+x, y0+y, on);
      }
    }
    for(let y=-1;y<=7;y++){
      for(let x=-1;x<=7;x++){
        if(x===-1||y===-1||x===7||y===7) set(x0+x, y0+y, false);
      }
    }
  }

  addFinder(0,0);
  addFinder(n-7,0);
  addFinder(0,n-7);

  for(let i=8;i<n-8;i++){
    set(i,6,(i%2)===0);
    set(6,i,(i%2)===0);
  }

  for(let y=0;y<n;y++){
    for(let x=0;x<n;x++){
      const inQuiet = (x===0||y===0||x===n-1||y===n-1);
      if(inQuiet){ set(x,y,false); continue; }

      const inFinder1 = (x<=8 && y<=8);
      const inFinder2 = (x>=n-9 && y<=8);
      const inFinder3 = (x<=8 && y>=n-9);
      const inTiming  = (x===6 || y===6);

      if(inFinder1||inFinder2||inFinder3||inTiming) continue;

      set(x,y, rng() > 0.55);
    }
  }
  return m;
}
  function step(grid,cols,rows){
    const next=new Uint8Array(cols*rows),idx=(x,y)=>y*cols+x;
    for(let y=0;y<rows;y++){
      for(let x=0;x<cols;x++){
        let n=0;
        for(let dy=-1;dy<=1;dy++){
          for(let dx=-1;dx<=1;dx++){
            if(dx===0 && dy===0) continue;
            const xx = (x + dx + cols) % cols;
            const yy = (y + dy + rows) % rows;
            n += grid[idx(xx,yy)];
          }
        }
        const here = grid[idx(x,y)];
        next[idx(x,y)] = here ? ((n===2||n===3)?1:0) : ((n===3)?1:0);
      }
    }
    return next;
  }

// Original hand-defined 5x7 block alphabet. Each bit is an actual living cell.
const glyphs={
 A:'01110/10001/10001/11111/10001/10001/10001',B:'11110/10001/10001/11110/10001/10001/11110',C:'01111/10000/10000/10000/10000/10000/01111',D:'11110/10001/10001/10001/10001/10001/11110',E:'11111/10000/10000/11110/10000/10000/11111',F:'11111/10000/10000/11110/10000/10000/10000',G:'01111/10000/10000/10111/10001/10001/01111',H:'10001/10001/10001/11111/10001/10001/10001',I:'11111/00100/00100/00100/00100/00100/11111',J:'00111/00010/00010/00010/00010/10010/01100',K:'10001/10010/10100/11000/10100/10010/10001',L:'10000/10000/10000/10000/10000/10000/11111',M:'10001/11011/10101/10101/10001/10001/10001',N:'10001/11001/10101/10011/10001/10001/10001',O:'01110/10001/10001/10001/10001/10001/01110',P:'11110/10001/10001/11110/10000/10000/10000',Q:'01110/10001/10001/10001/10101/10010/01101',R:'11110/10001/10001/11110/10100/10010/10001',S:'01111/10000/10000/01110/00001/00001/11110',T:'11111/00100/00100/00100/00100/00100/00100',U:'10001/10001/10001/10001/10001/10001/01110',V:'10001/10001/10001/10001/10001/01010/00100',W:'10001/10001/10001/10101/10101/10101/01010',X:'10001/10001/01010/00100/01010/10001/10001',Y:'10001/10001/01010/00100/00100/00100/00100',Z:'11111/00001/00010/00100/01000/10000/11111',
 '0':'01110/10001/10011/10101/11001/10001/01110','1':'00100/01100/00100/00100/00100/00100/01110','2':'01110/10001/00001/00010/00100/01000/11111','3':'11110/00001/00001/01110/00001/00001/11110','4':'00010/00110/01010/10010/11111/00010/00010','5':'11111/10000/10000/11110/00001/00001/11110','6':'01110/10000/10000/11110/10001/10001/01110','7':'11111/00001/00010/00100/01000/01000/01000','8':'01110/10001/10001/01110/10001/10001/01110','9':'01110/10001/10001/01111/00001/00001/01110',
 ' ':'00000/00000/00000/00000/00000/00000/00000','.':'00000/00000/00000/00000/00000/00100/00100','-':'00000/00000/00000/11111/00000/00000/00000',"'":'00100/00100/00000/00000/00000/00000/00000','&':'01100/10010/10100/01000/10101/10010/01101','?':'01110/10001/00001/00010/00100/00000/00100','/':'00001/00010/00010/00100/01000/01000/10000',':':'00000/00100/00100/00000/00100/00100/00000','!':'00100/00100/00100/00100/00100/00000/00100',',':'00000/00000/00000/00000/00110/00100/01000','(':'00010/00100/01000/01000/01000/00100/00010',')':'01000/00100/00010/00010/00010/00100/01000','"':'01010/01010/00000/00000/00000/00000/00000','#':'01010/11111/01010/01010/01010/11111/01010','+':'00000/00100/00100/11111/00100/00100/00000','=':'00000/00000/11111/00000/11111/00000/00000',';':'00000/00100/00100/00000/00100/00100/01000','*':'00000/10101/01110/11111/01110/10101/00000'};
// Original compact 3x5 alphabet, used only when the 5x7 layout cannot show the full text.
const small={A:'010/101/111/101/101',B:'110/101/110/101/110',C:'011/100/100/100/011',D:'110/101/101/101/110',E:'111/100/110/100/111',F:'111/100/110/100/100',G:'011/100/101/101/011',H:'101/101/111/101/101',I:'111/010/010/010/111',J:'001/001/001/101/010',K:'101/101/110/101/101',L:'100/100/100/100/111',M:'101/111/101/101/101',N:'110/101/101/101/101',O:'010/101/101/101/010',P:'110/101/110/100/100',Q:'010/101/101/110/011',R:'110/101/110/101/101',S:'011/100/010/001/110',T:'111/010/010/010/010',U:'101/101/101/101/111',V:'101/101/101/101/010',W:'101/101/111/111/101',X:'101/101/010/101/101',Y:'101/101/010/010/010',Z:'111/001/010/100/111',
 '0':'111/101/101/101/111','1':'010/110/010/010/111','2':'110/001/010/100/111','3':'110/001/010/001/110','4':'101/101/111/001/001','5':'111/100/110/001/110','6':'011/100/111/101/111','7':'111/001/010/010/010','8':'111/101/111/101/111','9':'111/101/111/001/110',
 ' ':'000/000/000/000/000','.':'000/000/000/000/010',',':'000/000/000/010/100','-':'000/000/111/000/000',"'":'010/010/000/000/000','"':'101/101/000/000/000','&':'010/101/010/101/011','?':'110/001/010/000/010','!':'010/010/010/000/010','/':'001/001/010/100/100',':':'000/010/000/010/000',';':'000/010/000/010/100','(':'001/010/010/010/001',')':'100/010/010/010/100','+':'000/010/111/010/000','#':'101/111/101/111/101','=':'000/111/000/111/000','*':'000/101/010/101/000'};
// Short text (5 characters or fewer per line) is drawn at double size.
const fonts=[{name:'10x14',glyphs,s:2,w:10,h:14,adv:12,line:16},{name:'5x7',glyphs,s:1,w:5,h:7,adv:6,line:8},{name:'3x5',glyphs:small,s:1,w:3,h:5,adv:4,line:6}];
const clean=value=>typeof value==='string'?value.normalize('NFC').replace(/\s+/gu,' ').trim():'';
function identity(title,artist){return JSON.stringify([clean(title).toLowerCase(),clean(artist).toLowerCase()]);}
const translit={'Ø':'O','ø':'O','Æ':'AE','æ':'AE','Œ':'OE','œ':'OE','Ł':'L','ł':'L','Đ':'D','đ':'D','Þ':'TH','þ':'TH','ı':'I','×':'X','…':'...','“':'"','”':'"','„':'"','’':"'",'‘':"'",'–':'-','—':'-'};
const edition=/\s*(?:[([][^)\]]*\b(?:remaster(?:ed)?|live|version|edit|mono|stereo|deluxe|bonus|demo|mix)\b[^)\]]*[)\]]|-\s+(?:\d{4}\s+)?(?:remaster(?:ed)?|live|radio edit|single version|album version|mono|stereo)(?:\s+(?:version|\d{4}))?)\s*$/i;
// Bitmap text only; the full metadata stays in the page text and in identity().
function display(value){
 let t=clean(value);for(let i=0;i<3;i++){const s=t.replace(edition,'').trim();if(!s||s===t)break;t=s;}
 t=Array.from(t,ch=>translit[ch]??ch).join('').replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu,'').replace(/ {2,}/g,' ').trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase();
 return Array.from(t);
}
function wrap(chars,limit){
 const lines=[];let line=[];
 for(const word of chars.join('').split(' ').map(w=>Array.from(w))){
  let w=word;if(line.length&&line.length+1+w.length>limit){lines.push(line);line=[];}
  while(w.length>limit){if(line.length){lines.push(line);line=[];}let cut=limit;for(let i=limit-1;i>0;i--)if('.-/'.includes(w[i])){cut=i+1;break;}lines.push(w.slice(0,cut));w=w.slice(cut);}
  if(w.length)line=line.length?[...line,' ',...w]:w;
 }
 if(line.length)lines.push(line);return lines;
}
function clip(lines,max,limit){if(lines.length<=max)return lines;const out=lines.slice(0,max);out[max-1]=[...out[max-1].slice(0,limit-3),'.','.','.'];return out;}
// Largest font that shows all of title and artist; otherwise the compact font with ellipses.
function textLayout(title,artist,cols=64,rows=40){
 const texts=[display(title),display(artist)],gap=2,room=rows-2;
 const height=(f,blocks)=>blocks.reduce((n,b)=>n+b.length*f.line,0)-(f.line-f.h)+gap;
 for(const f of fonts){const limit=Math.floor((cols-4+f.adv-f.w)/f.adv),blocks=texts.map(t=>wrap(t,limit));if(height(f,blocks)<=room)return {font:f,limit,blocks,clipped:false};}
 const f=fonts[fonts.length-1],limit=Math.floor((cols-4+f.adv-f.w)/f.adv),max=Math.floor((room-gap+(f.line-f.h))/f.line);
 let [a,b]=texts.map(t=>wrap(t,limit));const artistLines=Math.min(b.length,Math.max(1,max-a.length),2);
 a=clip(a,max-artistLines,limit);b=clip(b,max-a.length,limit);return {font:f,limit,blocks:[a,b],clipped:true};
}
function textSeed(title,artist,cols=64,rows=40){
 const grid=new Uint8Array(cols*rows),{font:f,blocks}=textLayout(title,artist,cols,rows);
 const total=blocks.reduce((n,b)=>n+b.length*f.line,0)-(f.line-f.h)+2;
 let y=Math.max(1,Math.floor((rows-total)/2));
 for(const block of blocks){for(const line of block){const x0=Math.floor((cols-(line.length*f.adv-(f.adv-f.w)))/2);
  line.forEach((ch,i)=>(f.glyphs[ch]||f.glyphs['?']).split('/').forEach((bits,gy)=>Array.from(bits).forEach((bit,gx)=>{if(bit!=='1')return;for(let sy=0;sy<f.s;sy++)for(let sx=0;sx<f.s;sx++){const x=x0+i*f.adv+gx*f.s+sx,yy=y+gy*f.s+sy;if(yy<rows&&x>=0&&x<cols)grid[yy*cols+x]=1;}})));y+=f.line;}y+=2;}
 return grid;
}
return {step,hash:fnv1a32,matrix:makeQrStyleMatrix,textSeed,textLayout,identity,clean};})();
if(typeof module!=='undefined')module.exports=EchoLifeCore;
