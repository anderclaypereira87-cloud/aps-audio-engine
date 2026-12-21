/* Finalização da banda: comparação neutra e WAV PCM de 24 bits. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.APSBandFinalizeCore=api;})(globalThis,function(){
 'use strict';
 const clamp=(v,l,h)=>Math.min(h,Math.max(l,v)), lin=d=>10**(d/20);
 const bands=[31,40,50,63,80,100,125,160,200,250,315,400,500,630,800,1000,1250,1600,2000,2500,3150,4000,5000,6300,8000,10000];
 function matchCurve(mix,ref){
   if(![mix,ref].every(a=>Array.isArray(a)&&a.length===bands.length&&a.every(Number.isFinite)))return [];
   const norm=a=>{const m=a.reduce((s,x)=>s+x,0)/a.length;return a.map(x=>x-m)};
   const x=norm(mix),y=norm(ref);
   return [[60,'lowshelf'],[150,'peaking'],[400,'peaking'],[1000,'peaking'],[3000,'peaking'],[9000,'highshelf']].map(([f,type])=>{
     const ids=bands.map((b,i)=>b>=f/1.7&&b<=f*1.7?i:-1).filter(i=>i>=0);
     const g=clamp(ids.reduce((s,i)=>s+y[i]-x[i],0)*.45/ids.length,-3,3);
     return {f,type,q:.9,g:Math.round(g*10)/10};
   }).filter(x=>Math.abs(x.g)>=.5);
 }
 function gains(a,b){
   if(!Number.isFinite(a)||!Number.isFinite(b))return [1,1];
   const quiet=Math.min(a,b);return [lin(quiet-a),lin(quiet-b)];
 }
 function wav24(channels,sr){
   if(!Number.isInteger(sr)||sr<8000||sr>192000||!Array.isArray(channels)||channels.length!==2||!channels[0].length||channels[0].length!==channels[1].length)throw Error('Use áudio estéreo válido.');
   const n=channels[0].length,nbytes=n*6;if(nbytes>0xffffffff-36)throw Error('O WAV excede o limite do formato.');
   const buffer=new ArrayBuffer(44+nbytes),v=new DataView(buffer);
   const str=(i,s)=>{for(let j=0;j<s.length;j++)v.setUint8(i+j,s.charCodeAt(j));};
   str(0,'RIFF');v.setUint32(4,36+nbytes,true);str(8,'WAVE');str(12,'fmt ');v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,2,true);v.setUint32(24,sr,true);v.setUint32(28,sr*6,true);v.setUint16(32,6,true);v.setUint16(34,24,true);str(36,'data');v.setUint32(40,nbytes,true);
   let p=44;for(let i=0;i<n;i++)for(const c of channels){const x=c[i];if(!Number.isFinite(x))throw Error('A mix contém amostras inválidas.');const s=Math.round(clamp(x,-1,1)*(x<0?8388608:8388607));v.setUint8(p++,s&255);v.setUint8(p++,(s>>8)&255);v.setUint8(p++,(s>>16)&255);}
   return buffer;
 }
 return {gains,matchCurve,wav24};
});
