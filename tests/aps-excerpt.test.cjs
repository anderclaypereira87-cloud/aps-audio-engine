const test=require('node:test'),assert=require('node:assert/strict');
const C=require('../aps-excerpt-core.js');require('../aps-audio-big.js');const Big=globalThis.APSBigAudio;
test('Moises: rejeita a sessão inteira, mas dez recortes de 36 segundos cabem no orçamento de 320 MiB',()=>{
 const clips=Array.from({length:10},()=>({rate:48000,channels:2,compressed:true,sourceSeconds:257.6}));
 const plan=C.budget(clips,36,320*1048576);
 assert.ok(plan.ok);assert.ok(plan.maxSeconds>=36&&plan.maxSeconds<60);
 assert.ok(!C.budget(clips,70,320*1048576).ok);
 assert.equal(plan.largestDecode,Math.ceil(257.6*48000)*8);
});
test('mantém alinhamento por tempo com taxas diferentes e rejeita arquivos curtos',()=>{
 for(const r of [44100,48000,96000]){
  const b=C.bounds(22,36,r,257*r);
  assert.equal(b.from,22*r);assert.equal(b.length,36*r);
  assert.throws(()=>C.bounds(22,36,r,30*r),/não cabe/);
  assert.equal(C.bounds(22,36,r,58*r-1).available,36*r-1);
 }
});
test('título da canção não confunde o instrumento do stem',()=>{
 assert.deepEqual(C.stemHint('Fretless Brazilian Groove_kick_mixed.m4a'),['kick','kick']);
 assert.deepEqual(C.stemHint('Fretless Brazilian Groove_snare_mixed.m4a'),['snare','snare']);
 assert.deepEqual(C.stemHint('Fretless Brazilian Groove_wind_mixed.m4a'),['flat','horn']);
 assert.equal(C.stemHint('Fretless Brazilian Groove.m4a'),null);
});
test('lê só o trecho PCM e preserva dois canais e ponto de início',async()=>{
 const r=8000,n=3*r,raw=Buffer.alloc(44+n*4);raw.write('RIFF',0);raw.writeUInt32LE(raw.length-8,4);
 raw.write('WAVEfmt ',8);raw.writeUInt32LE(16,16);raw.writeUInt16LE(1,20);raw.writeUInt16LE(2,22);raw.writeUInt32LE(r,24);
 raw.writeUInt32LE(r*4,28);raw.writeUInt16LE(4,32);raw.writeUInt16LE(16,34);raw.write('data',36);raw.writeUInt32LE(n*4,40);
 for(let i=0;i<n;i++){raw.writeInt16LE(i,44+4*i);raw.writeInt16LE(-i,46+4*i);}
 const f=new Blob([raw]),p=await Big.probe(f),reads=[];
 const audio={createBuffer(ch,len,rate){const data=Array.from({length:ch},()=>new Float32Array(len));return {sampleRate:rate,length:len,getChannelData:i=>data[i]};}};
 const out=await Big.pcmExcerpt({size:f.size,slice(a,b){reads.push([a,b]);return f.slice(a,b);}},p,C.bounds(.25,1,r,n),audio);
 assert.deepEqual(reads,[[44+2000*4,44+10000*4]]);
 assert.equal(out.getChannelData(0)[0],2000/32768);assert.equal(out.getChannelData(1)[7999],-9999/32768);
});
