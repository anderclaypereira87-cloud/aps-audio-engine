// Teste do "Abrir tudo na DAW" (pedido do dono, 26/12/2026): no resultado do
// separador, um botão abre a separação COMPLETA na DAW de uma vez — os
// instrumentos (Voz, Baixo, Outros…) como pistas e a bateria aberta nas 11
// peças, cada uma na sua pista, para mixar de verdade. O separador roda a
// abertura em peças na própria página (módulos aps-drum-pieces.js +
// aps-drum-kit-map.js, kit padrão APS Completo) e grava UMA entrega
// combinada no banco das peças (aps-drum-pieces-transfer-v1, combined:true,
// com stems + peças + MIDI). A DAW estende o receptor das peças: instrumentos
// decodificados um a um; peças no MODO LEVE (não decodifica na abertura —
// cada peça carrega ao tocar nela). Se a abertura em peças falhar, a entrega
// cai para as pistas da separação, com a Bateria como pista única, e a DAW
// avisa — a separação principal nunca se perde.
// Rodar com: node tests/open-all-daw.test.cjs
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'..');
const separadorHtml=fs.readFileSync(path.join(root,'separador.html'),'utf8');
const separadorJs=fs.readFileSync(path.join(root,'separador.js'),'utf8');
const dawHtml=fs.readFileSync(path.join(root,'daw.html'),'utf8');
const dawReceiver=dawHtml.slice(dawHtml.indexOf('function apsConnClosing'),dawHtml.indexOf('window.APSAudioEngine=window.Timbra;'));
const PIECES_DB='aps-drum-pieces-transfer-v1';
const MIDI_DB='aps-midi-file-transfer-v1';
const STEMS_DB='aps-stems-transfer-v1';
const NAMES={kick:'Bumbo',snare:'Caixa',rim:'Rimshot',hat:'Chimbal fechado',open:'Chimbal aberto',tom1:'Tom 1',tom2:'Tom 2',floor:'Surdo',ride:'Ride',crash:'Crash',splash:'Splash'};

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
 const e={style:{},files:[],value:'',textContent:'',innerHTML:'',hidden:false,disabled:false,checked:false,className:'',dataset:{},
  classList:{toggle(){},add(){},remove(){},contains:()=>false},_listeners:{},
  addEventListener(t,f){(e._listeners[t]??=[]).push(f);},
  dispatchEvent(ev){(e._listeners[ev.type]||[]).forEach(f=>f(ev));return true;},
  querySelector:()=>makeEl(),querySelectorAll:()=>[],append(){},appendChild(){},replaceChildren(){},scrollIntoView(){},closest:()=>null,setAttribute(){}};
 return e;
}
class FakeEvent{constructor(type){this.type=type;}}

