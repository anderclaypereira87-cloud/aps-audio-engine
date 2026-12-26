// Testes do envio de arquivos grandes do separador: acima de 40 MB a página
// compacta a música para MP3 (lamejs via APSShare) ANTES de enviar ao Worker,
// porque o caminho navegador → Worker → MVSEP corta uploads muito grandes
// (WAV de 110,8 MB falhou com "Failed to fetch" a ~10% do envio em 26/12/2026).
// Sem rede: MVSEP/Worker mockados; encoder e decodificador são dublês.
// Rodar com: node tests/mvsep-upload-compact.test.cjs
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../separador.js'),'utf8');

const FILES4=['Vocals','Drums','Bass','Other'].map(type=>({type,url:'https://de2.mvsep.com/storage/processed/test_'+type.toLowerCase()+'.mp3',download:'test_'+type.toLowerCase()+'.mp3'}));
const LIMIT=40*1024*1024;

function makeLabel(){
 const set=new Set(['inst']);
 return {hidden:false,classList:{toggle(name,on){if(on===undefined)on=!set.has(name);if(on)set.add(name);else set.delete(name);}}};
}
function harness({duration=300,mp3Blob=null,mp3Plan=null,shareMode='ok',createElementThrows=false}={}){
 const requests=[],messages=[],elements=new Map(),storage=new Map(),mp3Calls=[],decodeCalls=[];
 const labels={},checkboxes=['vocals','drums','bass','other'].map(value=>{
  const label=makeLabel();labels[value]=label;
  return {value,checked:true,disabled:false,closest(){return label;}};
 });
 const radios=['4','6'].map(value=>({value,checked:value==='4',disabled:false,addEventListener(){},closest(){return makeLabel();}}));
 const element=id=>{
  if(!elements.has(id)){
   const el={style:{},files:[],hidden:false,disabled:false,addEventListener(){}};
   Object.defineProperty(el,'textContent',{set(value){this.text=value;if(id==='phase')messages.push(value);},get(){return this.text;}});
   elements.set(id,el);
  }
  return elements.get(id);
 };
 let clock=1_000_000;
 class Clock extends Date {static now(){return clock;}}
 const fakeBuffer={duration,numberOfChannels:2,sampleRate:44100,length:Math.round(duration*44100),getChannelData(){return new Float32Array(0);}};
 class FakeOfflineAudioContext{
  async decodeAudioData(raw){decodeCalls.push(raw?.byteLength);return fakeBuffer;}
 }
 const windowStub={addEventListener(){}};
 if(shareMode==='ok'){
  windowStub.APSShare={mp3:async(buf,opts)=>{mp3Calls.push(opts.kbps);opts?.onProgress?.(0.5);if(mp3Plan)return mp3Plan(opts.kbps,mp3Calls.length-1);return mp3Blob||new Blob(['mp3-fake'],{type:'audio/mpeg'});}};
  windowStub.OfflineAudioContext=FakeOfflineAudioContext;
 }
 const context=vm.createContext({
  console,Blob,File,FormData,URL,URLSearchParams,AbortController,DOMException,Date:Clock,
  localStorage:{getItem(key){return storage.has(key)?storage.get(key):null;},setItem(key,value){storage.set(key,String(value));},removeItem(key){storage.delete(key);}},
  location:{search:'',pathname:'/separador.html',href:'http://localhost/separador.html'},
  history:{replaceState(){}},
  document:{
   getElementById:element,
   createElement(){if(createElementThrows)throw Error('DOM indisponível');return {};},
   querySelectorAll(sel){
    if(sel==='#instList input:checked')return checkboxes.filter(c=>c.checked);
    if(sel==='#instList input')return checkboxes;
    if(sel==='input[name="sepMode"]')return radios;
    return [];
   }
  },
  window:windowStub,
  setTimeout(cb,ms){clock+=ms;queueMicrotask(cb);return 1;},clearTimeout(){},
  fetch:async(url,options)=>{
   requests.push({url,options});
   if(url.endsWith('/create'))return {ok:true,json:async()=>({success:true,data:{hash:'hash-teste'}})};
   if(url.includes('/status?'))return {ok:true,json:async()=>({success:true,status:'done',data:{files:FILES4}})};
   return {ok:true,status:200,blob:async()=>new Blob(['audio'],{type:'audio/mpeg'})};
  }
 });
 vm.runInContext(source,context);
 return {requests,messages,storage,mp3Calls,decodeCalls,
  run:(file)=>vm.runInContext('runCloud(__file)',Object.assign(context,{__file:file})),
  eval:(code)=>vm.runInContext(code,context)};
}
const bigWav=(name='Grande.wav')=>new File([new Uint8Array(LIMIT+1)],name,{type:'audio/wav'});

