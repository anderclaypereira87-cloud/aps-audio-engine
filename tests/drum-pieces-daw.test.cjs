// Teste da entrega Bateria por peça → DAW e → editor MIDI (pedido do dono,
// 26/12/2026; especificação refinada em 28/12/2026):
// - "Abrir peças na DAW": grava os WAVs das peças (renderizadas com o kit, o
//   estilo e os timbres escolhidos na tela) no banco próprio
//   (aps-drum-pieces-transfer-v1), SEM MIDI (midi: null). A DAW consome a
//   entrega uma única vez e cria uma pista de áudio por peça, nomeada.
// - "Abrir MIDI no editor": grava SÓ o MIDI (o mesmo do "Baixar MIDI", com
//   os golpes ORIGINAIS detectados, sem quantizar) no banco do MIDI e
//   Sampler (aps-midi-file-transfer-v1), junto com o kit escolhido na tela,
//   e navega DIRETO para midi-sampler.html?importMidi=1 — as notas abrem no
//   piano roll com o som desse kit. (Até 28/12/2026 este botão mandava
//   peças+MIDI para a DAW, que só mostrava um aviso com o botão "Corrigir
//   golpes"; a especificação do dono manda abrir direto no ambiente MIDI.)
// A DAW continua aceitando entrega COM MIDI (fluxo combinado do separador):
// guarda o MIDI em aps-midi-file-transfer-v1 e mostra o aviso de correção;
// sem MIDI, não mostra o aviso e descarta um MIDI pendente antigo.
// Sem resultado gerado, nada é gravado nem navegado.
// Rodar com: node tests/drum-pieces-daw.test.cjs
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'..');
const bateriaHtml=fs.readFileSync(path.join(root,'separador-bateria.html'),'utf8');
const dawHtml=fs.readFileSync(path.join(root,'daw.html'),'utf8');
const samplerHtml=fs.readFileSync(path.join(root,'midi-sampler.html'),'utf8');
const samplerJs=fs.readFileSync(path.join(root,'midi-sampler.js'),'utf8');
// separador-bateria.js é módulo ES: troca o import por uma referência ao
// contexto, como os demais testes fazem com trechos de página.
const bateria=fs.readFileSync(path.join(root,'separador-bateria.js'),'utf8')
 .replace(/^import \{pcmToWav,zipBlobs\} from .*$/m,'const {pcmToWav,zipBlobs}=window.__sepCore;');
// DAW: helpers resilientes + receptores (o trecho inclui apsReceiveStems,
// que nunca é chamado aqui, e o receptor novo apsReceiveDrumPieces).
const dawReceiver=dawHtml.slice(dawHtml.indexOf('function apsConnClosing'),dawHtml.indexOf('window.APSAudioEngine=window.Timbra;'));
// MIDI e Sampler: só o recebimento do MIDI da bateria vindo da DAW.
const samplerReceiver=samplerJs.slice(samplerJs.indexOf('async function apsReceiveDrumPiecesMidi'),samplerJs.lastIndexOf('})();'));
require(path.join(root,'aps-midi.js'));
const APSMidi=globalThis.APSMidi;
const PIECES_DB='aps-drum-pieces-transfer-v1';
const MIDI_DB='aps-midi-file-transfer-v1';
const STEMS_DB='aps-stems-transfer-v1';
const DRUMS_DB='aps-drums-handoff-v1';
const NAMES={kick:'Bumbo',snare:'Caixa',rim:'Rimshot',hat:'Chimbal fechado',open:'Chimbal aberto',tom1:'Tom 1',tom2:'Tom 2',floor:'Surdo',ride:'Ride',crash:'Crash',splash:'Splash'};
const flush=()=>new Promise(r=>setTimeout(r,200));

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
 const e={style:{},files:[],value:'60',textContent:'',innerHTML:'',hidden:false,disabled:false,checked:false,className:'',dataset:{},
  classList:{toggle(){},add(){},remove(){},contains:()=>false},_listeners:{},
  addEventListener(t,f){(e._listeners[t]??=[]).push(f);},
  dispatchEvent(ev){(e._listeners[ev.type]||[]).forEach(f=>f(ev));return true;},
  querySelector:()=>makeEl(),querySelectorAll:()=>[],append(){},appendChild(){},replaceChildren(){},scrollIntoView(){},closest:()=>null,setAttribute(){}};
 return e;
}
class FakeEvent{constructor(type){this.type=type;}}

