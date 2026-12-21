/* Bounded, time-distributed analysis. Audio is read only. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.APSSectionAnalysis=api;})(globalThis,function(){
 'use strict';
 const clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
 const db=x=>10*Math.log10(Math.max(1e-16,x));
 function validate(ch,sr){
   if(!Array.isArray(ch)||!ch.length||ch.length>2||ch.some(c=>!c||c.length!==ch[0].length)||!Number.isFinite(sr)||sr<1000)throw Error('Pista inválida para análise.');
 }
 function plan(ch,sr,{maxSeconds=30,sections=6}={}){
   validate(ch,sr);
   const n=ch[0].length, step=Math.max(1,Math.round(sr*.5)), bands=new Float32Array(Math.ceil(n/step));
   for(let s=0,b=0;s<n;s+=step,b++){
     let sum=0,cnt=0;const end=Math.min(n,s+step);
     for(const c of ch)for(let i=s;i<end;i+=17){const v=Number.isFinite(c[i])?c[i]:0;sum+=v*v;cnt++;}
     bands[b]=sum/Math.max(1,cnt);
   }
   const peak=bands.reduce((m,x)=>Math.max(m,x),0), gate=Math.max(1e-10,peak*10**(-3.5));
   const activity={stepSeconds:step/sr,duration:n/sr,values:Uint8Array.from(bands,e=>e>=gate?1:0)};
   const max=Math.max(1,Math.min(n,Math.floor(clamp(maxSeconds||30,1,45)*sr)));
   if(n===0||peak<1e-10)return {windows:[],sampledSeconds:0,activity};
   if(n<=max)return {windows:[{start:0,end:n}],sampledSeconds:n/sr,activity};
   const count=Math.floor(clamp(sections||6,2,10)), look=Math.floor(max/count), windows=[];
   for(let part=0;part<count;part++){
     const lo=Math.floor(n*part/count),hi=Math.floor(n*(part+1)/count),len=Math.max(1,Math.min(look,hi-lo));
     const cand=[];
     for(let j=Math.floor(lo/step);j<Math.ceil(hi/step);j++){
       if(!activity.values[j])continue;
       const center=(j+.5)*step, start=clamp(Math.round(center-len*.5),lo,hi-len);
       cand.push({j,start,level:db(bands[j]),distance:Math.abs(center-(lo+hi)*.5)});
     }
     if(!cand.length)continue;
     const levels=cand.map(c=>c.level).sort((a,b)=>a-b),median=levels[Math.floor((levels.length-1)*.5)];
     cand.sort((a,b)=>Math.abs(a.level-median)-Math.abs(b.level-median)||a.distance-b.distance);
     windows.push({start:cand[0].start,end:cand[0].start+len});
   }
   return {windows,sampledSeconds:windows.reduce((a,b)=>a+b.end-b.start,0)/sr,activity};
 }
 function overlapSeconds(a,aStart,b,bStart){
   if(!a?.values||!b?.values||a.stepSeconds<=0||b.stepSeconds<=0)return Infinity; // no evidence; caller decides
   const start=Math.max(aStart,bStart),end=Math.min(aStart+a.duration,bStart+b.duration);
   if(end<=start)return 0;
   let i=Math.floor((start-aStart)/a.stepSeconds),j=Math.floor((start-bStart)/b.stepSeconds),p=start,t=0;
   while(p<end&&i<a.values.length&&j<b.values.length){
     const aa=aStart+(i+1)*a.stepSeconds,bb=bStart+(j+1)*b.stepSeconds;
     const q=Math.min(aa,bb,end);
     if(a.values[i]&&b.values[j])t+=Math.max(0,q-p);
     if(aa<=q+1e-8)i++;if(bb<=q+1e-8)j++;
     if(q<=p&&aa>q+1e-8&&bb>q+1e-8)break;
     p=q;
   }
   return t;
 }
 return {plan,overlapSeconds};
});
