/* Bounded stereo loudness meter with K-weighting and overlapping gated windows. */
const L=e=>-0.691+10*Math.log10(e), amp=d=>10**(d/20);
function kShelf(fs){
 const g=3.999843853973347,q=.7071752369554196,f=1681.974450955533,k=Math.tan(Math.PI*f/fs),vh=amp(g),vb=vh**.4996667741545416,a=1+k/q+k*k;
 return [(vh+vb*k/q+k*k)/a,2*(k*k-vh)/a,(vh-vb*k/q+k*k)/a,2*(k*k-1)/a,(1-k/q+k*k)/a];
}
function kHigh(fs){
 const q=.5003270373238773,f=38.13547087602444,k=Math.tan(Math.PI*f/fs),a=1+k/q+k*k;
 return [1,-2,1,2*(k*k-1)/a,(1-k/q+k*k)/a];
}
const stage=c=>{
 let d1=0,d2=0;
 return x=>{const y=c[0]*x+d1;d1=c[1]*x-c[3]*y+d2;d2=c[2]*x-c[4]*y;return y;};
};
export class StreamMeter{
 constructor(rate){
  if(![44100,48000].includes(rate))throw Error('Taxa de master inválida.');
  this.hop=rate/10;this.energy=0;this.n=0;this.buckets=[];this.windows=[];this.peak=0;
  this.s1=[stage(kShelf(rate)),stage(kShelf(rate))];this.s2=[stage(kHigh(rate)),stage(kHigh(rate))];
  this.h=[new Float64Array(3),new Float64Array(3)];this.total=0;
 }
 interp(c,x){
  const p=this.h[c],p0=p[0],p1=p[1],p2=p[2],p3=x;
  this.peak=Math.max(this.peak,Math.abs(x));
  if(this.total){const a=.5*(-p0+p2),b=.5*(2*p0-5*p1+4*p2-p3),d=.5*(-p0+3*p1-3*p2+p3);
   for(let k=1;k<=3;k++){const t=k*.25;this.peak=Math.max(this.peak,Math.abs(p1+t*(a+t*(b+t*d))));}}
  p[0]=p1;p[1]=p2;p[2]=p3;
 }
 push(buffer){
  for(let i=0;i<buffer.length;i+=2){
   for(let c=0;c<2;c++){const x=buffer[i+c],y=this.s2[c](this.s1[c](x));this.energy+=y*y;this.interp(c,x);}
   this.total++;
   if(++this.n===this.hop){
    this.buckets.push(this.energy/this.hop);this.energy=0;this.n=0;
    if(this.buckets.length===4){this.windows.push(this.buckets.reduce((s,x)=>s+x,0)*.25);this.buckets.shift();}
   }
  }
 }
 finish(){this.interp(0,0);this.interp(1,0);}
 loudness(gain=1){
  const energies=this.windows.map(e=>e*gain*gain).filter(e=>L(e)>-70);
  if(!energies.length)return -Infinity;
  const rel=L(energies.reduce((s,x)=>s+x,0)/energies.length)-10, gated=energies.filter(e=>L(e)>rel);
  return L(gated.reduce((s,x)=>s+x,0)/gated.length);
 }
}
export function chooseLevel(meter,target){
 const before=meter.loudness();
 if(!Number.isFinite(before))throw Error('O áudio está silencioso ou curto demais para medir a master.');
 // Keep a guard band. Cubic interpolation estimates peaks but is not a
 // certified true-peak meter. One gain preserves dynamics and block continuity.
 const peakGain=meter.peak?amp(-2)/meter.peak:1;
 const requested=amp(Math.min(18,target-before));
 const gain=Math.min(peakGain,requested);
 return {gain,before,after:meter.loudness(gain),peakDb:20*Math.log10(meter.peak*gain),limited:gain<requested};
}
