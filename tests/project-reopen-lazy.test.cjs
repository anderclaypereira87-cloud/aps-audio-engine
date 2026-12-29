// Teste da REABERTURA PREGUIÇOSA de projetos (projetos grandes, 28/12/2026):
// abrir um projeto (.aps/Meus Projetos/sessão salva) NÃO decodifica mais as
// pistas — cada uma nasce preguiçosa a partir dos bytes guardados, igual à
// importação (kind:'track'), e o áudio carrega ao tocar na pista ou ao dar
// play. Antes, loadProject decodificava TODAS as pistas e applySession
// recusava acima do teto de memória: o projeto único da Caravelas (14 pistas
// de 439 s ≈ 2,07 GB decodificados) SALVAVA, mas NÃO REABRIA. A sessão salva
// no aparelho (restoreLocal) seguia o mesmo caminho e também decodificava os
// blobs preguiçosos guardados. Sem cabeçalho/metadados legíveis, a pista cai
// na decodificação imediata (reserva), como na importação.
// Rodar com: node tests/project-reopen-lazy.test.cjs
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'..');
const dawHtml=fs.readFileSync(path.join(root,'daw.html'),'utf8');
const projetosHtml=fs.readFileSync(path.join(root,'projetos.html'),'utf8');
const swJs=fs.readFileSync(path.join(root,'sw.js'),'utf8');
// Fatias reais da página: infraestrutura preguiçosa + receptores; importação;
// sessão (settings/sessionMeta/openDB/saveLocal/applySession/restoreLocal/
// saveProject/loadProject); montagem do .aps.
const receivers=dawHtml.slice(dawHtml.indexOf('let apsReceivingStems=false;'),dawHtml.indexOf('window.APSAudioEngine=window.Timbra;'));
const importSlice=dawHtml.slice(dawHtml.indexOf('async function importFiles'),dawHtml.indexOf('function makeDemo'));
const sessionSlice=dawHtml.slice(dawHtml.indexOf('function settings(t)'),dawHtml.indexOf('async function transpose'));
const buildSlice=dawHtml.slice(dawHtml.indexOf('async function apsTrackFileBytes'),dawHtml.indexOf('async function apsSaveToProjects'));

