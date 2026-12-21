const test=require('node:test'),assert=require('node:assert/strict');
const {analyze,preview}=require('../aps-mic-polarity.js');
const signal=t=>.2*Math.sin(t*2*Math.PI*92)*Math.exp(-2.5*(t%.21))+.12*Math.sin(t*2*Math.PI*177);
function mic(fn,rate=48000,start=.25,trimIn=.1){
 const length=rate*3,x=Float32Array.from({length},(_,i)=>fn(i/rate-trimIn+start));
 return {start,trimIn,trimOut:3,buf:{numberOfChannels:1,duration:3,sampleRate:rate,getChannelData:()=>x}};
}
test('suggests inversion only for consistent low-band cancellation across windows',()=>{
 const a=mic(signal),b=mic(t=>-.8*signal(t),44100,.4,.2),r=analyze(a,b);
 assert.equal(r.status,'negative');assert.ok(r.active>=3&&r.median<-.98);
 assert.ok(r.start>=.4&&r.start+r.duration<=3.16);
 b.polarityInverted=true;assert.equal(analyze(a,b).status,'positive');
});
test('silence, unrelated sound, nonoverlap and same track do not suggest inversion',()=>{
 const a=mic(signal);
 assert.equal(analyze(a,mic(()=>0)).status,'weak');
 assert.equal(analyze(a,mic(t=>.25*Math.sin(2*Math.PI*134*t))).status,'mixed');
 assert.equal(analyze(a,mic(signal,48000,10)).status,'short');
 assert.equal(analyze(a,a).status,'invalid');
});
test('preview matches approximate energy without boosting or changing media',()=>{
 const a=mic(signal),b=mic(t=>-.6*signal(t)+.09*Math.sin(2*Math.PI*384*t));
 const r=analyze(a,b),before=preview(a,b,r,44100,false),after=preview(a,b,r,44100,true);
 assert.ok(before.matched&&after.matched);
 const energy=x=>x.reduce((s,v)=>s+v*v,0);
 assert.ok(Math.abs(energy(before.channels[0])/energy(after.channels[0])-1)<.0001);
 assert.equal(a.polarityInverted,undefined);assert.equal(b.polarityInverted,undefined);
 assert.ok(after.channels[0].every(x=>Math.abs(x)<=.85));
});
test('near-total cancellation is not hidden by pushing almost silent audio up',()=>{
 const a=mic(signal),b=mic(t=>-signal(t));
 const r=analyze(a,b);assert.equal(r.status,'negative');
 const dry=preview(a,b,r,48000,false),flip=preview(a,b,r,48000,true);
 assert.equal(dry.matched,false);assert.equal(flip.matched,false);
 assert.ok(dry.channels[0].every(x=>Math.abs(x)<.000001));
 assert.ok(flip.channels[0].some(x=>Math.abs(x)>.2));
});
