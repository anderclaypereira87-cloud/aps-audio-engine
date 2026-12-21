import './aps-audio-big.js?v=excerpt1';
import {BlockMixer} from './aps-block-mixer.mjs?v=2';
import {channelSettings} from './aps-full-mix-presets.mjs?v=1';
import {StreamMeter,chooseLevel} from './aps-stream-master.mjs?v=1';
import {wavHeader,pcm24,checkInput,readWaveBlock} from './aps-wav-blocks.mjs?v=1';

const blockFrames=16384, limitSec=600, blobLimit=96*1048576, gainLimit=10**(-2/20);
let running=false,cancel=false, result=null;
const tell=(kind,extra={})=>postMessage({kind,...extra});
const remove=async(dir,name)=>{try{await dir.removeEntry(name);}catch{}};
const checkCancel=()=>{if(cancel)throw new DOMException('Mix cancelada.','AbortError');};
const label=async(handle)=>{const file=await handle.getFile();return new File([file],'APS-Mix-Integral.wav',{type:'audio/wav',lastModified:file.lastModified});};
function writeAll(handle,bytes,at){
 let pos=0;while(pos<bytes.byteLength){const n=handle.write(bytes.subarray(pos),{at:at+pos});if(!n)throw Error('O navegador não conseguiu gravar a mix no aparelho.');pos+=n;}
}
async function run(files,options){
 if(running)return;
 running=true;cancel=false;
 let dir,sink,outName,success=false;const inputs=[];
 try{
  if(!Array.isArray(files)||files.length<2||files.length>16||!files.every(f=>f instanceof File))throw Error('Escolha entre 2 e 16 pistas WAV ou M4A.');
  for(const file of files){
   checkCancel();
   try{
    const p=await globalThis.APSBigAudio.probe(file);
    if(p.kind==='wav'&&!p.aiff){
     checkInput(p,file.size);
     inputs.push({rate:p.sr,frames:p.frames,open:()=>({read:(f,n)=>readWaveBlock(file,p,f,n),close:()=>{}}),close:()=>{}});
    }else{
     if(!/\.m4a$/i.test(file.name))throw Error('Este modo aceita WAV PCM ou M4A com áudio AAC.');
     const {openAac}=await import('./aps-aac-blocks.mjs?v=1');
     inputs.push(await openAac(file));
    }
   }catch(e){throw Error(file.name+': '+e.message);}
  }
  const rate=inputs[0].rate,frames=Math.max(...inputs.map(x=>x.frames));
  if(inputs.some(x=>x.rate!==rate))throw Error('Exporte todas as pistas na mesma taxa antes de mixar.');
  if(frames>rate*limitSec)throw Error('Use até 10 minutos por sessão neste teste.');
  const bytes=frames*6+44;
  let preferDisk=!!navigator.storage?.getDirectory;
  try{
   const storage=await navigator.storage?.estimate?.();
   if(storage&&Number.isFinite(storage.quota)&&Number.isFinite(storage.usage)&&storage.quota-storage.usage<bytes+8*1048576)preferDisk=false;
   if(preferDisk){
    const root=await navigator.storage.getDirectory();dir=await root.getDirectoryHandle('aps-integral-temp',{create:true});
   }
  }catch{preferDisk=false;}
  if(result){await remove(result.dir,result.name);result=null;}
  if(!preferDisk&&bytes>blobLimit)throw Error('Não há espaço para gerar esse WAV. Use um navegador com mais armazenamento ou um trecho menor.');
  // Read the source twice, keeping one continuous DSP state in each pass.
  // This avoids reserving another song-sized file just to measure the peak.
  const setup=inputs.map((_,i)=>channelSettings(files[i].name,options?.channels?.[i],options?.mode));
  if(setup.every(x=>x.mute))throw Error('Pelo menos uma pista precisa estar ligada.');
  async function pass(visit){
   const mixer=new BlockMixer(rate,setup), readers=inputs.map(t=>t.open());
   try{
    for(let f=0;f<frames;f+=blockFrames){
     checkCancel();const n=Math.min(blockFrames,frames-f);
     const b=await Promise.all(readers.map(r=>r.read(f,n)));
     visit(mixer.mix(b,n),f);
    }
   }finally{await Promise.allSettled(readers.map(r=>r.close()));}
  }
  let peak=0;const target=[-16,-14].includes(options?.target)?options.target:null,meter=target===null?null:new StreamMeter(rate);
  await pass((y,f)=>{
   for(const v of y){if(!Number.isFinite(v))throw Error('A mix contém amostras inválidas.');peak=Math.max(peak,Math.abs(v));}
   meter?.push(y);
   if(f===0||f/blockFrames%24===0)tell('progress',{percent:Math.round(f/frames*50),stage:meter?'Medindo volume e picos da música inteira':'Conferindo o pico da faixa inteira'});
  });
  checkCancel();
  // One sample-peak attenuation for the entire song, never per block.
  meter?.finish();const master=meter?chooseLevel(meter,target):null;
  const gain=master?.gain??(peak?Math.min(1,gainLimit/peak):1);
  const header=wavHeader(frames,rate);
  let file,temporaryInRam=false;
  async function encode(write){
   await pass((y,f)=>{
    write(pcm24(y,gain),44+f*6);
    if(f===0||f/blockFrames%24===0)tell('progress',{percent:50+Math.round(f/frames*49),stage:'Gerando o WAV de 24 bits'});
   });
  }
  if(preferDisk)try{
   outName=crypto.randomUUID()+'.wav';
   const dest=await dir.getFileHandle(outName,{create:true});
   sink=await dest.createSyncAccessHandle();writeAll(sink,header,0);
   await encode((chunk,at)=>writeAll(sink,chunk,at));
   sink.flush();sink.close();sink=null;
   file=await label(dest);
   result={dir,name:outName};
  }catch(e){
   try{sink?.close();}catch{}sink=null;
   if(outName)await remove(dir,outName);
   outName=null;
   if(e.name==='AbortError'||!(/quota|no space|armazenamento|createSyncAccessHandle/i.test(e.message)||e.name==='QuotaExceededError'))throw e;
   if(bytes>blobLimit)throw Error('O navegador ficou sem espaço para o WAV integral. Use um trecho menor ou libere espaço.');
  }
  if(!file){
   temporaryInRam=true;
   tell('progress',{percent:50,stage:'Gerando só a saída WAV em memória temporária'});
   const parts=[header];await encode(chunk=>parts.push(chunk));
   file=new File(parts,'APS-Mix-Integral.wav',{type:'audio/wav'});
  }
  if(file.size!==bytes)throw Error('O tamanho do WAV final não bateu.');
  success=true;
  tell('ready',{file,tracks:inputs.length,seconds:frames/rate,gainDb:20*Math.log10(gain),temporaryInRam,master});
 }catch(e){tell('error',{message:e.message,cancelled:e.name==='AbortError'});}
 finally{
  try{sink?.close();}catch{}
  if(dir&&outName&&!success)await remove(dir,outName);
  for(const input of inputs)input.close();
  running=false;
 }
}
self.onmessage=e=>{
 const {kind,files,options}=e.data||{};
 if(kind==='render')void run(files,options);
 if(kind==='cancel')cancel=true;
 if(kind==='discard'&&!running&&result){const old=result;result=null;void remove(old.dir,old.name);}
};