// IndexedDB mínimo com VÁRIOS bancos nomeados: escritas só valem no commit.
function database(){
 const dbs=new Map();
 const fixture={dbs,failNextWrite:false,store(name){
  if(!dbs.has(name))dbs.set(name,{records:new Map(),commits:[]});
  return dbs.get(name);
 }};
 fixture.indexedDB={open(name){
  const store=fixture.store(name);
  const r={};
  queueMicrotask(()=>{
   const db={objectStoreNames:{contains:()=>true},createObjectStore(){},close(){},onversionchange:null,
    transaction(storeName,mode='readonly'){
     const tx={},copy=new Map(store.records),writes=[];let pending=0,finished=false;
     const fail=mode==='readwrite'&&fixture.failNextWrite;if(fail)fixture.failNextWrite=false;
     function request(action){
      const req={};pending++;
      queueMicrotask(()=>{
       req.result=action();req.onsuccess?.();pending--;
       queueMicrotask(()=>{
        if(pending||finished)return;finished=true;
        if(fail){tx.error=Error('Armazenamento cheio');tx.onabort?.();return;}
        if(mode==='readwrite'){store.records.clear();for(const [k,v] of copy)store.records.set(k,v);store.commits.push(writes);}
        tx.oncomplete?.();
       });
      });return req;
     }
     tx.objectStore=()=>({get:key=>request(()=>structuredClone(copy.get(key))),put:(value,key)=>request(()=>{copy.set(key,structuredClone(value));writes.push('put');}),delete:key=>request(()=>{copy.delete(key);writes.push('delete');})});
     return tx;
    }};
   r.result=db;r.onsuccess?.();
  });
  return r;
 }};
 return fixture;
}
function makeEl(){
 const e={style:{},files:[],value:'85',textContent:'',innerHTML:'',hidden:false,disabled:false,checked:true,className:'',dataset:{},
  classList:{toggle(){},add(){},remove(){},contains:()=>false},_listeners:{},
  addEventListener(t,f){(e._listeners[t]??=[]).push(f);},
  dispatchEvent(ev){(e._listeners[ev.type]||[]).forEach(f=>f(ev));return true;},
  querySelector:()=>makeEl(),querySelectorAll:()=>[],append(){},appendChild(){},replaceChildren(){},scrollIntoView(){},closest:()=>null,setAttribute(){},removeAttribute(){}};
 return e;
}
// WAV PCM 16-bit de verdade (cabeçalho de 44 bytes), para o leitor de
// cabeçalho da DAW enxergar duração/canais/taxa sem decodificar.
function wavBytes({seconds=1,rate=8000,channels=1,label=''}={}){
 const blockAlign=channels*2,dataBytes=Math.floor(seconds*rate)*blockAlign;
 const bytes=new Uint8Array(44+dataBytes),view=new DataView(bytes.buffer);
 const text=(offset,value)=>{for(let i=0;i<value.length;i++)bytes[offset+i]=value.charCodeAt(i);};
 text(0,'RIFF');view.setUint32(4,36+dataBytes,true);text(8,'WAVE');text(12,'fmt ');
 view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,channels,true);
 view.setUint32(24,rate,true);view.setUint32(28,rate*blockAlign,true);
 view.setUint16(32,blockAlign,true);view.setUint16(34,16,true);text(36,'data');view.setUint32(40,dataBytes,true);
 text(44,label);
 return bytes;
}
// O decodificador de mentira é tolerante (aceita até RIFX, como um codec de
// navegador que lê o que o leitor de cabeçalho não conhece); o leitor de
// cabeçalho da página, não: ele exige RIFF/WAVE.
function parseWav(u8){
 const sig=new TextDecoder().decode(u8.subarray(0,4));
 if(u8.length<44||(sig!=='RIFF'&&sig!=='RIFX'))return null;
 const v=new DataView(u8.buffer,u8.byteOffset,u8.byteLength);
 const channels=v.getUint16(22,true),rate=v.getUint32(24,true),block=v.getUint16(32,true),data=v.getUint32(40,true);
 return {channels,rate,frames:Math.floor(data/block)};
}
// ZIP "stored" de verdade (mesmo formato do .aps): grava e lê de volta.
function zipStore(entries){
 const enc=new TextEncoder(),chunks=[],central=[];
 const u16=v=>{const b=new Uint8Array(2);new DataView(b.buffer).setUint16(0,v,true);return b;};
 const u32=v=>{const b=new Uint8Array(4);new DataView(b.buffer).setUint32(0,v,true);return b;};
 const cat=parts=>{let n=0;for(const p of parts)n+=p.length;const out=new Uint8Array(n);let o=0;for(const p of parts){out.set(p,o);o+=p.length;}return out;};
 let offset=0;
 for(const [name,data] of entries){
  const nb=enc.encode(name);
  const local=cat([u32(0x04034b50),u16(20),u16(0),u16(0),u16(0),u16(0),u32(0),u32(data.length),u32(data.length),u16(nb.length),u16(0),nb,data]);
  chunks.push(local);
  central.push(cat([u32(0x02014b50),u16(20),u16(20),u16(0),u16(0),u16(0),u16(0),u16(0),u32(0),u32(data.length),u32(data.length),u16(nb.length),u16(0),u16(0),u16(0),u16(0),u32(0),u32(offset),nb]));
  offset+=local.length;
 }
 let cdSize=0;for(const c of central)cdSize+=c.length;
 return cat([...chunks,...central,cat([u32(0x06054b50),u16(0),u16(0),u16(entries.length),u16(entries.length),u32(cdSize),u32(offset),u16(0)])]);
}
function unzipStore(buf){
 const a=buf instanceof Uint8Array?buf:new Uint8Array(buf);
 const v=new DataView(a.buffer,a.byteOffset,a.byteLength),out=new Map();
 let p=0;
 while(p+30<=a.length&&v.getUint32(p,true)===0x04034b50){
  const size=v.getUint32(p+18,true),nl=v.getUint16(p+26,true),xl=v.getUint16(p+28,true);
  const name=new TextDecoder().decode(a.subarray(p+30,p+30+nl)),start=p+30+nl+xl;
  out.set(name,a.subarray(start,start+size));p=start+size;
 }
 return out;
}

// Igualdade de bytes sem spread/deepEqual (que estoura a memória em arrays
// de megabytes): compara por blocos e para no primeiro byte diferente.
function sameBytes(a,b){
 if(!a||!b||a.length!==b.length)return false;
 for(let i=0;i<a.length;i++)if(a[i]!==b[i])return false;
 return true;
}

