import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const M = require('../aps-master.js');
const MST = require('../aps-mastering.js');
assert.ok(M && MST, 'motores carregam');
// sinal de teste: senos estéreo por 2 s a 44.1k (mix "crua", baixa)
function synth(lufsGain=0.05, sec=2, fs=44100){
  const n=Math.floor(sec*fs), L=new Float32Array(n), R=new Float32Array(n);
  for(let i=0;i<n;i++){const t=i/fs;const v=lufsGain*(Math.sin(2*Math.PI*220*t)+0.6*Math.sin(2*Math.PI*440*t)+0.3*Math.sin(2*Math.PI*3000*t));L[i]=v;R[i]=v*0.9;}
  return [L,R];
}
// tipos e intensidade
assert.strictEqual(Object.keys(MST.TYPES).length, 8, '8 caráteres');
const k0=MST.intensityK(0), k50=MST.intensityK(50), k100=MST.intensityK(100);
assert.ok(k0<k50 && k50<k100, 'intensidade cresce');
const src=synth();
const before=M.integratedLUFS(src.map(c=>new Float32Array(c)),44100);
const r50=MST.process(M, src.map(c=>new Float32Array(c)), 44100, MST.sanitizeState({type:'som-grande',intensity:50}), null);
assert.ok(Math.abs(r50.after - r50.params.target) < 1.2, 'LUFS perto do alvo: '+r50.after+' vs '+r50.params.target);
assert.ok(r50.tpAfter <= -0.8, 'pico limitado: '+r50.tpAfter);
assert.ok(r50.after > before, 'master sobe o volume');
const r100=MST.process(M, src.map(c=>new Float32Array(c)), 44100, MST.sanitizeState({type:'som-grande',intensity:100}), null);
const r0=MST.process(M, src.map(c=>new Float32Array(c)), 44100, MST.sanitizeState({type:'som-grande',intensity:0}), null);
assert.ok(r100.after > r0.after, 'intensidade 100 mais alto que 0: '+r100.after+' > '+r0.after);
// EQ do master muda o resultado; bypass respeitado
const rEq=MST.process(M, src.map(c=>new Float32Array(c)), 44100, MST.sanitizeState({type:'puro',intensity:50,eqOn:true,eq:{low:0,mid:0,high:12}}), null);
const rEqOff=MST.process(M, src.map(c=>new Float32Array(c)), 44100, MST.sanitizeState({type:'puro',intensity:50,eqOn:false,eq:{low:0,mid:0,high:12}}), null);
assert.notDeepStrictEqual(Array.from(rEq.channels[0].slice(0,50)), Array.from(rEqOff.channels[0].slice(0,50)), 'EQ ligado difere do bypass');
// referência: análise + match
const ref=synth(0.09); const anRef=MST.analyzeSpectrum(M, ref.map(c=>new Float32Array(c)), 44100);
const anMix=MST.analyzeSpectrum(M, src.map(c=>new Float32Array(c)), 44100);
assert.ok(isFinite(anRef.lufs) && anRef.bands.length===6, 'análise da referência');
const match=MST.buildMatchEq(anMix.bands, anRef.bands, 1);
assert.ok(Array.isArray(match), 'match eq gerado');
const stRef=MST.sanitizeState({type:'som-grande',intensity:50,useRef:true}); stRef._refLufs=anRef.lufs;
const rRef=MST.process(M, src.map(c=>new Float32Array(c)), 44100, stRef, match);
assert.ok(Math.abs(rRef.after - anRef.lufs) < 1.5, 'master casa com o LUFS da referência: '+rRef.after+' vs '+anRef.lufs);
// prévia de streaming
const prev=MST.platformPreview(-9, -1);
const sp=prev.find(p=>p.id==='spotify');
assert.ok(Math.abs(sp.reduction-5)<0.01, 'Spotify abaixaria 5 dB: '+sp.reduction);
const prevQ=MST.platformPreview(-20, -3);
assert.strictEqual(prevQ.find(p=>p.id==='spotify').reduction, 0, 'quiet: sem redução');
assert.ok(prevQ.find(p=>p.id==='apple').boost>0, 'boost estimado presente');
assert.strictEqual(MST.loudnessZone(-9,-14),'muito-alto');
assert.strictEqual(MST.loudnessZone(-14,-14),'no-alvo');
assert.strictEqual(MST.loudnessZone(-20,-14),'muito-baixo');
console.log('MASTERING OK — alvo som-grande@50:', r50.params.target.toFixed(1), 'LUFS obtido:', r50.after.toFixed(1), '| @0:', r0.after.toFixed(1), '| @100:', r100.after.toFixed(1), '| ref:', rRef.after.toFixed(1));