test('decisão por tamanho: até 40 MB vai direto; acima, compacta',()=>{
 const h=harness();
 assert.equal(h.eval('UPLOAD_DIRECT_LIMIT_BYTES'),LIMIT);
 assert.equal(h.eval('uploadNeedsCompaction({size:'+LIMIT+'})'),false);
 assert.equal(h.eval('uploadNeedsCompaction({size:'+(LIMIT+1)+'})'),true);
 assert.equal(h.eval('uploadNeedsCompaction(null)'),false);
 assert.equal(h.eval('uploadNeedsCompaction({})'),false);
});

test('arquivo pequeno segue exatamente como hoje: arquivo original, sem encoder',async()=>{
 const h=harness();
 const result=await h.run(new File(['test'],'musica.wav',{type:'audio/wav'}));
 const create=h.requests.find(r=>r.url.endsWith('/create'));
 const sent=create.options.body.get('audiofile');
 assert.equal(sent.name,'musica.wav');
 assert.equal(sent.size,4);
 assert.deepEqual(h.mp3Calls,[]);
 assert.deepEqual(h.decodeCalls,[]);
 assert.deepEqual(Object.keys(result),['vocals','drums','bass','other']);
});

test('arquivo grande é compactado para MP3 antes do envio e o pedido guarda o nome original',async()=>{
 const h=harness({duration:300});
 const result=await h.run(bigWav('Caravelas.wav'));
 const create=h.requests.find(r=>r.url.endsWith('/create'));
 const sent=create.options.body.get('audiofile');
 assert.equal(sent.name,'Caravelas.mp3');
 assert.equal(sent.type,'audio/mpeg');
 assert.ok(sent.size<=LIMIT);
 assert.deepEqual(h.mp3Calls,[320]);
 assert.equal(h.decodeCalls.length,1);
 assert.ok(h.messages.some(m=>m.includes('Arquivo grande: enviando versão compacta para separar — o resultado é o mesmo.')));
 const saved=JSON.parse(h.storage.get('aps_mvsep_pending_v1'));
 assert.equal(saved.name,'Caravelas.wav');
 assert.deepEqual(Object.keys(result),['vocals','drums','bass','other']);
});

test('arquivo grande e longo compacta a 192 kbps',async()=>{
 const h=harness({duration:600});
 await h.run(bigWav());
 assert.deepEqual(h.mp3Calls,[192]);
});

test('se a compactada continuar acima do limiar, baixa a taxa até caber',async()=>{
 const huge=new Blob([new Uint8Array(LIMIT+1)],{type:'audio/mpeg'});
 const small=new Blob(['mp3-fake'],{type:'audio/mpeg'});
 const h=harness({duration:300,mp3Plan:(kbps,i)=>i===0?huge:small});
 const result=await h.run(bigWav());
 assert.deepEqual(h.mp3Calls,[320,192]);
 const create=h.requests.find(r=>r.url.endsWith('/create'));
 assert.equal(create.options.body.get('audiofile').size,small.size);
 assert.deepEqual(Object.keys(result),['vocals','drums','bass','other']);
});

test('compactada acima do limiar em todas as taxas: erro claro e nenhum envio',async()=>{
 const huge=new Blob([new Uint8Array(LIMIT+1)],{type:'audio/mpeg'});
 const h=harness({duration:300,mp3Blob:huge});
 await assert.rejects(h.run(bigWav()),/grande demais para enviar/);
 assert.deepEqual(h.mp3Calls,[320,192,128]);
 assert.equal(h.requests.filter(r=>r.url.endsWith('/create')).length,0);
});

test('sem codificador disponível: erro claro na tela do fluxo, sem "Failed to fetch" e sem envio',async()=>{
 const h=harness({shareMode:'none',createElementThrows:true});
 await assert.rejects(h.run(bigWav()),/versão compacta[\s\S]*MP3/);
 assert.equal(h.requests.filter(r=>r.url.endsWith('/create')).length,0);
});