/* ---------- Emissor: separador-bateria.js ---------- */
function sender(db,{kitValue=null}={}){
 const elements=new Map(),navigations=[];
 const el=id=>{if(!elements.has(id))elements.set(id,makeEl());return elements.get(id);};
 const location={search:'',pathname:'/separador-bateria.html',hash:''};
 Object.defineProperty(location,'href',{get:()=>navigations.at(-1)?.url||'https://apsaudio.com.br/separador-bateria.html',set:url=>navigations.push({url,commits:db.store(PIECES_DB).commits.length})});
 class FakeAudioContext{
  async decodeAudioData(){return {length:44100,sampleRate:44100,duration:1,numberOfChannels:1,getChannelData:()=>new Float32Array(44100)};}
 }
 const window={indexedDB:db.indexedDB,addEventListener(){},AudioContext:FakeAudioContext,
  APSDrumPieces:{NAMES,PIECES:Object.keys(NAMES),
   analyze:()=>[{piece:'kick',velocity:100,amplitude:1,confidence:1},{piece:'snare',velocity:90,amplitude:.8,confidence:1},{piece:'hat',velocity:70,amplitude:.5,confidence:1}],
   toMidi:()=>new Uint8Array([77,84,104,100,1,2,3])},
  APSDrumKitMap:{buildMap:()=>({kick:{files:[]},snare:{files:[]},hat:{files:[]}}),renderPieces:()=>({tracks:{kick:'KICK',snare:'SNARE',hat:'HAT'}})},
  APSDrumTimbre:{sanitizeTimbre:t=>({pitch:0,bass:0,mid:0,treble:0,volume:100,...t}),DEFAULT_TIMBRE:{pitch:0,bass:0,mid:0,treble:0,volume:100},STYLE_PRESETS:[],presetById:()=>({desc:''}),timbreForPreset:()=>({})},
  __sepCore:{pcmToWav:t=>new Blob(['wav:'+t],{type:'audio/wav'}),zipBlobs:async()=>new Blob([])}};
 const context=vm.createContext({console,Blob,File,Event:FakeEvent,URL,URLSearchParams,setTimeout,clearTimeout,
  document:{getElementById:el,querySelectorAll:()=>[],querySelector:sel=>String(sel).includes('kit')&&kitValue?{value:kitValue}:null,createElement:()=>makeEl(),body:{append(){}}},
  window,indexedDB:db.indexedDB,location,history:{replaceState(){}},
  fetch:async url=>{if(String(url).includes('kits.json'))return {ok:true,json:async()=>({})};throw Error('fetch inesperado: '+url);}});
 vm.runInContext(bateria,context);
 return {context,el,navigations,
  async generate(){
   el('drumsFile').files=[new File(['drums-original'],'farol_bateria.mp3',{type:'audio/mpeg'})];
   el('bpm').value='97';
   await vm.runInContext('main()',context);
  },
  send:editMidi=>vm.runInContext(`sendPiecesToDaw(${editMidi?'true':'false'})`,context),
  sendMidi:()=>vm.runInContext('sendMidiToSampler()',context)};
}

