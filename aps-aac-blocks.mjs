/* Incremental AAC/MP4 input. Used only when this browser has a native decoder. */
import {Input,BlobSource,MP4,AudioSampleSink} from './vendor/mediabunny/aps-aac.mjs?v=1';
export async function openAac(file){
 const input=new Input({source:new BlobSource(file,{maxCacheSize:512*1024}),formats:[MP4]});
 try{
  const track=await input.getPrimaryAudioTrack();
  if(!track||await track.getCodec()!=='aac')throw Error('Este modo aceita M4A com áudio AAC ou WAV PCM.');
  const [rate,channels,support]=await Promise.all([track.getSampleRate(),track.getNumberOfChannels(),track.canDecode()]);
  if(!support)throw Error('Este navegador não decodifica AAC neste modo. Use WAV PCM.');
  if(![44100,48000].includes(rate)||![1,2].includes(channels))throw Error('Use AAC estéreo ou mono com 44,1 ou 48 kHz.');
  const end=await track.getDurationFromMetadata()??await track.computeDuration();
  const frames=Math.round(end*rate);if(!Number.isSafeInteger(frames)||frames<1)throw Error('O M4A não informou uma duração válida.');
  const first=await track.getFirstTimestamp();if(Number.isFinite(first)&&Math.abs(first)>.15)throw Error('O M4A tem deslocamento de origem. Exporte desde o mesmo ponto em WAV.');
  return {rate,frames,open:()=>createAacReader(new AudioSampleSink(track).samples(),rate,channels,frames),close:()=>input.dispose()};
 }catch(e){input.dispose();throw e;}
}
export function createAacReader(iterator,rate,channels,length){
 let nextFrame=0,current=null,done=false;
 async function next(){
  const item=await iterator.next();if(item.done){done=true;return null;}
  const s=item.value;
  try{
   if(s.sampleRate!==rate||s.numberOfChannels!==channels||!Number.isFinite(s.timestamp))throw Error('A taxa, canais ou tempo do AAC mudou.');
   const start=Math.round(s.timestamp*rate),frames=s.numberOfFrames;
   if(!Number.isSafeInteger(frames)||frames<1||frames>8192)throw Error('Bloco AAC inválido.');
   const data=new Float32Array(frames*channels);s.copyTo(data,{format:'f32',planeIndex:0});return {start,frames,data};
  }finally{s.close();}
 }
 return {
  async read(from,frames){
   if(from!==nextFrame)throw Error('A leitura AAC precisa seguir a ordem da música.');
   nextFrame+=frames;
   const n=Math.max(0,Math.min(frames,length-from)),out=new Float32Array(n*2);
   let at=from,until=from+n;
   while(at<until){
    if(!current&&!done)current=await next();
    if(!current){
     if(length-at>4096)throw Error('O áudio terminou antes da duração indicada pelo arquivo.');
     break;
    }
    const end=current.start+current.frames;
    if(end<=at){current=null;continue;}
    if(at<current.start){
     const gap=current.start-at;
     if(gap>2048)throw Error('O AAC tem uma lacuna de tempo. Exporte a pista alinhada em WAV.');
     at=Math.min(until,current.start);continue;
    }
    const stop=Math.min(until,end);
    for(let j=at;j<stop;j++){
     const k=(j-current.start)*channels,pos=(j-from)*2;
     const l=current.data[k],r=current.data[k+channels-1];out[pos]=l;out[pos+1]=r;
    }
    at=stop;if(end<=at)current=null;
   }
   return out;
  },
  async close(){current=null;try{await iterator.return?.();}catch{}}
 };
}
