// Teste do MODO LEVE GENERALIZADO da DAW (pedido do dono, 26/12/2026):
// importar pistas longas na mão estourava a memória da sessão na 5ª pista
// ("Memória da sessão cheia"), porque cada arquivo era decodificado inteiro
// na abertura (~80 MB por pista de 5 min). Agora a importação comum de
// arquivos, a Central de Mídia e o receptor de pistas separadas usam o mesmo
// mecanismo preguiçoso das peças da bateria (kind:'track'): a pista nasce só
// com o Blob guardado + metadados do cabeçalho, sem decodificar; o áudio
// carrega ao tocar na pista/selecionar ou ao dar play (apsEnsureLazyForPlay,
// enquanto couber na memória). O salvamento (.aps/Meus Projetos/nuvem e a
// sessão no aparelho) grava os bytes do arquivo original guardado — nunca o
// placeholder de 1 amostra. Sem metadados legíveis, o caminho antigo
// (decodificar na abertura, com teto de memória) continua valendo.
// Rodar com: node tests/lazy-tracks.test.cjs
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'..');
const dawHtml=fs.readFileSync(path.join(root,'daw.html'),'utf8');
const swJs=fs.readFileSync(path.join(root,'sw.js'),'utf8');
// Fatias reais da página: receptores + helpers do modo leve; importação;
// serialização da sessão; montagem do .aps.
const receivers=dawHtml.slice(dawHtml.indexOf('let apsReceivingStems=false;'),dawHtml.indexOf('window.APSAudioEngine=window.Timbra;'));
const importSlice=dawHtml.slice(dawHtml.indexOf('async function importFiles'),dawHtml.indexOf('function makeDemo'));
const saveSlice=dawHtml.slice(dawHtml.indexOf('function settings(t)'),dawHtml.indexOf('function openDB'));
const buildSlice=dawHtml.slice(dawHtml.indexOf('async function apsTrackFileBytes'),dawHtml.indexOf('async function apsSaveToProjects'));
const STEMS_DB='aps-stems-transfer-v1';
const PIECES_DB='aps-drum-pieces-transfer-v1';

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
function wavBlob(opts){return new Blob([wavBytes(opts)],{type:'audio/wav'});}
function parseWav(u8){
 if(u8.length<44||new TextDecoder().decode(u8.subarray(0,4))!=='RIFF')return null;
 const v=new DataView(u8.buffer,u8.byteOffset,u8.byteLength);
 const channels=v.getUint16(22,true),rate=v.getUint32(24,true),block=v.getUint16(32,true),data=v.getUint32(40,true);
 return {channels,rate,frames:Math.floor(data/block)};
}

