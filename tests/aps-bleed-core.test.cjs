const test=require('node:test'), assert=require('node:assert/strict');
const core=require('../aps-bleed-core.js');
const ui=require('../aps-channel-dynamics.js');
const sr=48000, span=sr/2, onset=Math.round(sr*.19), cfg={enabled:true,threshold:-32,ratio:3,range:18,attack:.6,hold:35,release:75,sidechainHP:0,sidechainLP:0};
const fixture=()=>Float32Array.from({length:span},(_,i)=>i===onset?.58:(i>onset&&i<onset+1100)?.5*Math.cos(i*.115):.007*Math.sin(i*.23));
const rms=x=>Math.sqrt(x.reduce((a,b)=>a+b*b,0)/x.length);
test('reduces quiet spill, preserves a transient at its original sample, leaves source unchanged',()=>{
 const a=fixture(),snapshot=a.slice(),out=core.processChannels([a],sr,cfg)[0];
 const reduction=20*Math.log10(rms(out.slice(5000,7000))/rms(a.slice(5000,7000)));
 assert.ok(reduction<-15);assert.ok(Math.abs(out[onset])>.96*Math.abs(a[onset]));
 assert.equal(out.length,span);assert.deepEqual(a,snapshot);
 assert.equal(out.findIndex((v,i)=>i>=onset&&Math.abs(v)>.53),onset);
 assert.ok(out.every((v,i)=>Math.abs(v)<=Math.abs(a[i])));
 console.log('Synthetic spill reduction (dB):',reduction.toFixed(2));
});
test('links stereo from the louder channel without shifting stereo balance',()=>{
 const a=fixture(),b=Float32Array.from(a,v=>-v*.25);const [l,r]=core.processChannels([a,b],sr,cfg);
 for(let i=0;i<a.length;i+=137)assert.ok(Math.abs(l[i]*-.25-r[i])<1e-7);
});
test('bypass is exact; room and overhead default off',()=>{
 const a=fixture(),[b]=core.processChannels([a],sr,{...cfg,enabled:false});
 assert.deepEqual(a,b);assert.notEqual(a,b);
 assert.equal(core.suggest([a],sr,'overheads').enabled,false);assert.equal(core.suggest([a],sr,'room').enabled,false);
});
test('gain is bounded and invalid audio/settings are rejected',()=>{
 const a=fixture(),{values,stepSamples}=core.gainCurve([a],sr,cfg);
 assert.equal(stepSamples,96);assert.ok(values.every(v=>v>=Math.pow(10,-18/20)-1e-7&&v<=1));
 assert.throws(()=>core.processChannels([new Float32Array([NaN])],sr,cfg),/finite/);
 assert.throws(()=>core.gainCurve([a],sr,{...cfg,threshold:Infinity}),/finite/);
});
test('opening hit at sample zero survives',()=>{
 const a=fixture(); a[0]=.7; assert.equal(core.processChannels([a],sr,cfg)[0][0],a[0]);
});
test('scheduled trims are sampled in source time, including suffix and first knot',()=>{
 const a=fixture(),curve=core.gainCurve([a],sr,cfg);
 const time=4800/sr,v=ui.segment(curve,sr,time,.04);
 assert.ok(Math.abs(v[0]-curve.values[50])<1e-7);
 assert.ok(Math.abs(v.at(-1)-curve.values[70])<1e-7);
 assert.equal(ui.profile('Batera - tom2'), 'tom');
 assert.equal(ui.profile('Overheads estéreo'), 'overheads');
 assert.equal(ui.sanitizeComp({enabled:true,threshold:-100,ratio:40}).threshold,-60);
 assert.equal(ui.sanitizeComp({enabled:true,threshold:-100,ratio:40}).ratio,20);
});