/* ---------- DAW simulada com as fatias reais ---------- */
function editor(db,{maxBytes=768*1048576}={}){
 const elements=new Map(),history=[],decoded=[];
 const el=id=>{if(!elements.has(id))elements.set(id,makeEl());return elements.get(id);};
 el('projectName').value='Minha música';el('saveState').textContent='';
 el('apsTransferNotice').hidden=true;el('apsDrumPiecesNotice').hidden=true;el('apsDrumPiecesMidiNotice').hidden=true;
 const control={zipEntries:null};
 // <audio> de mentira: os metadados sempre falham depressa, como num formato
 // que o aparelho não lê — o caminho de reserva (decodificar) é quem vale.
 const fakeAudio=()=>{const a={preload:'',onloadedmetadata:null,onerror:null,removeAttribute(){},load(){}};
  Object.defineProperty(a,'src',{set(){queueMicrotask(()=>a.onerror&&a.onerror());}});return a;};
 const context=vm.createContext({console,URL,File,Blob,TextEncoder,TextDecoder,indexedDB:db.indexedDB,setTimeout,clearTimeout,
  window:{indexedDB:db.indexedDB,addEventListener(){}},
  document:{createElement:tag=>tag==='audio'?fakeAudio():makeEl()},
  MAX_SECONDS:600,MAX_BYTES:maxBytes,MAX_VIDEO_BYTES:768*1048576,
  $:el,location:{href:'https://apsaudio.com.br/daw.html'},
  history:{replaceState(a,b,url){history.push(url);}},
  D:{infer:name=>/baixo|bass/i.test(String(name))?'bass':'flat',clamp:(v,a,b)=>Math.min(b,Math.max(a,v)),
     wav:buf=>new TextEncoder().encode('decoded-wav:'+buf.length),
     zip:entries=>{control.zipEntries=new Map(entries);return new Blob([zipStore(entries)],{type:'application/zip'});},
     unzip:unzipStore},
  initAudio:()=>({sampleRate:44100,
   createBuffer:(channels,length,sampleRate)=>({length,sampleRate,duration:length/sampleRate,numberOfChannels:channels,getChannelData:()=>new Float32Array(length),copyToChannel(){},copyFromChannel(){}}),
   decodeAudioData:async bytes=>{
    const u8=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);
    decoded.push(u8.length);
    const info=parseWav(u8);if(!info)throw Error('Codec inválido');
    return {length:info.frames,sampleRate:info.rate,duration:info.frames/info.rate,numberOfChannels:info.channels,getChannelData:()=>new Float32Array(info.frames)};
   }}),
  stopPlayback(){},updateDuration(){},redraw(){},selectUI(){},report:e=>{throw e;},
  setMaster(){},removeVideo(){},download(){},safeName:s=>String(s||'projeto'),
  confirmAction:async()=>true,setVideo:async()=>{},
  say:message=>{el('status').textContent=message;}});
 vm.runInContext(`
  let tracks=[],selected=null,dirty=false,busy=false,notes=[],notesTrack=null,videoFile=null,videoOffset=0;
  let __seq=0;
  function guard(){return !busy;}
  function change(){dirty=true;}
  function current(){return tracks.find(t=>t.id===selected);}
  function bpm(){return 100;}
  const sleep=()=>Promise.resolve();
  function memoryBytes(){return tracks.reduce((s,t)=>s+t.buf.length*t.buf.numberOfChannels*4,0);}
  function addTrack(name,buf,type,settings={}){const track={id:'t'+(++__seq),name,buf,type,trimIn:0,trimOut:buf.duration,...settings};tracks.push(track);selected=track.id;dirty=true;return track;}
  // validTrack de mentira, fiel no que importa aqui: monta a pista a partir
  // do session.json e LIMITA trimIn/trimOut contra o buffer recebido — com o
  // buffer-placeholder de 1 amostra, os cortes salvos colapsam, e é o
  // applySession quem os restaura a partir dos metadados preguiçosos.
  function validTrack(t,buffer){
   const out={id:'t'+(++__seq),name:String(t.name||'Pista').slice(0,80),type:t.type||'flat',buf:buffer,trimIn:0,trimOut:buffer.duration};
   for(const k of ['gain','pan','start'])if(Number.isFinite(t[k]))out[k]=t[k];
   out.trimIn=Number.isFinite(t.trimIn)?Math.min(Math.max(t.trimIn,0),Math.max(0,buffer.duration-.001)):0;
   out.trimOut=Number.isFinite(t.trimOut)?Math.min(Math.max(t.trimOut,.001),buffer.duration):buffer.duration;
   if(out.trimOut<=out.trimIn)out.trimOut=Math.min(buffer.duration,out.trimIn+.001);
   for(const k of ['mute','solo'])if(typeof t[k]==='boolean')out[k]=t[k];
   return out;
  }
 `,context);
 vm.runInContext(receivers,context);
 vm.runInContext(importSlice,context);
 vm.runInContext(sessionSlice,context);
 vm.runInContext(buildSlice,context);
 return {context,el,history,decoded,control,
  run:code=>vm.runInContext(code,context),
  importFiles:files=>vm.runInContext('importFiles(__files)',Object.assign(context,{__files:files})),
  load:index=>vm.runInContext(`apsLoadLazyDrumPiece(tracks[${index}])`,context),
  build:()=>vm.runInContext('apsBuildAps()',context),
  openProject:file=>vm.runInContext('loadProject(__file)',Object.assign(context,{__file:file})),
  saveLocal:()=>vm.runInContext('saveLocal()',context),
  restoreLocal:()=>vm.runInContext('restoreLocal()',context),
  state:()=>JSON.parse(vm.runInContext('JSON.stringify({tracks:tracks.map(t=>({name:t.name,kind:t.apsLazyPiece?.kind||null,lazyLoaded:!!t.apsLazyLoaded,hasLazyBlob:!!t.apsLazyPiece?.blob,trimIn:t.trimIn,trimOut:t.trimOut,bufLen:t.buf.length})),busy,dirty})',context))};
}