/* ---------- Emissor: separador.js ---------- */
function sender(db,{withModules=true}={}){
 const elements=new Map(),navigations=[];
 const el=id=>{if(!elements.has(id))elements.set(id,makeEl());return elements.get(id);};
 const location={search:'',pathname:'/separador.html',hash:''};
 Object.defineProperty(location,'href',{get:()=>navigations.at(-1)?.url||'https://apsaudio.com.br/separador.html',set:url=>navigations.push({url,commits:db.store(PIECES_DB).commits.length})});
 const checkedInputs=['vocals','drums','bass','other'].map(value=>({value,checked:true,disabled:false,closest:()=>({classList:{toggle(){}},hidden:false})}));
 class FakeAudioContext{
  async decodeAudioData(){return {length:44100,sampleRate:44100,duration:1,numberOfChannels:1,getChannelData:()=>new Float32Array(44100)};}
  close(){}
 }
 const window={indexedDB:db.indexedDB,addEventListener(){},AudioContext:FakeAudioContext,
  APSDrumPieces:withModules?{NAMES,PIECES:Object.keys(NAMES),
   analyze:()=>[{piece:'kick',velocity:100,time:0},{piece:'snare',velocity:90,time:.5},{piece:'hat',velocity:70,time:.25}],
   toMidi:()=>new Uint8Array([77,84,104,100,7,7])}:undefined,
  APSDrumKitMap:withModules?{buildMap:()=>({kick:{files:['kits/kick.wav']},snare:{files:['kits/snare.wav']},hat:{files:['kits/hat.wav']}}),
   renderPieces:()=>({tracks:{hat:new Float32Array(4),kick:new Float32Array(4),snare:new Float32Array(4)},choices:[]})}:undefined,
  __sepCore:{pcmToWav:t=>new Blob(['wav:'+t.length],{type:'audio/wav'}),zipBlobs:async()=>new Blob([])}};
 const document={getElementById:el,createElement:()=>makeEl(),body:{append(){}},
  querySelector:()=>null,
  querySelectorAll:sel=>{
   if(sel==='#instList input:checked'||sel==='#instList input')return checkedInputs;
   return [];
  }};
 const context=vm.createContext({console,Blob,File,Event:FakeEvent,URL,URLSearchParams,setTimeout,clearTimeout,
  document,window,indexedDB:db.indexedDB,location,history:{replaceState(){}},
  localStorage:{getItem:()=>null,setItem(){},removeItem(){}},
  navigator:{},Audio:class{play(){return Promise.resolve();}pause(){}},
  fetch:async url=>{
   const u=String(url);
   if(u.includes('kits/kits.json'))return {ok:true,json:async()=>({'aps-acustico':{},'aps-studio':{}})};
   if(u.startsWith('./kits/'))return {ok:true,arrayBuffer:async()=>new ArrayBuffer(16)};
   throw Error('fetch inesperado: '+u);
  }});
 vm.runInContext(separadorJs,context);
 const stem=id=>new Blob(['audio-'+id],{type:'audio/mpeg'});
 return {context,el,navigations,
  seedResult(){vm.runInContext(`resultBlobs={vocals:__b('vocals'),drums:__b('drums'),bass:__b('bass'),other:__b('other')};resultName='musica.wav';`,Object.assign(context,{__b:stem}));},
  openAll:()=>vm.runInContext('openAllInDaw()',context)};
}

/* ---------- Receptor: daw.html ---------- */
function editor(db){
 const elements=new Map(),history=[],decoded=[];
 const el=id=>{if(!elements.has(id))elements.set(id,makeEl());return elements.get(id);};
 el('projectName').value='';el('saveState').textContent='';
 el('apsDrumPiecesNotice').hidden=true;el('apsDrumPiecesMidiNotice').hidden=true;
 const context=vm.createContext({console,URL,indexedDB:db.indexedDB,
  window:{indexedDB:db.indexedDB,addEventListener(){}},MAX_SECONDS:600,MAX_BYTES:100_000_000,
  $:el,D:{infer:()=>'flat'},location:{href:'https://apsaudio.com.br/daw.html?modulo=mixagem&importDrumPieces=1&openAll=1'},
  history:{replaceState(a,b,url){history.push(url);}},
  initAudio:()=>({createBuffer:(channels,length,sampleRate)=>({length,sampleRate,duration:length/sampleRate,numberOfChannels:channels,getChannelData:()=>new Float32Array(length)}),decodeAudioData:async bytes=>{decoded.push(new TextDecoder().decode(bytes));return {length:4,duration:1,numberOfChannels:2};}}),
  stopPlayback(){},updateDuration(){},redraw(){},selectUI(){},report:e=>{throw e;},
  say:message=>{el('status').textContent=message;}});
 vm.runInContext('let tracks=[],selected=null,dirty=false,busy=false,notes=[],notesTrack=null;function guard(){return !busy;}function change(){dirty=true;}function memoryBytes(){return tracks.length*32;}function addTrack(name,buf,type,settings){const track={name,buf,type,...settings};tracks.push(track);selected=name;dirty=true;return track;}',context);
 vm.runInContext(dawReceiver,context);
 return {context,el,history,decoded,
  receive:()=>vm.runInContext('apsReceiveDrumPieces()',context),
  load:index=>vm.runInContext(`apsLoadLazyDrumPiece(tracks[${index}])`,context),
  state:()=>JSON.parse(vm.runInContext('JSON.stringify({tracks:tracks.map(t=>({name:t.name,type:t.type,lazyLoaded:!!t.apsLazyLoaded,hasLazyBlob:!!t.apsLazyPiece?.blob})),busy,dirty})',context))};
}
function wavBlob(label){
 const sampleRate=44100,channels=2,blockAlign=4,dataBytes=sampleRate*blockAlign; // 1 segundo
 const bytes=new Uint8Array(44+dataBytes),view=new DataView(bytes.buffer);
 const text=(offset,value)=>{for(let i=0;i<value.length;i++)bytes[offset+i]=value.charCodeAt(i);};
 text(0,'RIFF');view.setUint32(4,36+dataBytes,true);text(8,'WAVE');text(12,'fmt ');
 view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,channels,true);
 view.setUint32(24,sampleRate,true);view.setUint32(28,sampleRate*blockAlign,true);
 view.setUint16(32,blockAlign,true);view.setUint16(34,16,true);text(36,'data');view.setUint32(40,dataBytes,true);
 text(44,label);
 return new Blob([bytes],{type:'audio/wav'});
}
const stemRow=(id,name)=>({id,name:name+'.mp3',type:'audio/mpeg',blob:new Blob(['audio-'+id],{type:'audio/mpeg'})});
function seedCombined(db,{failed=false}={}){
 const stems=[stemRow('vocals','Voz'),stemRow('bass','Baixo'),stemRow('other','Outros')];
 if(failed)stems.push(stemRow('drums','Bateria'));
 db.store(PIECES_DB).records.set('latest',{id:'tudo-1',name:'musica',bpm:120,combined:true,piecesFailed:failed,
  stems,
  pieces:failed?[]:[{id:'kick',name:'Bumbo.wav',type:'audio/wav',blob:wavBlob('KICK')},
                     {id:'snare',name:'Caixa.wav',type:'audio/wav',blob:wavBlob('SNARE')}],
  midi:failed?null:{name:'musica_bateria.mid',type:'audio/midi',blob:new Blob([new Uint8Array([77,84,104,100,3,3])],{type:'audio/midi'})},
  createdAt:Date.now()});
}

