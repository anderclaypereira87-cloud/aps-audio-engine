/* Memory planning and sample-accurate coordinates for aligned imports. */
(function(root,factory){
 const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.APSExcerptCore=api;
})(globalThis,()=>{
 'use strict';
 const MiB=1048576;
 function bounds(start,duration,rate,length){
  if(!Number.isFinite(start)||start<0||!Number.isFinite(duration)||duration<1||duration>180||
   !Number.isInteger(rate)||rate<8000||rate>192000||!Number.isInteger(length)||length<1)throw Error('Use um trecho de 1 a 180 segundos.');
  const from=Math.round(start*rate),to=from+Math.round(duration*rate);
  if(from>=length||to-length>Math.ceil(rate*.015))throw Error('O trecho não cabe em todas as pistas. Escolha um intervalo mais curto.');
  return {from,length:to-from,available:Math.min(to,length)-from};
 }
 function budget(sources,duration,available){
  if(!sources.length||!Number.isFinite(duration)||duration<1||duration>180||!Number.isFinite(available))throw Error('Escolha as pistas e um trecho de 1 a 180 segundos.');
  let bytes=0,bytesPerSecond=0,largestDecode=0;
  for(const s of sources){
   if(![1,2].includes(s.channels)||!Number.isInteger(s.rate)||s.rate<8000||s.rate>192000)throw Error('Use arquivos mono ou estéreo com taxa de áudio válida.');
   const bps=s.rate*s.channels*4;
   bytes+=Math.round(duration*s.rate)*s.channels*4;
   bytesPerSecond+=bps;
   if(s.compressed)largestDecode=Math.max(largestDecode,Math.ceil(s.sourceSeconds*s.rate)*s.channels*4);
  }
  // Account for buffers of every excerpt plus one compressed decode and reserve room
  // for browser audio graph/analysis. AudioBuffer size is not a process memory promise.
  const reserved=Math.max(16*MiB,Math.floor(Math.max(0,available)*.16));
  const maxSeconds=Math.min(180,Math.max(0,Math.floor((available-reserved-largestDecode)/bytesPerSecond)));
  return {bytes,largestDecode,reserved,maxSeconds,ok:bytes+largestDecode+reserved<=available};
 }
 function stemHint(name){
  const key=String(name).toLowerCase().match(/[_ -](bass|kick|snare|hat|toms?|keys|piano|wind|other|lead)(?:_mixed)?\.[^.]+$/)?.[1];
  const guesses={bass:['bass','bass'],kick:['kick','kick'],snare:['snare','snare'],hat:['hat','hat'],tom:['tom','tom'],toms:['tom','tom'],keys:['piano','keys'],piano:['piano','keys'],wind:['flat','horn'],other:['flat','other'],lead:['flat','other']};
  return guesses[key]||null;
 }
 return {bounds,budget,stemHint};
});
