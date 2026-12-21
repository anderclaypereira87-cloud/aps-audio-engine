import test from 'node:test';
import assert from 'node:assert/strict';
import {StreamMeter,chooseLevel} from '../aps-stream-master.mjs';
import {createRequire} from 'node:module';
const ref=createRequire(import.meta.url)('../aps-master.js');
test('medição por blocos reproduz o medidor da APS, inclusive silêncio entre trechos',()=>{
 for(const fs of [44100,48000]){
  const ch=Float32Array.from({length:4*fs},(_,i)=>i<fs?0:.14*Math.sin(2*Math.PI*i*997/fs)*(i<fs*2?.14:1));
  const pcm=Float32Array.from({length:ch.length*2},(_,i)=>ch[i>>1]);const meter=new StreamMeter(fs);
  for(let i=0;i<pcm.length;i+=1826)meter.push(pcm.subarray(i,i+1826));
  meter.finish();assert.ok(Math.abs(meter.loudness()-ref.integratedLUFS([ch,ch],fs))<.0001);
  const master=chooseLevel(meter,-16);assert.ok(Math.abs(master.after+16)<.02);
 }
});
test('não força alvo com pico isolado e não autoriza master em silêncio',()=>{
 const fs=44100,meter=new StreamMeter(fs),x=Float32Array.from({length:fs*4},(_,i)=>.001*Math.sin(i/19));
 x[604]=.99;x[605]=-.99;meter.push(x);meter.finish();const r=chooseLevel(meter,-14);
 assert.ok(r.limited);assert.ok(r.peakDb<=-1.999);assert.ok(r.after < -14);
 const silent=new StreamMeter(fs);silent.push(new Float32Array(fs));silent.finish();assert.throws(()=>chooseLevel(silent,-16),/silencioso/);
});