test('o botão mora no painel de resultados, os módulos da bateria são carregados e as versões subiram',()=>{
 const panel=separadorHtml.indexOf('id="resultsPanel"');
 const daw=separadorHtml.indexOf('id="openDaw"');
 const all=separadorHtml.indexOf('id="openAllDaw"');
 assert.ok(panel>-1&&daw>panel&&all>daw,'o Abrir tudo na DAW fica no painel de resultados, depois do Abrir na DAW');
 assert.match(separadorHtml,/aps-drum-pieces\.js\?v=110/);
 assert.match(separadorHtml,/aps-drum-kit-map\.js\?v=120/);
 assert.match(separadorHtml,/separador\.js\?v=458/);
 assert.match(separadorJs,/ALL_DAW_DB='aps-drum-pieces-transfer-v1'/);
 assert.match(separadorJs,/combined:true/);
 assert.match(separadorJs,/importDrumPieces=1&openAll=1/);
 assert.match(dawHtml,/row\.combined===true/);
 assert.match(dawHtml,/Tudo aberto na DAW/);
});

test('emissor: entrega combinada única — instrumentos sem a bateria, peças em ordem, MIDI junto — e só navega após o commit',async()=>{
 const db=database(),s=sender(db);
 s.seedResult();
 await s.openAll();
 const row=db.store(PIECES_DB).records.get('latest');
 assert.ok(row,'a entrega combinada precisa existir');
 assert.equal(row.combined,true);
 assert.equal(row.piecesFailed,false);
 assert.equal(row.name,'musica');
 assert.deepEqual(row.stems.map(x=>x.id),['vocals','bass','other'],'a Bateria original NÃO entra como pista: ela entra aberta em peças');
 assert.deepEqual(row.stems.map(x=>x.name),['Voz.mp3','Baixo.mp3','Outros.mp3']);
 assert.deepEqual(row.pieces.map(p=>p.id),['kick','snare','hat'],'peças na ordem canônica do kit, não na ordem do render');
 assert.deepEqual(row.pieces.map(p=>p.name),['Bumbo.wav','Caixa.wav','Chimbal fechado.wav']);
 assert.equal(row.midi.name,'musica_bateria.mid');
 assert.deepEqual([...new Uint8Array(await row.midi.blob.arrayBuffer())],[77,84,104,100,7,7]);
 assert.equal(s.navigations.length,1);
 assert.match(s.navigations[0].url,/daw\.html\?modulo=mixagem&importDrumPieces=1&openAll=1$/);
 assert.equal(s.navigations[0].commits,1,'a navegação só acontece depois do commit');
 assert.equal(db.store(STEMS_DB).records.size,0,'o banco das pistas separadas não é tocado: é UMA entrega só');
});

