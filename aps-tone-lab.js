// APS Tone Lab — original DSP voices; not hardware captures or neural models.
(function(root,factory){
 const api=factory(); if(typeof module==='object'&&module.exports)module.exports=api; else root.APSToneLab=api;
})(globalThis,()=>{
 'use strict';
 // Each profile sets pre-HP, pre shelf, drive, asymmetry, post mids, cabinet LP and trim.
 const profiles=Object.freeze({
  bassRound:['Baixo · grave redondo',25,2.3,1.55,.9,720,1.5,5600,-1],
  bassEdge:['Baixo · definido com presença',33,-1,2.6,1.4,1250,2,7400,-2],
  guitarGlass:['Guitarra · limpo brilhante',70,-2,1.45,.55,1850,2.7,6600,-1],
  guitarCrunch:['Guitarra · drive encorpado',95,-4,4.15,1.55,1450,3,4750,-4],
  keysGlow:['Teclas · calor leve',28,0,1.35,.45,950,.8,12000,-.5],
  drumTape:['Bateria · corpo de fita',22,-.8,1.8,.65,2300,1.1,13000,-1.5]
 });
 const db=x=>10**(x/20);
 const sanitize=v=>typeof v==='string'&&Object.hasOwn(profiles,v)?v:'';
 const curves=new Map();
 function curve(id){
  if(curves.has(id))return curves.get(id);
  const [, , ,positive,asymmetry]=profiles[id],negative=Math.max(1.01,positive-asymmetry*.46);
  // Same small-signal slope on both halves: smooth saturation without a jump at zero.
  const a=new Float32Array(4097);
  for(let i=0;i<a.length;i++){
   const x=(i-2048)/2048,d=x<0?negative:positive;
   a[i]=Math.tanh(d*x)/d;
  }
  curves.set(id,a);return a;
 }
 function append(audio,make,link,value){
  const id=sanitize(value);
  if(!id)return false;
  const [,hp,bass,, ,mid,mids,lp,trim]=profiles[id];
  const filter=(type,hz,gain=0,Q=.707)=>{
   const n=make('createBiquadFilter');n.type=type;n.frequency.value=Math.min(hz,audio.sampleRate*.45);
   n.gain.value=gain;n.Q.value=Q;link(n);
  };
  filter('highpass',hp);
  if(bass)filter('lowshelf',165,bass);
  const clip=make('createWaveShaper');clip.curve=curve(id);clip.oversample='4x';link(clip);
  filter('peaking',mid,mids,.85);
  filter('lowpass',lp);
  const out=make('createGain');out.gain.value=db(trim);link(out);
  return true;
 }
 return {names:Object.freeze(Object.fromEntries(Object.entries(profiles).map(([k,[label]])=>[k,label]))),sanitize,append};
});
