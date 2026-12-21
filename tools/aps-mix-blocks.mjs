/* Local runner. Usage: node tools/aps-mix-blocks.mjs manifest.json mix.f32 [frames] */
import fs from 'node:fs/promises';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {BlockMixer} from '../aps-block-mixer.mjs';
const [manifest,output,blockText='16384']=process.argv.slice(2);
if(!manifest||!output)throw Error('Informe um manifesto e um destino novo.');
const settings=JSON.parse(await fs.readFile(manifest,'utf8')),rate=settings.sampleRate,tracks=settings.tracks,frames=settings.frames,block=Number(blockText);
if(!Number.isSafeInteger(frames)||frames<1||frames>rate*3600||
 !Number.isInteger(block)||block<128||block>262144)throw Error('Duração ou tamanho de bloco inválido.');
const graph=new BlockMixer(rate,tracks);
class Reader {
 constructor(file){
  this.read=0;this.tail=Buffer.alloc(0);this.stderr='';
  // The subprocess is naturally backpressured by its pipe. Continuous decoding preserves
  // the resampler's phase and the codec's timing across all application blocks.
  this.p=spawn('ffmpeg',['-v','error','-nostdin','-threads','1','-i',file,'-map','0:a:0','-vn','-ac','2','-ar',String(rate),'-c:a','pcm_f32le','-f','f32le','pipe:1'],{stdio:['ignore','pipe','pipe']});
  this.p.stderr.on('data',c=>{this.stderr=(this.stderr+c.toString()).slice(-4096);});
  this.done=once(this.p,'close');this.done.catch(()=>{});
  this.it=this.p.stdout[Symbol.asyncIterator]();
 }
 async pull(framesToRead){
  const size=framesToRead*8,buf=Buffer.alloc(size);let pos=0;
  while(pos<size){
   if(!this.tail.length){const n=await this.it.next();if(n.done){const [code]=await this.done;if(code!==0)throw Error(this.stderr||'Falha na decodificação');break;}this.tail=n.value;}
   const n=Math.min(this.tail.length,size-pos);this.tail.copy(buf,pos,0,n);pos+=n;this.tail=this.tail.subarray(n);
  }
  if(pos%8)throw Error('A decodificação terminou com um quadro PCM incompleto.');
  this.read+=pos/8;
  const data=new Float32Array(pos/4);
  for(let i=0;i<data.length;i++)data[i]=buf.readFloatLE(i*4);
  return data;
 }
 async finish(){
  this.tail=Buffer.alloc(0);
  // Consume any codec padding and wait for success, so exit errors are not hidden.
  for(let n=await this.it.next();!n.done;n=await this.it.next()){}
  const [code]=await this.done;if(code!==0)throw Error(this.stderr||'Falha na decodificação');
 }
}
const dir=path.dirname(path.resolve(manifest));
const files=tracks.map(t=>{if(typeof t.file!=='string'||!t.file)throw Error('Pista sem caminho');return path.resolve(dir,t.file);});
const handle=await fs.open(output,'wx',0o600);
const readers=[];let ok=false,peakRss=0,peak=0;const started=Date.now();
try{
 for(const f of files)readers.push(new Reader(f));
 for(let offset=0;offset<frames;offset+=block){
  const size=Math.min(block,frames-offset),buffers=await Promise.all(readers.map(r=>r.pull(size))),mix=graph.mix(buffers,size),out=Buffer.allocUnsafe(size*8);
  for(let i=0;i<mix.length;i++){if(!Number.isFinite(mix[i]))throw Error('Amostra inválida');peak=Math.max(peak,Math.abs(mix[i]));out.writeFloatLE(mix[i],i*4);}
  let written=0;while(written<out.length){const r=await handle.write(out,written,out.length-written);if(r.bytesWritten<=0)throw Error('Não consegui escrever o áudio');written+=r.bytesWritten;}
  peakRss=Math.max(peakRss,process.memoryUsage().rss);
 }
 await Promise.all(readers.map(r=>r.finish()));ok=true;
 console.log(JSON.stringify({frames,sampleRate:rate,tracks:tracks.length,blockFrames:block,seconds:frames/rate,nodeRssMiB:Math.round(peakRss/1048576),secondsElapsed:(Date.now()-started)/1000,peak,shortInputs:readers.flatMap((r,i)=>r.read<frames?[{index:i,missing:frames-r.read}]:[])}));
}finally{
 for(const r of readers)if(r.p.exitCode===null)r.p.kill();
 await handle.close();
 if(!ok)await fs.unlink(output);
}
