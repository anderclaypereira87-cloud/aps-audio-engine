const test=require('node:test');
const assert=require('node:assert/strict');
const DSP=require('../aps-tone-lab.js');
const {compPreset}=require('../aps-channel-dynamics.js');
function graph(id,rate=48000){
 const nodes=[];
 const make=kind=>({kind,frequency:{},gain:{},Q:{}});
 return {enabled:DSP.append({sampleRate:rate},make,n=>nodes.push(n),id),nodes};
}
test('original signal chain remains the default; invalid presets add nothing',()=>{
 for(const v of [undefined,null,{},'','__proto__','constructor','bad']) assert.deepEqual(graph(v),{enabled:false,nodes:[]});
});
test('six named tone chains have bounded saturation, distinct fingerprints and safe rates',()=>{
 const signatures=new Set();
 for(const k of Object.keys(DSP.names)){
  const {enabled,nodes}=graph(k,16000);
  assert.ok(enabled);
  const clip=nodes.find(n=>n.kind==='createWaveShaper');
  assert.equal(clip.oversample,'4x');
  const a=clip.curve;
  assert.equal(a[2048],0);
  assert.ok(a[1]<0&&a.at(-1)>0);
  assert.ok(a.every((x,i)=>Number.isFinite(x)&&Math.abs(x)<=1&&(!i||x>=a[i-1])));
  assert.ok(nodes.filter(n=>n.kind==='createBiquadFilter').every(n=>n.frequency.value<=7200));
  assert.ok(nodes.at(-1).gain.value<=1);
  signatures.add(a.at(-1).toFixed(4));
 }
 assert.equal(signatures.size,6);
});
test('compressor profiles are safe manual starting points with no loudness boost',()=>{
 assert.equal(compPreset('constructor'),null);
 for(const name of ['peaks','bass','punch','voice','glue']){
  const p=compPreset(name);
  assert.ok(p.enabled&&p.ratio>1&&p.threshold<0&&p.release>p.attack);
  assert.equal(p.makeup,0);
 }
 assert.ok(compPreset('punch').attack>compPreset('peaks').attack);
});
