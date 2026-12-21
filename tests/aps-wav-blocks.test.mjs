import test from 'node:test';
import assert from 'node:assert/strict';
import {wavHeader,pcm24,checkInput,readWaveBlock} from '../aps-wav-blocks.mjs';
import {BlockMixer} from '../aps-block-mixer.mjs';
test('header reflects the complete stereo 24-bit stream',()=>{
 const h=wavHeader(11360160,44100),d=new DataView(h.buffer);
 assert.equal(h.length,44);assert.equal(d.getUint16(22,true),2);assert.equal(d.getUint16(34,true),24);
 assert.equal(d.getUint32(40,true),11360160*6);assert.throws(()=>wavHeader(10,96000));
});
test('24-bit round trip with channel order and negative sign preserved',async()=>{
 const x=Float32Array.of(.25,-.25,-.5,.5,-1,1);
 const file=new Blob([wavHeader(3,44100),pcm24(x,1)]),p={kind:'wav',sr:44100,ch:2,bits:24,align:6,frames:3,start:44};
 checkInput(p,file.size);
 assert.deepEqual(Array.from(await readWaveBlock(file,p,1,1)),[-.5,.5]);
 const z=await readWaveBlock(file,p,2,1);assert.equal(z[0],-1);assert.ok(z[1]>.99999);
 assert.deepEqual(await readWaveBlock(file,p,3,1),new Float32Array());
 assert.throws(()=>checkInput({...p,bits:32},file.size),/WAV PCM/);
 assert.throws(()=>pcm24(Float32Array.of(NaN),1),/inválida/);
});
test('bounded reads and zero padding produce identical output for different block sizes',async()=>{
 const n=2000,rate=48000,p={kind:'wav',sr:rate,ch:2,bits:24,align:6,frames:n,start:44};
 const a=new Blob([wavHeader(n,rate),pcm24(Float32Array.from({length:2*n},(_,i)=>Math.sin(i/17)*.22),1)]);
 const b=new Blob([wavHeader(n,rate),pcm24(Float32Array.from({length:2*n},(_,i)=>Math.cos(i/9)*.35),1)]);
 async function mix(size){
  const e=new BlockMixer(rate,[{},{}]),out=new Float32Array(2*n);
  for(let j=0;j<n;j+=size){const frames=Math.min(size,n-j);const x=await Promise.all([a,b].map(f=>readWaveBlock(f,p,j,frames)));out.set(e.mix(x,frames),j*2);}
  return pcm24(out,.8);
 }
 assert.deepEqual(await mix(131),await mix(512));
});