/* ---------- DAW simulada com as fatias reais ---------- */
function editor(db,{maxBytes=768*1048576}={}){
 const elements=new Map(),history=[],decoded=[];
 const el=id=>{if(!elements.has(id))elements.set(id,makeEl());return elements.get(id);};
 el('projectName').value='Minha música';el('saveState').textContent='';
 el('apsTransferNotice').hidden=true;el('apsDrumPiecesNotice').hidden=true;el('apsDrumPiecesMidiNotice').hidden=true;
 const control={failNextDecode:false,zipEntries:null};
 // <audio> de mentira: os metadados sempre falham depressa, como num formato
 // que o aparelho não lê — o caminho de reserva (decodificar) é quem vale.
 const fakeAudio=()=>{const a={preload:'',onloadedmetadata:null,onerror:null,removeAttribute(){},load(){}};
  Object.defineProperty(a,'src',{set(){queueMicrotask(()=>a.onerror&&a.onerror());}});return a;};
 const context=vm.createContext({console,URL,File,Blob,TextEncoder,TextDecoder,indexedDB:db.indexedDB,setTimeout,clearTimeout,
  window:{indexedDB:db.indexedDB,addEventListener(){}},
  document:{createElement:tag=>tag==='audio'?fakeAudio():makeEl()},
  MAX_SECONDS:600,MAX_BYTES:maxBytes,MAX_VIDEO_BYTES:768*1048576,
  $:el,location:{href:'https://apsaudio.com.br/daw.html?modulo=mixagem&importStems=1'},
  history:{replaceState(a,b,url){history.push(url);}},
  D:{infer:name=>/baixo|bass/i.test(String(name))?'bass':'flat',clamp:(v,a,b)=>Math.min(b,Math.max(a,v)),
     wav:buf=>new TextEncoder().encode('decoded-wav:'+buf.length),
     zip:entries=>{control.zipEntries=new Map(entries);return new Blob(['zip'],{type:'application/zip'});}},
  initAudio:()=>({sampleRate:44100,
   createBuffer:(channels,length,sampleRate)=>({length,sampleRate,duration:length/sampleRate,numberOfChannels:channels,getChannelData:()=>new Float32Array(length)}),
   decodeAudioData:async bytes=>{
    const u8=bytes instanceof Uint8Array?bytes:new Uint8Array(bytes);
    decoded.push(u8.length);
    if(control.failNextDecode){control.failNextDecode=false;throw Error('Codec inválido');}
    const info=parseWav(u8);if(!info)throw Error('Codec inválido');
    return {length:info.frames,sampleRate:info.rate,duration:info.frames/info.rate,numberOfChannels:info.channels,getChannelData:()=>new Float32Array(info.frames)};
   }}),
  stopPlayback(){},updateDuration(){},redraw(){},selectUI(){},report:e=>{throw e;},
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
 `,context);
 vm.runInContext(receivers,context);
 vm.runInContext(importSlice,context);
 vm.runInContext(saveSlice,context);
 vm.runInContext(buildSlice,context);
 return {context,el,history,decoded,control,
  run:code=>vm.runInContext(code,context),
  importFiles:files=>vm.runInContext('importFiles(__files)',Object.assign(context,{__files:files})),
  receiveStems:()=>vm.runInContext('apsReceiveStems()',context),
  receivePieces:()=>vm.runInContext('apsReceiveDrumPieces()',context),
  load:index=>vm.runInContext(`apsLoadLazyDrumPiece(tracks[${index}])`,context),
  ensure:()=>vm.runInContext('apsEnsureLazyForPlay()',context),
  build:()=>vm.runInContext('apsBuildAps()',context),
  state:()=>JSON.parse(vm.runInContext('JSON.stringify({tracks:tracks.map(t=>({name:t.name,kind:t.apsLazyPiece?.kind||null,lazyLoaded:!!t.apsLazyLoaded,hasLazyBlob:!!t.apsLazyPiece?.blob,trimOut:t.trimOut,bufLen:t.buf.length})),busy,dirty})',context))};
}

test('a página liga o modo leve generalizado nos caminhos comuns e o cache subiu',()=>{
 assert.match(dawHtml,/async function apsLazyTrackInfo\(blob\)/);
 assert.match(dawHtml,/function apsAddLazyTrack\(name,blob/);
 assert.match(dawHtml,/async function apsEnsureLazyForPlay\(\)/);
 assert.match(dawHtml,/async function apsTrackFileBytes\(t\)/);
 assert.match(dawHtml,/kind:'track'/);
 assert.match(dawHtml,/kind:'piece'/);
 const imp=dawHtml.slice(dawHtml.indexOf('async function importFiles'),dawHtml.indexOf('function makeDemo'));
 assert.match(imp,/apsAddLazyTrack\(f\.name/,'a importação do usuário nasce preguiçosa');
 assert.match(imp,/Importação no modo leve/);
 const stems=dawHtml.slice(dawHtml.indexOf('async function apsReceiveStems'),dawHtml.indexOf('window.addEventListener(\'aps:import-transferred-stems\''));
 assert.match(stems,/apsLazyTrackInfo\(stem\.blob\)/,'o receptor de pistas usa os metadados antes de decodificar');
 assert.match(stems,/apsAddLazyTrack\(stem\.name/);
 const play=dawHtml.slice(dawHtml.indexOf('async function play()'),dawHtml.indexOf('function clearSources'));
 assert.match(play,/apsEnsureLazyForPlay\(\)/,'dar play carrega as pistas do modo leve');
 assert.match(dawHtml,/!\['buf','live','id','apsLazyPiece','apsLazyLoaded','apsLazyLoading'\]/,'o estado preguiçoso não vaza para o session.json');
 assert.match(swJs,/aps-shell-4\.0\.38/);
});

test('importar várias pistas longas não decodifica nenhuma na abertura',async()=>{
 const db=database(),e=editor(db);
 const files=Array.from({length:6},(_,i)=>new File([wavBytes({seconds:120,rate:8000,channels:1,label:'P'+i})],'Pista '+(i+1)+'.wav',{type:'audio/wav'}));
 await e.importFiles(files);
 const st=e.state();
 assert.equal(st.tracks.length,6);
 assert.deepEqual(e.decoded,[],'nenhum arquivo foi decodificado na importação');
 assert.ok(st.tracks.every(t=>t.kind==='track'&&t.lazyLoaded===false&&t.hasLazyBlob),'todas nascem preguiçosas, com o arquivo guardado');
 assert.ok(st.tracks.every(t=>t.trimOut===120),'a duração vem do cabeçalho, sem decodificar');
 assert.match(e.el('status').textContent,/Importação no modo leve/);
});

test('tocar/selecionar uma pista importada decodifica só ela, uma única vez',async()=>{
 const db=database(),e=editor(db);
 await e.importFiles([new File([wavBytes({seconds:120,rate:8000,channels:1})],'Voz.wav',{type:'audio/wav'}),
                      new File([wavBytes({seconds:120,rate:8000,channels:1})],'Baixo.wav',{type:'audio/wav'}),
                      new File([wavBytes({seconds:120,rate:8000,channels:1})],'Outros.wav',{type:'audio/wav'})]);
 await e.load(1);
 assert.equal(e.decoded.length,1,'só a pista tocada decodifica');
 let st=e.state();
 assert.deepEqual(st.tracks.map(t=>t.lazyLoaded),[false,true,false]);
 assert.equal(st.tracks[1].hasLazyBlob,false,'depois de carregar, o blob é liberado');
 assert.equal(st.tracks[1].trimOut,120);
 await e.load(1);
 assert.equal(e.decoded.length,1,'selecionar de novo não decodifica outra vez');
});

test('falha ao carregar mantém a pista preguiçosa, com o arquivo guardado para tentar de novo',async()=>{
 const db=database(),e=editor(db);
 await e.importFiles([new File([wavBytes({seconds:30,rate:8000,channels:1})],'Caixa.wav',{type:'audio/wav'})]);
 e.control.failNextDecode=true;
 await assert.rejects(()=>e.load(0),/Não foi possível carregar a pista Caixa/);
 const st=e.state();
 assert.equal(st.tracks.length,1,'a pista não some quando a carga falha');
 assert.equal(st.tracks[0].lazyLoaded,false);
 assert.equal(st.tracks[0].hasLazyBlob,true,'o arquivo fica guardado para nova tentativa');
 await e.load(0);
 assert.equal(e.state().tracks[0].lazyLoaded,true,'a nova tentativa carrega');
});

test('dar play carrega a selecionada primeiro e as demais enquanto couber na memória',async()=>{
 // Cada pista decodificada ocupa 120 s × 8000 × 1 canal × 4 B = 3,84 MB;
 // com teto de 8 MB, cabem 2 das 5 — as outras 3 voltam avisadas.
 const db=database(),e=editor(db,{maxBytes:8_000_000});
 const files=Array.from({length:5},(_,i)=>new File([wavBytes({seconds:120,rate:8000,channels:1})],'Pista '+(i+1)+'.wav',{type:'audio/wav'}));
 await e.importFiles(files);
 e.run('selected=tracks[0].id');
 const skipped=[...(await e.ensure())];
 const st=e.state();
 assert.deepEqual(st.tracks.map(t=>t.lazyLoaded),[true,true,false,false,false],'a selecionada e a próxima carregam; o resto espera');
 assert.deepEqual(skipped.map(s=>s.name),['Pista 3','Pista 4','Pista 5'],'quem não coube volta na lista para a DAW avisar');
 assert.ok(skipped.every(s=>/memória/i.test(s.reason)),'cada pista que ficou de fora volta COM O MOTIVO, para o aviso na tela');
});

test('dar play com memória de sobra carrega todas as pistas do modo leve',async()=>{
 const db=database(),e=editor(db);
 const files=Array.from({length:4},(_,i)=>new File([wavBytes({seconds:60,rate:8000,channels:1})],'Pista '+(i+1)+'.wav',{type:'audio/wav'}));
 await e.importFiles(files);
 const skipped=[...(await e.ensure())];
 assert.deepEqual(skipped,[]);
 assert.ok(e.state().tracks.every(t=>t.lazyLoaded));
 assert.equal(e.decoded.length,4);
});

test('peças longas dual-mono (o caso do dono: 4 peças de música inteira) carregam TODAS no play',async()=>{
 // O caso real de 28/12/2026: 4 peças de 440 s geradas pelo separador. O WAV
 // da peça é dual-mono (a mesma pista mono gravada nos dois canais): em
 // estéreo decodificado seriam ~84 MB por peça de 120 s nesta simulação e
 // NÃO caberiam 4 no teto de 100 MB (só 2); colapsando os canais idênticos
 // para mono — sem perder nada do som — cada uma cai para ~21 MB e as 4
 // carregam e tocam. Antes da correção: decode na taxa do aparelho +
 // estéreo integral + teto conferido só depois de decodificar = 1 a 2
 // peças carregavam e o resto ficava mudo, sem aviso.
 const db=database(),e=editor(db,{maxBytes:100_000_000});
 const files=Array.from({length:4},(_,i)=>new File([wavBytes({seconds:120,rate:44100,channels:2})],'Peça '+(i+1)+'.wav',{type:'audio/wav'}));
 await e.importFiles(files);
 const skipped=[...(await e.ensure())];
 assert.deepEqual(skipped,[],'nenhuma peça fica de fora');
 const st=e.state();
 assert.ok(st.tracks.every(t=>t.lazyLoaded),'as 4 peças terminam carregadas no play');
 assert.ok(st.tracks.every(t=>t.bufLen===120*44100),'cada buffer fica com a duração inteira da peça');
 assert.equal(e.decoded.length,4,'cada peça decodifica uma única vez');
});

test('a UI Pro não desenha onda falsa em pista preguiçosa e o toque nela carrega o áudio',()=>{
 const pro=fs.readFileSync(path.join(root,'aps-daw-pro.js'),'utf8');
 assert.match(pro,/Toque para carregar/,'a região preguiçosa mostra o estado real, não um bloco de onda inventado');
 assert.match(pro,/t\.apsLazyPiece&&!t\.apsLazyLoaded/,'o desenho separa pista carregada de pista preguiçosa');
 assert.match(pro,/B\.ensureLazy/,'tocar na região preguiçosa dispara a carga pela ponte');
 assert.match(dawHtml,/ensureLazy:id=>/,'a ponte da DAW expõe a carga sob demanda para a UI Pro');
 const play=dawHtml.slice(dawHtml.indexOf('async function play()'),dawHtml.indexOf('function clearSources'));
 assert.match(play,/apsToast\(lazyMsg/,'o play avisa na tela (toast visível também na UI Pro) quem não carregou, com o motivo');
 assert.doesNotMatch(play,/sem carregar por falta de memória/,'o aviso antigo inventava a causa ("falta de memória") para qualquer erro');
});

test('o receptor de pistas separadas abre WAVs no modo leve, sem decodificar, e consome a entrega',async()=>{
 const db=database();
 db.store(STEMS_DB).records.set('latest',{id:'s1',name:'musica',stems:[
  {id:'vocals',name:'Voz.wav',blob:wavBlob({seconds:2,rate:44100,channels:2})},
  {id:'bass',name:'Baixo.wav',blob:wavBlob({seconds:2,rate:44100,channels:2})},
  {id:'other',name:'Outros.wav',blob:wavBlob({seconds:2,rate:44100,channels:2})}]});
 const e=editor(db);
 await e.receiveStems();
 const st=e.state();
 assert.deepEqual(st.tracks.map(t=>t.name),['Voz','Baixo','Outros']);
 assert.deepEqual(e.decoded,[],'a abertura das pistas separadas não decodifica nada');
 assert.ok(st.tracks.every(t=>t.kind==='track'&&!t.lazyLoaded&&t.hasLazyBlob&&t.trimOut===2));
 assert.equal(db.store(STEMS_DB).records.get('latest'),undefined,'a entrega é consumida uma única vez');
 assert.match(e.el('status').textContent,/modo leve/);
 await e.load(1);
 assert.equal(e.decoded.length,1,'tocar numa pista separada carrega só ela');
 assert.deepEqual(e.state().tracks.map(t=>t.lazyLoaded),[false,true,false]);
});

test('sem metadados legíveis, o receptor de pistas decodifica como antes (caminho de reserva)',async()=>{
 const db=database();
 db.store(STEMS_DB).records.set('latest',{id:'s2',name:'musica',stems:[
  {id:'vocals',name:'Voz.mp3',type:'audio/mpeg',blob:new Blob(['audio-original-vocals'],{type:'audio/mpeg'})}]});
 const e=editor(db);
 // O <audio> de mentira falha os metadados e o decodificador de mentira não
 // lê texto puro: simulamos o codec aceitando o MP3 trocando o retorno —
 // aqui basta provar que o receptor TENTOU decodificar (caiu na reserva).
 await assert.rejects(()=>e.receiveStems(),/Não foi possível ler a pista Voz/);
 assert.equal(e.decoded.length,1,'sem metadados, o receptor volta ao caminho de decodificar');
 assert.equal(e.state().tracks.length,0,'nada fica pela metade');
 assert.ok(db.store(STEMS_DB).records.get('latest'),'a entrega fica preservada para tentar de novo');
});

test('a entrega combinada abre instrumentos e peças todos no modo leve',async()=>{
 const db=database();
 db.store(PIECES_DB).records.set('latest',{id:'tudo-1',name:'musica',bpm:120,combined:true,piecesFailed:false,
  stems:[{id:'vocals',name:'Voz.wav',blob:wavBlob({seconds:2,rate:44100,channels:2})},
         {id:'bass',name:'Baixo.wav',blob:wavBlob({seconds:2,rate:44100,channels:2})},
         {id:'other',name:'Outros.wav',blob:wavBlob({seconds:2,rate:44100,channels:2})}],
  pieces:[{id:'kick',name:'Bumbo.wav',type:'audio/wav',blob:wavBlob({seconds:1,rate:44100,channels:2})},
          {id:'snare',name:'Caixa.wav',type:'audio/wav',blob:wavBlob({seconds:1,rate:44100,channels:2})}],
  midi:null,createdAt:Date.now()});
 const e=editor(db);
 await e.receivePieces();
 const st=e.state();
 assert.deepEqual(st.tracks.map(t=>t.name),['Voz','Baixo','Outros','Bumbo','Caixa']);
 assert.deepEqual(e.decoded,[],'nem instrumentos nem peças decodificam na abertura');
 assert.deepEqual(st.tracks.map(t=>t.kind),['track','track','track','piece','piece']);
 assert.match(e.el('status').textContent,/Tudo aberto na DAW: 3 instrumentos e 2 peças da bateria no modo leve/);
});

test('salvar o projeto grava o áudio da pista preguiçosa a partir do arquivo guardado',async()=>{
 const db=database(),e=editor(db);
 const original=wavBytes({seconds:3,rate:8000,channels:1,label:'ORIGINAL'});
 await e.importFiles([new File([original],'Voz.wav',{type:'audio/wav'}),
                      new File([wavBytes({seconds:3,rate:8000,channels:1})],'Baixo.wav',{type:'audio/wav'})]);
 await e.load(1); // a segunda pista carrega; a primeira continua preguiçosa
 await e.build();
 const entries=e.control.zipEntries;
 assert.ok(entries,'o .aps foi montado');
 const meta=JSON.parse(new TextDecoder().decode(entries.get('session.json')));
 assert.equal(meta.tracks.length,2);
 assert.ok(!('apsLazyPiece' in meta.tracks[0])&&!('apsLazyLoaded' in meta.tracks[0]),'o estado preguiçoso não vai para o session.json');
 const saved0=entries.get(meta.tracks[0].file);
 assert.deepEqual([...saved0],[...original],'a pista NÃO carregada é salva com os bytes do arquivo original, não com o placeholder');
 const saved1=entries.get(meta.tracks[1].file);
 assert.equal(new TextDecoder().decode(saved1),'decoded-wav:24000','a pista já carregada é salva do buffer decodificado, como sempre');
 // apsTrackFileBytes: preguiçosa → bytes do arquivo; carregada → null
 const raw=await e.run('apsTrackFileBytes(tracks[0])');
 assert.deepEqual([...raw],[...original]);
 assert.equal(await e.run('apsTrackFileBytes(tracks[1])'),null);
});