/* ---------- Receptor: daw.html ---------- */
function editor(db,{decodeFailure=0}={}){
 const elements=new Map(),history=[],decoded=[];
 const el=id=>{if(!elements.has(id))elements.set(id,makeEl());return elements.get(id);};
 el('projectName').value='';el('saveState').textContent='';
 el('apsDrumPiecesNotice').hidden=true;el('apsDrumPiecesMidiNotice').hidden=true;
 const context=vm.createContext({console,URL,indexedDB:db.indexedDB,
  window:{indexedDB:db.indexedDB,addEventListener(){}},MAX_SECONDS:600,MAX_BYTES:100_000_000,
  $:el,D:{infer:()=>'flat'},location:{href:'https://apsaudio.com.br/daw.html?modulo=mixagem&importDrumPieces=1&editMidi=1'},
  history:{replaceState(a,b,url){history.push(url);}},
  initAudio:()=>({createBuffer:(channels,length,sampleRate)=>({length,sampleRate,duration:length/sampleRate,numberOfChannels:channels,getChannelData:()=>new Float32Array(length)}),decodeAudioData:async bytes=>{decoded.push(new TextDecoder().decode(bytes));if(decoded.length===decodeFailure)throw Error('Codec inválido');return {length:4,duration:1,numberOfChannels:2};}}),
  stopPlayback(){},updateDuration(){},redraw(){},selectUI(){},report:e=>{throw e;},
  say:message=>{el('status').textContent=message;}});
 vm.runInContext('let tracks=[],selected=null,dirty=false,busy=false,notes=[],notesTrack=null;function guard(){return !busy;}function change(){dirty=true;}function memoryBytes(){return tracks.length*32;}function addTrack(name,buf,type,settings){const track={name,buf,type,...settings};tracks.push(track);selected=name;dirty=true;return track;}',context);
 vm.runInContext(dawReceiver,context);
 return {context,el,history,decoded,
  receive:()=>vm.runInContext('apsReceiveDrumPieces()',context),
  load:index=>vm.runInContext(`apsLoadLazyDrumPiece(tracks[${index}])`,context),
  state:()=>JSON.parse(vm.runInContext('JSON.stringify({tracks:tracks.map(t=>({name:t.name,type:t.type,trimOut:t.trimOut,lazyLoaded:!!t.apsLazyLoaded,lazyDuration:t.apsLazyPiece?.duration||0,hasLazyBlob:!!t.apsLazyPiece?.blob})),busy,dirty})',context))};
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
function seedPieces(db,{withMidi=true}={}){
 const wav=wavBlob;
 db.store(PIECES_DB).records.set('latest',{id:'entrega-1',name:'farol_bateria',bpm:97,
  pieces:[{id:'kick',name:'Bumbo.wav',type:'audio/wav',blob:wav('KICK')},
          {id:'snare',name:'Caixa.wav',type:'audio/wav',blob:wav('SNARE')},
          {id:'open',name:'Chimbal aberto.wav',type:'audio/wav',blob:wav('HAT')}],
  midi:withMidi?{name:'farol_bateria_bateria.mid',type:'audio/midi',blob:new Blob([new Uint8Array([77,84,104,100,9,9])],{type:'audio/midi'})}:null,
  createdAt:Date.now()});
}

/* ---------- Receptor do MIDI: midi-sampler.js ---------- */
function sampler(db,{search='?importMidi=1'}={}){
 const elements=new Map(),statuses=[];
 const el=id=>{if(!elements.has(id))elements.set(id,makeEl());return elements.get(id);};
 el('bpm').dataset={};
 // opções reais do seletor de instrumento (midi-sampler.html): o recebimento
 // só aceita o kit da entrega se ele existir nesta lista.
 el('inst').options=['drums:combo','drums:aps-studio','drums:aps-acustico','piano'].map(value=>({value}));
 const S={src:null,raw:[],notes:[],drumsMode:false};
 const context=vm.createContext({console,Blob,URL,URLSearchParams,setTimeout,clearTimeout,indexedDB:db.indexedDB,
  window:{indexedDB:db.indexedDB},location:{search},document:{getElementById:el},
  $:el,M:APSMidi,S,status:t=>statuses.push(t),
  applyQuant:()=>{S.notes=S.raw.map(n=>({...n}));}});
 vm.runInContext(samplerReceiver,context);
 return {context,el,S,statuses};
}

test('os botões novos moram na área de resultados e as versões de cache subiram',()=>{
 const panel=bateriaHtml.indexOf('id="resultsPanel"');
 const zip=bateriaHtml.indexOf('id="downloadZip"');
 const pieces=bateriaHtml.indexOf('id="openPiecesDaw"');
 const midi=bateriaHtml.indexOf('id="openMidiDaw"');
 assert.ok(panel>-1&&zip>panel&&pieces>zip&&midi>pieces,'os botões ficam dentro do painel de resultados, depois dos downloads');
 assert.match(bateriaHtml,/separador-bateria\.js\?v=117/);
 assert.match(samplerHtml,/midi-sampler\.js\?v=435/);
 assert.match(bateria,/PIECES_DAW_DB='aps-drum-pieces-transfer-v1'/);
 assert.match(dawHtml,/aps-drum-pieces-transfer-v1/);
 assert.match(dawHtml,/aps-midi-file-transfer-v1/);
 assert.match(samplerJs,/aps-midi-file-transfer-v1/);
});

test('emissor do botão de peças grava SÓ as peças (midi: null) no banco próprio e só navega depois do commit',async()=>{
 const db=database(),s=sender(db);
 await s.generate();
 await s.send(false);
 const row=db.store(PIECES_DB).records.get('latest');
 assert.ok(row,'a entrega precisa existir');
 assert.equal(row.name,'farol_bateria');
 assert.equal(row.bpm,97);
 assert.deepEqual(row.pieces.map(p=>p.id),['kick','snare','hat']);
 assert.deepEqual(row.pieces.map(p=>p.name),['Bumbo.wav','Caixa.wav','Chimbal fechado.wav']);
 assert.equal(await row.pieces[0].blob.text(),'wav:KICK');
 assert.equal(row.midi,null,'o botão "Abrir peças na DAW" NÃO entrega o MIDI junto');
 assert.equal(s.navigations.length,1);
 assert.match(s.navigations[0].url,/daw\.html\?modulo=mixagem&importDrumPieces=1$/);
 assert.equal(s.navigations[0].commits,1,'a navegação só acontece depois do commit');
 assert.equal(db.store(STEMS_DB).records.size,0,'o banco das pistas separadas não é tocado');
 assert.equal(db.store(DRUMS_DB).records.size,0,'o banco separador→peças não é tocado');
});

test('o botão do MIDI grava SÓ o MIDI no banco do editor, com o kit escolhido, e abre o MIDI e Sampler direto',async()=>{
 const db=database(),s=sender(db);
 await s.generate();
 await s.sendMidi();
 assert.equal(db.store(PIECES_DB).records.size,0,'o botão do MIDI NÃO grava a entrega das peças da DAW');
 const mrow=db.store(MIDI_DB).records.get('latest');
 assert.ok(mrow,'a entrega do MIDI precisa existir no banco do editor');
 assert.equal(mrow.name,'farol_bateria_bateria.mid');
 assert.equal(mrow.bpm,97);
 assert.deepEqual([...new Uint8Array(await mrow.blob.arrayBuffer())],[77,84,104,100,1,2,3],'é o mesmo MIDI do "Baixar MIDI" (golpes originais, sem quantizar)');
 assert.equal(mrow.kit,'drums:combo','sem kit marcado no teste, vale o "APS Completo" (os dois kits) = combo do sampler');
 assert.equal(s.navigations.length,1);
 assert.match(s.navigations[0].url,/midi-sampler\.html\?importMidi=1$/,'abre DIRETO no ambiente MIDI, sem passar pela DAW');
});

test('o kit escolhido no separador é o que acompanha a entrega do MIDI',async()=>{
 for(const [kitValue,esperado] of [['aps-studio','drums:aps-studio'],['aps-acustico','drums:aps-acustico'],['misto','drums:combo']]){
  const db=database(),s=sender(db,{kitValue});
  await s.generate();
  await s.sendMidi();
  assert.equal(db.store(MIDI_DB).records.get('latest')?.kit,esperado,'kit "'+kitValue+'" no separador vira "'+esperado+'" no sampler');
 }
});

test('sem resultado gerado, os botões não gravam nem navegam',async()=>{
 const db=database(),s=sender(db);
 await s.send(false);
 await s.sendMidi();
 assert.equal(s.navigations.length,0);
 assert.equal(db.store(PIECES_DB).records.size,0);
 assert.equal(db.store(MIDI_DB).records.size,0);
});

test('falha de armazenamento não navega e mantém o resultado na tela',async()=>{
 const db=database(),s=sender(db);
 await s.generate();
 db.failNextWrite=true;
 await s.send(false);
 assert.equal(s.navigations.length,0);
 assert.equal(db.store(PIECES_DB).records.size,0);
 assert.match(s.el('phase').textContent,/Não foi possível abrir na DAW/);
});

test('a DAW cria uma pista por peça, nomeada, sem decodificar no modo leve, consome uma vez e guarda o MIDI',async()=>{
 const db=database();seedPieces(db);
 const e=editor(db);
 await e.receive();
 const st=e.state();
 assert.deepEqual(st.tracks.map(t=>({name:t.name,type:t.type})),[{name:'Bumbo',type:'kick'},{name:'Caixa',type:'snare'},{name:'Chimbal aberto',type:'hat'}]);
 assert.deepEqual(st.tracks.map(t=>({trimOut:t.trimOut,lazyLoaded:t.lazyLoaded,lazyDuration:t.lazyDuration,hasLazyBlob:t.hasLazyBlob})),[
  {trimOut:1,lazyLoaded:false,lazyDuration:1,hasLazyBlob:true},
  {trimOut:1,lazyLoaded:false,lazyDuration:1,hasLazyBlob:true},
  {trimOut:1,lazyLoaded:false,lazyDuration:1,hasLazyBlob:true}]);
 assert.deepEqual(e.decoded,[],'a abertura no modo leve não decodifica nenhum WAV');
 assert.equal(e.el('projectName').value,'farol_bateria');
 assert.equal(db.store(PIECES_DB).records.get('latest'),undefined,'a entrega é consumida uma única vez');
 const mrow=db.store(MIDI_DB).records.get('latest');
 assert.ok(mrow,'o MIDI precisa ficar guardado para corrigir os golpes');
 assert.equal(mrow.name,'farol_bateria_bateria.mid');
 assert.equal(mrow.bpm,97);
 assert.deepEqual([...new Uint8Array(await mrow.blob.arrayBuffer())],[77,84,104,100,9,9]);
 assert.equal(e.el('apsDrumPiecesMidiNotice').hidden,false,'o aviso do MIDI aparece com o botão de corrigir');
 assert.ok(e.history.length&&!e.history.at(-1).includes('importDrumPieces')&&!e.history.at(-1).includes('editMidi'),'a URL é limpa após a importação');
 // segunda tentativa: nada para receber e nenhuma pista nova
 await assert.rejects(()=>e.receive(),/Não encontrei as peças da bateria/);
 assert.equal(e.state().tracks.length,3);
});

test('entrega sem MIDI abre só as peças, sem aviso de correção',async()=>{
 const db=database();seedPieces(db,{withMidi:false});
 const e=editor(db);
 await e.receive();
 assert.equal(e.state().tracks.length,3);
 assert.equal(db.store(MIDI_DB).records.size,0);
 assert.equal(e.el('apsDrumPiecesMidiNotice').hidden,true);
});

test('abertura simples depois de uma com MIDI esconde o aviso e descarta o MIDI pendente antigo',async()=>{
 const db=database();seedPieces(db);
 const e=editor(db);
 await e.receive();
 assert.equal(e.el('apsDrumPiecesMidiNotice').hidden,false,'a abertura com MIDI mostra o aviso de corrigir');
 assert.ok(db.store(MIDI_DB).records.get('latest'),'o MIDI da primeira abertura fica pendente');
 // Segunda abertura na mesma sessão, agora SÓ com peças (entrega sem MIDI):
 seedPieces(db,{withMidi:false});
 await e.receive();
 assert.equal(e.state().tracks.length,6,'as peças das duas aberturas entram');
 assert.equal(e.el('apsDrumPiecesMidiNotice').hidden,true,'o aviso do MIDI antigo some na abertura simples');
 assert.equal(db.store(MIDI_DB).records.get('latest'),undefined,'o MIDI pendente antigo é descartado: não vaza para a abertura simples');
});

test('tocar numa peça decodifica só ela, uma única vez',async()=>{
 const db=database();seedPieces(db);
 const e=editor(db);
 await e.receive();
 await e.load(0);
 assert.equal(e.decoded.length,1);
 assert.match(e.decoded[0],/KICK/);
 let st=e.state();
 assert.deepEqual(st.tracks.map(t=>t.lazyLoaded),[true,false,false]);
 assert.equal(st.tracks[0].hasLazyBlob,false,'depois de carregar, a referência ao blob é liberada');
 await e.load(0);
 assert.equal(e.decoded.length,1,'a segunda seleção não decodifica de novo');
 st=e.state();
 assert.deepEqual(st.tracks.map(t=>t.lazyLoaded),[true,false,false]);
});

test('falha ao decodificar sob demanda mantém a peça preguiçosa para nova tentativa',async()=>{
 const db=database();seedPieces(db);
 const e=editor(db,{decodeFailure:2});
 await e.receive();
 await e.load(0);
 await assert.rejects(()=>e.load(1),/Não foi possível carregar a peça Caixa/);
 const st=e.state();
 assert.equal(st.tracks.length,3,'nenhuma pista some quando uma carga falha');
 assert.deepEqual(st.tracks.map(t=>t.lazyLoaded),[true,false,false]);
 assert.equal(st.tracks[1].hasLazyBlob,true,'o blob fica guardado para tentar de novo');
});

test('peça inválida na abertura desfaz tudo e preserva a entrega',async()=>{
 const db=database();seedPieces(db);
 const row=db.store(PIECES_DB).records.get('latest');
 row.pieces[1].blob=new Blob(['não é wav'],{type:'audio/wav'});
 const e=editor(db);
 await assert.rejects(()=>e.receive(),/Não foi possível identificar a duração da peça Caixa/);
 assert.equal(e.state().tracks.length,0,'rollback: nenhuma pista fica para trás');
 assert.ok(db.store(PIECES_DB).records.get('latest'),'a entrega fica preservada para tentar de novo');
 assert.equal(db.store(MIDI_DB).records.size,0);
 assert.deepEqual(e.decoded,[],'a abertura não decodifica nem para validar');
});

test('o MIDI e Sampler carrega os golpes da entrega no piano roll e consome uma vez',async()=>{
 const db=database();
 const bytes=APSMidi.toMidiFile([{start:0,end:.1,midi:36,vel:.9},{start:.5,end:.6,midi:38,vel:.8},{start:1,end:1.1,midi:42,vel:.7}],{bpm:120,drums:true,name:'farol'});
 db.store(MIDI_DB).records.set('latest',{id:'entrega-1',name:'farol_bateria_bateria.mid',bpm:97,blob:new Blob([bytes],{type:'audio/midi'}),createdAt:Date.now()});
 const s=sampler(db);
 await flush();
 assert.equal(s.S.raw.length,3);
 assert.deepEqual(s.S.raw.map(n=>n.midi),[36,38,42]);
 assert.equal(s.S.drumsMode,true);
 assert.equal(Number(s.el('bpm').value),97);
 assert.equal(s.el('inst').value,'drums:aps-studio');
 assert.equal(Number(s.el('strength').value),0,'a abertura NÃO quantiza: a força entra em 0% (a quantização é etapa separada, se o dono quiser)');
 assert.deepEqual(s.S.notes.map(n=>n.start),s.S.raw.map(n=>n.start),'as notas abrem nos tempos ORIGINAIS detectados, sem deslocar nenhum golpe');
 assert.equal(db.store(MIDI_DB).records.get('latest'),undefined,'a entrega do MIDI é consumida uma única vez');
 assert.ok(s.statuses.some(t=>/MIDI da bateria carregado/.test(t)));
});

test('o sampler abre com o kit que veio na entrega (o escolhido no separador)',async()=>{
 const db=database();
 const bytes=APSMidi.toMidiFile([{start:0,end:.1,midi:36,vel:.9}],{bpm:120,drums:true,name:'farol'});
 db.store(MIDI_DB).records.set('latest',{id:'entrega-2',name:'farol_bateria_bateria.mid',bpm:97,kit:'drums:combo',blob:new Blob([bytes],{type:'audio/midi'}),createdAt:Date.now()});
 const s=sampler(db);
 await flush();
 assert.equal(s.el('inst').value,'drums:combo','o som carregado no piano roll é o kit escolhido no separador');
});

test('kit desconhecido na entrega não quebra a abertura: cai para o kit de estúdio',async()=>{
 const db=database();
 const bytes=APSMidi.toMidiFile([{start:0,end:.1,midi:36,vel:.9}],{bpm:120,drums:true,name:'farol'});
 db.store(MIDI_DB).records.set('latest',{id:'entrega-3',name:'farol_bateria_bateria.mid',bpm:97,kit:'drums:kit-que-nao-existe',blob:new Blob([bytes],{type:'audio/midi'}),createdAt:Date.now()});
 const s=sampler(db);
 await flush();
 assert.equal(s.el('inst').value,'drums:aps-studio');
 assert.equal(s.S.raw.length,1,'as notas carregam mesmo com kit inválido na entrega');
});

test('sem o parâmetro importMidi, o sampler não consome a entrega',async()=>{
 const db=database();
 db.store(MIDI_DB).records.set('latest',{id:'entrega-1',name:'x.mid',bpm:120,blob:new Blob([new Uint8Array([1])],{type:'audio/midi'}),createdAt:Date.now()});
 const s=sampler(db,{search:''});
 await flush();
 assert.ok(db.store(MIDI_DB).records.get('latest'),'a entrega fica intacta sem ?importMidi=1');
 assert.equal(s.S.raw.length,0);
});
