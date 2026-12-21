const test=require('node:test'),assert=require('node:assert/strict'),S=require('../aps-section-analysis.js');
const sr=8000;
function signal(length,pieces){
 const x=new Float32Array(length*sr);
 for(const [start,stop,amplitude,hz] of pieces)for(let i=start*sr;i<stop*sr;i++)x[i]=amplitude*Math.sin(2*Math.PI*hz*i/sr);
 return x;
}
test('listens to quiet beginning, dense middle and later part rather than only strongest 30 s',()=>{
 const x=signal(90,[[1,14,.06,180],[26,44,.52,800],[68,89,.11,3000]]);
 const r=S.plan([x],sr);
 const covered=(a,b)=>r.windows.some(w=>w.end>a*sr&&w.start<b*sr);
 assert.ok(covered(1,14));assert.ok(covered(26,44));assert.ok(covered(68,89));
 assert.ok(r.sampledSeconds<=30);assert.ok(r.windows.length<=6);
 const ranges=r.windows.map(w=>[+(w.start/sr).toFixed(1),+(w.end/sr).toFixed(1)]);
 console.log('Janela em segundos:',JSON.stringify(ranges));
 assert.deepEqual(S.plan([x],sr).windows,r.windows);
});
test('silence is not selected and padding cannot create false overlap',()=>{
 const a=signal(90,[[30,42,.06,200],[70,80,.3,350]]);
 const {windows,activity}=S.plan([a],sr);
 assert.ok(windows.every(w=>w.start>=25*sr));
 assert.equal(S.overlapSeconds(activity,0,S.plan([signal(90,[[0,17,.15,200]])],sr).activity,0),0);
 assert.equal(S.plan([new Float32Array(8*sr)],sr).windows.length,0);
});
test('time overlap respects track offsets, clip boundaries and subsecond activity',()=>{
 const x=signal(5,[[.5,1.5,.2,70]]),y=signal(4,[[.5,1.5,.2,70]]);
 const a=S.plan([x],sr).activity, b=S.plan([y],sr).activity;
 assert.ok(Math.abs(S.overlapSeconds(a,4.25,b,4.75)-.5)<1e-8);
 assert.equal(S.overlapSeconds(a,0,b,10),0);
});
test('short song is included fully; antiphase stereo is detected as active',()=>{
 const a=signal(8,[[0,8,.1,120]]);
 const b=Float32Array.from(a,v=>-v);
 const r=S.plan([a,b],sr);
 assert.deepEqual(r.windows,[{start:0,end:8*sr}]);assert.equal(r.sampledSeconds,8);
 assert.ok([...r.activity.values].every(x=>x===1));
});
test('a loud one-off does not override the entire analysis; sections do not cross boundaries',()=>{
 const a=signal(90,[[0,44,.05,100],[44,45,.99,1400],[45,90,.08,300]]);
 const r=S.plan([a],sr);
 assert.equal(r.windows.length,6);
 for(const [i,w] of r.windows.entries()){assert.ok(w.start>=i*15*sr&&w.end<=(i+1)*15*sr);assert.equal(w.end-w.start,5*sr);}
});
