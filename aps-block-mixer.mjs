/* Portable stereo PCM block mixer. Keep one instance for the entire song. */
const db=x=>10**(x/20), finite=(v,d)=>Number.isFinite(v)?v:d, clamp=(v,a,b)=>Math.min(b,Math.max(a,v));
function biquad(rate,filter){
 const kind=filter.type,f=clamp(finite(filter.hz,90),10,rate*.45),q=clamp(finite(filter.q,.707),.15,8),
  w=2*Math.PI*f/rate,c=Math.cos(w),alpha=Math.sin(w)/(2*q),A=db(clamp(finite(filter.db,0),-12,12)*.5);
 let b0,b1,b2,a0,a1,a2;
 if(kind==='highpass'){b0=(1+c)/2;b1=-(1+c);b2=b0;a0=1+alpha;a1=-2*c;a2=1-alpha;}
 else if(kind==='peak'){b0=1+alpha*A;b1=-2*c;b2=1-alpha*A;a0=1+alpha/A;a1=-2*c;a2=1-alpha/A;}
 else throw Error('Filtro desconhecido: '+kind);
 return {b0:b0/a0,b1:b1/a0,b2:b2/a0,a1:a1/a0,a2:a2/a0,z:[0,0,0,0]};
}
function filters(x,nodes,c){
 for(const n of nodes){
  const k=c*2,y=n.b0*x+n.z[k];
  n.z[k]=n.b1*x-n.a1*y+n.z[k+1];n.z[k+1]=n.b2*x-n.a2*y;x=y;
 }return x;
}
class Channel {
 constructor(rate,params={}){
  this.gain=params.mute===true?0:db(clamp(finite(params.gainDb,0),-60,12));
  this.filters=(params.filters||[]).slice(0,6).map(f=>biquad(rate,f));
  this.comp=params.comp;
  this.gr=0;
  if(this.comp){
   this.threshold=clamp(finite(this.comp.threshold,-20),-60,0);
   this.strength=1-1/clamp(finite(this.comp.ratio,2),1,20);
   this.knee=clamp(finite(this.comp.knee,6),0,30);
   this.attack=Math.exp(-1/(rate*clamp(finite(this.comp.attackMs,20),.1,500)/1000));
   this.release=Math.exp(-1/(rate*clamp(finite(this.comp.releaseMs,140),1,2000)/1000));
  }
 }
 add(input,out){
  if(this.gain===0)return;
  for(let i=0;i<out.length;i+=2){
   const a=filters(i<input.length?input[i]:0,this.filters,0),b=filters(i<input.length?input[i+1]:0,this.filters,1);
   let g=this.gain;
   if(this.comp){
    const x=20*Math.log10(Math.max(1e-9,Math.abs(a),Math.abs(b)))-this.threshold,k=this.knee;
    const over=x<=-k/2?0:x>=k/2?x:(x+k/2)**2/(2*k);
    const target=this.strength*over,coeff=target>this.gr?this.attack:this.release;
    this.gr=target+coeff*(this.gr-target);g*=db(-this.gr);
   }
   out[i]+=a*g;out[i+1]+=b*g;
  }
 }
}
export class BlockMixer {
 constructor(rate,tracks){
  if(!Number.isInteger(rate)||rate<8000||rate>192000||!Array.isArray(tracks)||!tracks.length||tracks.length>64)throw Error('Sessão inválida');
  this.channels=tracks.map(t=>new Channel(rate,t));
 }
 mix(inputs,frames){
  if(inputs.length!==this.channels.length||!Number.isInteger(frames)||frames<1||frames>262144)throw Error('Bloco inválido');
  const out=new Float64Array(frames*2);
  inputs.forEach((samples,i)=>{
   if(!(samples instanceof Float32Array)||samples.length>out.length||samples.length%2)throw Error('PCM estéreo inválido');
   this.channels[i].add(samples,out);
  });
  return Float32Array.from(out);
 }
}
