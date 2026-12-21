/* Portable PCM I/O for the APS full-song renderer. Only uncompressed WAV. */
export function wavHeader(frames,rate){
 if(!Number.isSafeInteger(frames)||frames<1||frames*6>0xffffffff-36||![44100,48000].includes(rate))throw Error('Tamanho ou taxa de WAV inválido.');
 const h=new ArrayBuffer(44),d=new DataView(h),tag=(i,t)=>[...t].forEach((c,k)=>d.setUint8(i+k,c.charCodeAt(0)));
 tag(0,'RIFF');d.setUint32(4,36+frames*6,true);tag(8,'WAVE');tag(12,'fmt ');d.setUint32(16,16,true);
 d.setUint16(20,1,true);d.setUint16(22,2,true);d.setUint32(24,rate,true);d.setUint32(28,rate*6,true);
 d.setUint16(32,6,true);d.setUint16(34,24,true);tag(36,'data');d.setUint32(40,frames*6,true);
 return new Uint8Array(h);
}
export function pcm24(samples,gain){
 const out=new Uint8Array(samples.length*3);
 for(let i=0;i<samples.length;i++){
  const y=samples[i]*gain;if(!Number.isFinite(y))throw Error('A amostra ficou inválida.');
  const v=Math.max(-1,Math.min(1,y)),n=Math.round(v*(v<0?8388608:8388607));out[i*3]=n;out[i*3+1]=n>>8;out[i*3+2]=n>>16;
 }return out;
}
export function checkInput(p,size){
 if(p.kind!=='wav'||p.aiff||p.be||p.float||![16,24].includes(p.bits)||![44100,48000].includes(p.sr)||
    ![1,2].includes(p.ch)||p.align!==p.ch*p.bits/8||!Number.isSafeInteger(p.frames)||p.frames<=0||
    !Number.isSafeInteger(p.start)||p.start<0||p.start+p.frames*p.align>size)throw Error('Use WAV PCM de 16 ou 24 bits, mono ou estéreo, a 44,1 ou 48 kHz.');
}
export function decodeStereo(data,p){
 const d=new DataView(data),n=d.byteLength/p.align;if(!Number.isInteger(n))throw Error('Bloco WAV incompleto.');
 const out=new Float32Array(n*2),word=p.bits/8;
 function sample(i){
  if(word===2)return d.getInt16(i,true)/32768;
  let x=d.getUint8(i)|d.getUint8(i+1)<<8|d.getUint8(i+2)<<16;
  if(x&0x800000)x-=0x1000000;return x/8388608;
 }
 for(let i=0;i<n;i++){const j=i*p.align,l=sample(j);out[i*2]=l;out[i*2+1]=p.ch===1?l:sample(j+word);}
 return out;
}
export async function readWaveBlock(file,p,from,frames){
 const n=Math.min(frames,Math.max(0,p.frames-from)),at=p.start+from*p.align;
 if(!n)return new Float32Array(0);
 const v=await file.slice(at,at+n*p.align).arrayBuffer();
 if(v.byteLength!==n*p.align)throw Error('Não foi possível ler o bloco inteiro.');
 return decodeStereo(v,p);
}