test('emissor: se a abertura em peças falhar, a entrega cai para as pistas com a Bateria única e o aviso marcado',async()=>{
 const db=database(),s=sender(db,{withModules:false});
 s.seedResult();
 await s.openAll();
 const row=db.store(PIECES_DB).records.get('latest');
 assert.ok(row,'mesmo com a falha, a entrega acontece');
 assert.equal(row.combined,true);
 assert.equal(row.piecesFailed,true);
 assert.deepEqual(row.pieces,[]);
 assert.equal(row.midi,null);
 assert.deepEqual(row.stems.map(x=>x.id),['vocals','bass','other','drums'],'a separação principal nunca se perde: a Bateria entra como pista única');
 assert.equal(s.navigations.length,1,'ainda navega para a DAW');
});

test('emissor: sem resultado, nada é gravado nem navegado; com falha de armazenamento, também não navega',async()=>{
 const db=database(),s=sender(db);
 await s.openAll();
 assert.equal(s.navigations.length,0);
 assert.equal(db.store(PIECES_DB).records.size,0);
 s.seedResult();
 db.failNextWrite=true;
 await s.openAll();
 assert.equal(s.navigations.length,0);
 assert.equal(db.store(PIECES_DB).records.size,0);
 assert.match(s.el('phase').textContent,/Não foi possível abrir tudo na DAW/);
});

test('receptor: a DAW abre instrumentos decodificados e peças no modo leve, consome uma vez e guarda o MIDI',async()=>{
 const db=database();seedCombined(db);
 const e=editor(db);
 await e.receive();
 const st=e.state();
 assert.deepEqual(st.tracks.map(t=>t.name),['Voz','Baixo','Outros','Bumbo','Caixa']);
 assert.deepEqual(e.decoded,['audio-vocals','audio-bass','audio-other'],'só os instrumentos são decodificados na abertura; as peças, não');
 assert.equal(st.tracks[3].lazyLoaded,false);
 assert.equal(st.tracks[3].hasLazyBlob,true,'a peça fica guardada para carregar sob demanda');
 assert.equal(st.tracks[4].lazyLoaded,false);
 assert.equal(db.store(PIECES_DB).records.get('latest'),undefined,'a entrega é consumida uma única vez');
 const mrow=db.store(MIDI_DB).records.get('latest');
 assert.ok(mrow,'o MIDI da bateria fica guardado para corrigir os golpes');
 assert.equal(mrow.name,'musica_bateria.mid');
 assert.match(e.el('status').textContent,/Tudo aberto na DAW: 3 instrumentos e 2 peças da bateria no modo leve/);
 assert.ok(e.history.length&&!e.history.at(-1).includes('importDrumPieces')&&!e.history.at(-1).includes('openAll'),'a URL é limpa após a importação');
 // tocar numa peça carrega só ela
 await e.load(3);
 assert.equal(e.decoded.length,4,'a peça carrega sob demanda, uma de cada vez');
 assert.equal(e.state().tracks[3].lazyLoaded,true);
 assert.equal(e.state().tracks[4].lazyLoaded,false);
 // segunda tentativa: nada para receber e nenhuma pista nova
 await assert.rejects(()=>e.receive(),/Não encontrei as peças da bateria|Não encontrei a separação completa/);
 assert.equal(e.state().tracks.length,5);
});

test('receptor: entrega combinada com piecesFailed abre as pistas com a Bateria única e avisa',async()=>{
 const db=database();seedCombined(db,{failed:true});
 const e=editor(db);
 await e.receive();
 assert.deepEqual(e.state().tracks.map(t=>t.name),['Voz','Baixo','Outros','Bateria']);
 assert.match(e.el('status').textContent,/A bateria não pôde ser aberta em peças desta vez e entrou como pista única/);
 assert.equal(db.store(MIDI_DB).records.size,0,'sem peças, sem MIDI');
 assert.equal(db.store(PIECES_DB).records.get('latest'),undefined);
});

test('receptor: entrega combinada vazia é recusada sem criar pistas',async()=>{
 const db=database();
 db.store(PIECES_DB).records.set('latest',{id:'tudo-0',name:'musica',bpm:120,combined:true,piecesFailed:false,stems:[],pieces:[],midi:null,createdAt:Date.now()});
 const e=editor(db);
 await assert.rejects(()=>e.receive(),/Não encontrei a separação completa/);
 assert.equal(e.state().tracks.length,0);
 assert.ok(db.store(PIECES_DB).records.get('latest'),'a entrega fica preservada');
});
