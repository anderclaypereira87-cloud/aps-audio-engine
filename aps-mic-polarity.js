/* Compare already-aligned mic tracks. No automatic edits. */
(function(root,factory){
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;else root.APSMicPolarity=api;
})(globalThis,()=>{
 'use strict';
 const sign=t=>t.polarityInverted?-1:1;
 const end=t=>t.start+t.trimOut-t.trimIn;
 function source(t){return {rate:t.buf.sampleRate,origin:t.trimIn-t.start,sign:sign(t),ch:Array.from({length:t.buf.numberOfChannels},(_,i)=>t.buf.getChannelData(i))};}
 function mean(src,t,step){
  const l=Math.round((t+src.origin)*src.rate),r=Math.round((t+step+src.origin)*src.rate),n=Math.max(1,r-l);
  let sum=0;for(const d of src.ch)for(let j=l;j<r;j++)sum+=d[j]||0;
  return src.sign*sum/(n*src.ch.length);
 }
 function analyze(a,b){
  if(!a?.buf||!b?.buf||a===b||a.id&&a.id===b.id)return {status:'invalid'};
  const from=Math.max(a.start,b.start),to=Math.min(end(a),end(b)),span=to-from;
  if(!Number.isFinite(span)||span<.6)return {status:'short'};
  const x=source(a),y=source(b),rate=1600,n=256,count=Math.min(28,Math.floor(span*rate/n)),windows=[];
  const lp=1-Math.exp(-2*Math.PI*245/rate),dc=1-Math.exp(-2*Math.PI*35/rate);
  for(let k=0;k<count;k++){
   const at=from+k*(span-n/rate)/Math.max(1,count-1);
   let u=0,v=0,d=0,e=0,xx=0,yy=0,xy=0;
   for(let i=-48;i<n;i++){
    const t=at+i/rate;u+=lp*((t>=from?mean(x,t,1/rate):0)-u);v+=lp*((t>=from?mean(y,t,1/rate):0)-v);
    d+=dc*(u-d);e+=dc*(v-e);if(i<0)continue;
    const p=u-d,q=v-e;xx+=p*p;yy+=q*q;xy+=p*q;
   }
   windows.push({at,level:Math.min(xx,yy)/n,r:xy/Math.max(1e-12,Math.sqrt(xx*yy))});
  }
  const peak=Math.max(...windows.map(w=>w.level));
  const active=windows.filter(w=>w.level>=Math.max(2.5e-7,peak*.055));
  if(active.length<3)return {status:'weak'};
  const median=active.map(w=>w.r).sort((p,q)=>p-q)[Math.floor(active.length/2)], need=Math.ceil(active.length*.75);
  const status=median<-.58&&active.filter(w=>w.r<-.5).length>=need?'negative':
   median>.58&&active.filter(w=>w.r>.5).length>=need?'positive':'mixed';
  const strong=active.reduce((p,q)=>p.level>q.level?p:q),duration=Math.min(4,span);
  return {status,median,active:active.length,start:Math.max(from,Math.min(to-duration,strong.at-duration*.25)),duration};
 }
 function read(s,c,t){
  const x=(t+s.origin)*s.rate,i=Math.floor(x),d=s.ch[c%s.ch.length],a=d[i]||0,b=d[i+1]||0;
  return s.sign*(a+(b-a)*(x-i));
 }
 function preview(a,b,result,rate,flip){
  if(!Number.isFinite(result?.start)||!Number.isFinite(result?.duration)||result.duration<=0||result.duration>4||
   !Number.isInteger(rate)||rate<8000||rate>192000)throw Error('Trecho inválido.');
  const n=Math.floor(result.duration*rate),fade=Math.round(rate*.012),a0=source(a),b0=source(b);
  const out=[new Float32Array(n),new Float32Array(n)];let e1=0,e2=0,p=0;
  for(let i=0;i<n;i++){
   const t=result.start+i/rate,g=Math.min(1,i/fade,(n-1-i)/fade)*.5;
   for(let c=0;c<2;c++){
    const u=read(a0,c,t),v=read(b0,c,t),d=g*(u+v),f=g*(u-v);
    out[c][i]=flip?f:d;e1+=d*d;e2+=f*f;p=Math.max(p,Math.abs(d),Math.abs(f));
   }
  }
  const matched=Math.min(e1,e2)>Math.max(e1,e2)*.015;
  const gain=Math.min(1,.85/Math.max(p,.85))*(matched?Math.sqrt(Math.min(e1,e2)/(flip?e2:e1)):1);
  for(const c of out)for(let i=0;i<c.length;i++)c[i]*=gain;
  return {channels:out,matched};
 }
 return {analyze,preview};
});