const NOMES=['Voz','Baixo','Outros','Bumbo','Caixa','Aro','Chimbal fechado','Chimbal aberto','Tom 1','Tom 2','Surdo','Ride','Crash','Splash'];

test('a página liga a reabertura preguiçosa e as versões subiram',()=>{
 const lp=dawHtml.slice(dawHtml.indexOf('async function loadProject'),dawHtml.indexOf('async function transpose'));
 assert.match(lp,/apsLazyTrackInfo\(blob\)/,'abrir projeto resolve a pista pelo cabeçalho, sem decodificar');
 assert.match(lp,/applySession\(meta,buffers,video,lazy\)/);
 const as=dawHtml.slice(dawHtml.indexOf('async function applySession'),dawHtml.indexOf('async function restoreLocal'));
 assert.match(as,/async function applySession\(meta,buffers,video,lazy\)/);
 assert.match(as,/track\.apsLazyPiece=/,'applySession anexa o estado preguiçoso à pista');
 const rl=dawHtml.slice(dawHtml.indexOf('async function restoreLocal'),dawHtml.indexOf('async function saveProject'));
 assert.match(rl,/apsLazyTrackInfo\(blob\)/,'a sessão salva no aparelho também volta preguiçosa');
 assert.match(swJs,/aps-shell-4\.0\.35/);
 assert.match(dawHtml,/aps-cloud-projects\.js\?v=5/);
 assert.match(projetosHtml,/aps-cloud-projects\.js\?v=5/);
});

test('reabrir projeto de 14 pistas longas NÃO decodifica nada e preserva os cortes',async()=>{
 const db=database(),e=editor(db);
 const files=NOMES.map((n,i)=>new File([wavBytes({seconds:120,rate:8000,channels:1,label:'P'+i})],n+'.wav',{type:'audio/wav'}));
 await e.importFiles(files);
 assert.equal(e.state().tracks.length,14);
 assert.deepEqual(e.decoded,[],'a importação não decodifica (modo leve)');
 // Cortes salvos em duas pistas: é o que a reabertura precisa preservar.
 e.run('tracks[3].trimIn=5;tracks[3].trimOut=100;tracks[7].trimIn=2.5;tracks[7].trimOut=60;');
 const blob=await e.build();
 const metaAntes=JSON.parse(new TextDecoder().decode(e.control.zipEntries.get('session.json')));
 // Zera a sessão, como quem fechou e reabriu o estúdio.
 e.run('tracks=[];selected=null;dirty=false;');
 e.decoded.length=0;
 await e.openProject(new File([blob],'Caravelas.aps'));
 assert.deepEqual(e.decoded,[],'ZERO decodificações na reabertura de 14 pistas longas');
 const st=e.state();
 assert.equal(st.tracks.length,14);
 assert.deepEqual(st.tracks.map(t=>t.name),NOMES);
 assert.ok(st.tracks.every(t=>t.kind==='track'&&t.lazyLoaded===false&&t.hasLazyBlob),'todas voltam preguiçosas, com os bytes guardados');
 assert.equal(st.tracks[3].trimIn,5);assert.equal(st.tracks[3].trimOut,100);
 assert.equal(st.tracks[7].trimIn,2.5);assert.equal(st.tracks[7].trimOut,60);
 assert.ok(st.tracks.every((t,i)=>i===3||i===7||t.trimOut===120),'as demais mantêm a duração inteira');
 assert.match(e.el('status').textContent,/modo leve/);
 // Tocar na pista do meio decodifica SÓ ela — e o corte sobrevive à carga.
 await e.load(7);
 assert.equal(e.decoded.length,1,'tocar numa pista decodifica só ela');
 const st2=e.state();
 assert.deepEqual(st2.tracks.map(t=>t.lazyLoaded),NOMES.map((_,i)=>i===7));
 assert.equal(st2.tracks[7].trimIn,2.5);assert.equal(st2.tracks[7].trimOut,60);
 // Salvar de novo reproduz os MESMOS bytes de áudio e os mesmos cortes —
 // exceto a pista 7, que foi CARREGADA: ela é salva do buffer decodificado,
 // como sempre aconteceu com pista carregada (o áudio é o mesmo; o que muda
 // é a codificação do arquivo).
 const entriesAntes=e.control.zipEntries;
 await e.build();
 const entriesDepois=e.control.zipEntries;
 const metaDepois=JSON.parse(new TextDecoder().decode(entriesDepois.get('session.json')));
 for(let i=0;i<14;i++){
  const f=metaAntes.tracks[i].file;
  if(i===7){
   assert.equal(new TextDecoder().decode(entriesDepois.get(f)),'decoded-wav:'+(120*8000),'a pista carregada é salva do buffer, como sempre');
  }else{
   assert.ok(sameBytes(entriesDepois.get(f),entriesAntes.get(f)),'bytes da pista '+NOMES[i]+' idênticos ao salvar de novo');
  }
  assert.equal(metaDepois.tracks[i].trimIn,metaAntes.tracks[i].trimIn);
  assert.equal(metaDepois.tracks[i].trimOut,metaAntes.tracks[i].trimOut);
 }
});

