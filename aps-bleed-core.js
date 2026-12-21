/* APS linked downward expander. Attenuates bleed between events; does not separate sources. */
(function(root,factory){'use strict';const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.APSBleedCore=api;})(globalThis,function(){'use strict';
const BASE={enabled:true,threshold:-36,ratio:2.2,range:12,attack:1,hold:45,release:125,sidechainHP:35,sidechainLP:5200};
const PRESETS={kick:{threshold:-32,ratio:2.5,range:15,hold:50,release:110,sidechainHP:30,sidechainLP:300},snare:{threshold:-34,ratio:2.4,range:13,hold:48,release:140,sidechainHP:100,sidechainLP:4500},tom:{threshold:-35,ratio:2.3,range:14,hold:65,release:195,sidechainHP:55,sidechainLP:2400},close:{},vocal:{threshold:-44,ratio:1.55,range:7,attack:1.5,hold:60,release:175,sidechainHP:105,sidechainLP:6500},bass:{threshold:-46,ratio:1.45,range:6,attack:1.4,hold:64,release:190,sidechainHP:24,sidechainLP:1400},overheads:{enabled:false,range:5,ratio:1.35,hold:90,release:210,sidechainHP:55,sidechainLP:0},room:{enabled:false,range:5,ratio:1.35,hold:100,release:240,sidechainHP:35,sidechainLP:0}};
const clip=(x,a,b)=>Math.min(b,Math.max(a,x));
const db=x=>20*Math.log10(Math.max(1e-9,x));
function validate(ch,sr){
 if(!Number.isFinite(sr)||sr<1000||sr>384000)throw new RangeError('Taxa de amostragem inválida.');
 if(!Array.isArray(ch)||ch.length<1||ch.length>2||ch.some(x=>Object.prototype.toString.call(x)!=='[object Float32Array]'||x.length!==ch[0].length))throw new TypeError('Use canais mono ou estéreo alinhados.');
 for(const lane of ch)for(let i=0;i<lane.length;i++)if(!Number.isFinite(lane[i]))throw new RangeError('Invalid non-finite sample.');
}
function settings(cfg,sr){
 if(cfg!=null&&(typeof cfg!=='object'||Array.isArray(cfg)))throw new TypeError('Ajustes de limpeza inválidos.');
 const x={...BASE,...cfg}, n=(k,a,b)=>{if(!Number.isFinite(x[k]))throw new RangeError('Non-finite expander setting: '+k);return clip(x[k],a,b);};
 if(typeof x.enabled!=='boolean')throw new TypeError('Ajuste de ativação inválido.');
 const hp=n('sidechainHP',0,sr*.45),lp=n('sidechainLP',0,sr*.48);
 if(hp&&lp&&hp>=lp)throw new RangeError('O passa-altas do detector deve ficar abaixo do passa-baixas.');
 return {enabled:x.enabled,threshold:n('threshold',-90,0),ratio:n('ratio',1,12),range:n('range',0,60),attack:n('attack',.15,40),hold:n('hold',0,600),release:n('release',8,2000),sidechainHP:hp,sidechainLP:lp};
}
function detector(ch,sr,hp,lp){
 const h=new Float64Array(ch.length),l=new Float64Array(ch.length),a=1-Math.exp(-2*Math.PI*hp/sr),b=1-Math.exp(-2*Math.PI*lp/sr);
 return i=>{let peak=0;for(let c=0;c<ch.length;c++){let x=ch[c][i];if(hp){h[c]+=a*(x-h[c]);x-=h[c];}if(lp){l[c]+=b*(x-l[c]);x=l[c];}peak=Math.max(peak,Math.abs(x));}return peak;};
}
function gainCurve(ch,sr,cfg){
 validate(ch,sr);const x=settings(cfg,sr),n=ch[0].length,stepSamples=Math.max(1,Math.round(sr*.002));
 const values=new Float32Array(Math.max(2,1+Math.ceil((n-1)/stepSamples)));
 if(!x.enabled||x.ratio===1||x.range===0||!n){values.fill(1);return {values,stepSamples};}
 const look=Math.min(n-1,Math.round(sr*Math.min(6,1.5+x.attack*2)/1000));
 const read=detector(ch,sr,x.sidechainHP,x.sidechainLP),holdSize=Math.round(sr*x.hold/1000),open=Math.exp(-2.302585/(sr*x.attack/1000)),close=Math.exp(-2.302585/(sr*x.release/1000)),envDecay=Math.exp(-1/(sr*.004));
 const thresh=Math.pow(10,x.threshold*.05);
 let env=0,gain=-x.range,hold=0;
 for(let i=0;i<look;i++)env=Math.max(read(i),env*envDecay);
 for(let i=0;i<n;i++){
  env=Math.max(i+look<n?read(i+look):0,env*envDecay);
  let want=0;
  if(env>=thresh)hold=holdSize;else if(hold>0)hold--;else want=Math.max(-x.range,(x.ratio-1)*(db(env)-x.threshold));
  const smooth=want>gain?open:close;gain=i===0?want:want+(gain-want)*smooth;
  if(i%stepSamples===0)values[i/stepSamples]=Math.pow(10,gain*.05);
 }
 if((n-1)%stepSamples!==0||n===1)values[values.length-1]=Math.pow(10,gain*.05);
 return {values,stepSamples};
}
function processChannels(ch,sr,cfg){
 const {values,stepSamples}=gainCurve(ch,sr,cfg),out=ch.map(v=>new Float32Array(v.length));
 for(let i=0;i<out[0].length;i++){
  const p=Math.floor(i/stepSamples),f=(i%stepSamples)/stepSamples,a=values[p],b=values[p+1]??a,g=a+(b-a)*f;
  for(let c=0;c<ch.length;c++)out[c][i]=ch[c][i]*g;
 }
 return out;
}
function suggest(ch,sr,profile='close'){
 validate(ch,sr);const q=String(profile).toLowerCase(),preset=Object.hasOwn(PRESETS,q)?PRESETS[q]:PRESETS.close,x=settings({...BASE,...preset},sr);
 if(!x.enabled||!ch[0].length)return {...x,enabled:false};
 const n=ch[0].length,span=Math.max(1,Math.round(sr*.02)),hop=Math.max(span,Math.floor((n-span)/1024)),levels=[];
 for(let start=0;start<n&&levels.length<1025;start+=hop){
  const read=detector(ch,sr,x.sidechainHP,x.sidechainLP),end=Math.min(start+span,n),from=Math.max(0,start-Math.round(sr*.01));
  let total=0;for(let i=from;i<end;i++){const v=read(i);if(i>=start)total+=v*v;}
  levels.push(db(Math.sqrt(total/Math.max(1,end-start))));
 }
 levels.sort((a,b)=>a-b);const at=p=>levels[Math.floor((levels.length-1)*p)];
 const floor=at(.35),ref=at(.95);if(ref<-68||ref-floor<10)return {...x,enabled:false};
 return {...x,threshold:Math.round(clip(Math.min(floor+6,ref-14),-66,-14)*10)/10};
}
return {processChannels,suggest,gainCurve};
});
