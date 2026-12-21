const test=require('node:test'),assert=require('node:assert/strict');
const {gains,wav24,matchCurve}=require('../aps-band-finalize-core.js');
const m=require('../aps-master.js');
test('A/B attenuates only the louder mix or master',()=>{
 const [a,b]=gains(-18,-12);assert.equal(a,1);assert.ok(Math.abs(20*Math.log10(b)+6)<1e-8);
});
test('reference matching ignores loudness offsets and limits corrections',()=>{
 const a=Array(26).fill(2),b=a.map(x=>x+6);
 assert.deepEqual(matchCurve(a,b),[]);assert.ok(matchCurve(a,b.map((x,i)=>i<10?x-10:x)).every(v=>Math.abs(v.g)<=3));
});
test('24-bit stereo PCM has the correct channels, bit depth, ordering, length and endian',()=>{
 const w=wav24([new Float32Array([-1,0]),new Float32Array([1,.5])],48000),v=new DataView(w);
 assert.equal(w.byteLength,56);assert.equal(v.getUint16(20,true),1);assert.equal(v.getUint16(22,true),2);assert.equal(v.getUint16(34,true),24);assert.equal(v.getUint32(40,true),12);
 assert.deepEqual([...new Uint8Array(w,44,6)],[0,0,128,255,255,127]);
});
test('master retains duration and channel count, respects a measured peak ceiling, leaves input untouched',()=>{
 const sr=44100,n=sr*2,left=Float32Array.from({length:n},(_,i)=>Math.sin(i*2*Math.PI*150/sr)*.29+Math.sin(i*2*Math.PI*880/sr)*.08),right=Float32Array.from(left,v=>v*.9);
 left[10000]=1;const source=left.slice();
 const r=m.master([left,right],sr,{target:-14,ceiling:-1,eq:true});
 assert.ok(Number.isFinite(r.after));assert.ok(r.tpAfter<=-.99);assert.equal(r.channels[0].length,n);assert.equal(r.channels.length,2);assert.deepEqual(left,source);
});
