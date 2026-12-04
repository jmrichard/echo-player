// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: 2026 The Echo Player authors
const assert=require('assert'),{step,hash,matrix}=require('../site/life-core.js');
const board=points=>{const b=new Uint8Array(64);for(const [x,y]of points)b[y*8+x]=1;return b;};
const block=board([[2,2],[2,3],[3,2],[3,3]]);assert.deepEqual(step(block,8,8),block);
const blink=board([[2,3],[3,3],[4,3]]),next=board([[3,2],[3,3],[3,4]]);assert.deepEqual(step(blink,8,8),next);assert.deepEqual(step(next,8,8),blink);
const glider=board([[2,1],[3,2],[1,3],[2,3],[3,3]]);let b=glider;for(let i=0;i<4;i++)b=step(b,8,8);assert.deepEqual(b,board([[3,2],[4,3],[2,4],[3,4],[4,4]]));
const edge=board([[7,3],[0,3],[1,3]]);assert.deepEqual(step(edge,8,8),board([[0,2],[0,3],[0,4]]));
assert.deepEqual(step(new Uint8Array(64),8,8),new Uint8Array(64));assert.equal(hash(block),hash(block));assert.deepEqual(matrix('echo-radio-1970',33),matrix('echo-radio-1970',33));
// Pure step cannot mutate its argument.
const saved=Uint8Array.from(glider);step(glider,8,8);assert.deepEqual(glider,saved);
console.log('9 Life core assertions passed: still life, blinker, period two, glider, torus edge, extinction, deterministic seed/hash, immutability');