test('a sessão salva no aparelho volta preguiçosa, sem decodificar os blobs guardados',async()=>{
 const db=database(),e=editor(db);
 await e.importFiles([new File([wavBytes({seconds:120,rate:8000,channels:1})],'Voz.wav',{type:'audio/wav'}),
                      new File([wavBytes({seconds:120,rate:8000,channels:1})],'Baixo.wav',{type:'audio/wav'}),
                      new File([wavBytes({seconds:120,rate:8000,channels:1})],'Outros.wav',{type:'audio/wav'})]);
 await e.load(0); // a primeira pista carrega de verdade (vira buffer na sessão)
 e.run('tracks[1].trimIn=3;tracks[1].trimOut=90;');
 await e.saveLocal();
 e.run('tracks=[];selected=null;dirty=false;');
 e.decoded.length=0;
 await e.restoreLocal();
 assert.deepEqual(e.decoded,[],'recuperar a sessão não decodifica nada');
 const st=e.state();
 assert.equal(st.tracks.length,3);
 assert.equal(st.tracks[0].kind,null,'a pista já carregada volta como buffer, do dado cru salvo');
 assert.equal(st.tracks[0].bufLen,120*8000);
 assert.equal(st.tracks[1].kind,'track');assert.equal(st.tracks[1].hasLazyBlob,true);
 assert.equal(st.tracks[1].trimIn,3);assert.equal(st.tracks[1].trimOut,90);
 assert.equal(st.tracks[2].kind,'track');assert.equal(st.tracks[2].trimOut,120);
});

test('sem cabeçalho legível, só aquela pista decodifica na abertura (reserva)',async()=>{
 const db=database(),e=editor(db);
 const estranha=wavBytes({seconds:30,rate:8000,channels:1});
 estranha[3]=0x58; // "RIFX": o leitor de cabeçalho da página não conhece (exige RIFF)
 const meta={format:'TIMBRA',version:1,name:'Reserva',bpm:100,masterGain:85,masterComp:true,normalize:true,videoOffset:0,video:null,
  tracks:[{name:'Estranha',type:'flat',file:'track-0.wav',trimIn:0,trimOut:30},
          {name:'Normal',type:'flat',file:'track-1.wav',trimIn:0,trimOut:120}]};
 const bytes=zipStore([['session.json',new TextEncoder().encode(JSON.stringify(meta))],
                       ['track-0.wav',estranha],
                       ['track-1.wav',wavBytes({seconds:120,rate:8000,channels:1})]]);
 await e.openProject(new File([bytes],'reserva.aps'));
 assert.equal(e.decoded.length,1,'só a pista sem cabeçalho decodifica');
 const st=e.state();
 assert.equal(st.tracks.length,2);
 assert.equal(st.tracks[0].kind,null);assert.equal(st.tracks[0].bufLen,30*8000);
 assert.equal(st.tracks[1].kind,'track');assert.equal(st.tracks[1].lazyLoaded,false);
});
