// Teste da entrega Separador → Bateria por peça (pedido do dono, 26/12/2026):
// dentro do ⚙ Avançado do separador, ao fim de uma separação com pista de
// Bateria, o botão "Abrir bateria por peça" grava o blob da bateria que já
// está em memória no IndexedDB (aps-drums-handoff-v1, padrão do "Abrir na
// DAW") e navega para separador-bateria.html, que consome a pista pendente
// UMA única vez e a deixa pronta para o "Abrir por peça" — sem baixar nem
// reenviar o arquivo. Sem o parâmetro ?importDrums=1, a tela da bateria
// segue funcionando sozinha, como sempre.
// Rodar com: node tests/drums-transfer.test.cjs
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'..');
const separator=fs.readFileSync(path.join(root,'separador.js'),'utf8');
const separatorHtml=fs.readFileSync(path.join(root,'separador.html'),'utf8');
const bateriaHtml=fs.readFileSync(path.join(root,'separador-bateria.html'),'utf8');
// separador-bateria.js é módulo ES: troca o import por uma referência ao
// contexto, como os demais testes fazem com trechos de página.
const bateria=fs.readFileSync(path.join(root,'separador-bateria.js'),'utf8')
 .replace(/^import \{pcmToWav,zipBlobs\} from .*$/m,'const {pcmToWav,zipBlobs}=window.__sepCore;');
const DRUMS_DB='aps-drums-handoff-v1';
const STEMS_DB='aps-stems-transfer-v1';
const ids=['vocals','drums','bass','other'];
const blob=id=>new Blob([new TextEncoder().encode('audio-original-'+id)],{type:'audio/mpeg'});
const flush=()=>new Promise(r=>setTimeout(r,150));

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
function label(){return {hidden:false,classList:{toggle(){},add(){},remove(){}}};}
function makeEl(){
 return {style:{},files:[],value:'',textContent:'',innerHTML:'',hidden:true,disabled:false,checked:false,
  classList:{toggle(){},add(){},remove(){},contains:()=>false},
  addEventListener(){},dispatchEvent(){return true;},remove(){},
  querySelector:()=>({}),querySelectorAll:()=>[],append(){},replaceChildren(){},scrollIntoView(){},closest:()=>label()};
}
function ui(){
 const elements=new Map();
 const el=id=>{if(!elements.has(id))elements.set(id,makeEl());return elements.get(id);};
 return {el};
}
function sender(db,{selected=ids,blobs=null}={}){
 const {el}=ui(),navigations=[];
 const location={search:'',pathname:'/separador.html',hash:''};
 Object.defineProperty(location,'href',{get:()=>navigations.at(-1)?.url||'https://apsaudio.com.br/separador.html',set:url=>navigations.push({url,drumsCommits:db.store(DRUMS_DB).commits.length})});
 const qsa=sel=>{
  if(sel==='#instList input:checked')return selected.map(value=>({value,checked:true}));
  if(sel==='#instList input')return ['vocals','drums','bass','guitar','piano','other'].map(value=>({value,checked:selected.includes(value),disabled:false,closest:()=>label()}));
  if(sel==='input[name="sepMode"]')return [{value:'4',checked:true,closest:()=>label()},{value:'6',checked:false,closest:()=>label()}];
  return [];
 };
 const context=vm.createContext({console,Blob,URL,URLSearchParams,AbortController,DOMException,setTimeout,clearTimeout,
  localStorage:{getItem(){return null;},setItem(){},removeItem(){}},
  document:{getElementById:el,querySelectorAll:qsa,createElement:()=>makeEl(),body:{append(){}}},
  window:{indexedDB:db.indexedDB,addEventListener(){}},indexedDB:db.indexedDB,location,history:{replaceState(){}},
  testBlobs:blobs||Object.fromEntries(ids.map(id=>[id,blob(id)]))
 });
 vm.runInContext(separator,context);
 vm.runInContext('resultName="Minha música.wav";',context);
 return {context,el,navigations,
  show:sel=>vm.runInContext(`showResult(testBlobs,${JSON.stringify(sel||selected)})`,context),
  open:()=>vm.runInContext('openDrumsPieces()',context)};
}
class FakeEvent{constructor(type){this.type=type;}}
class FakeDataTransfer{constructor(){this._files=[];this.items={add:f=>this._files.push(f)};}get files(){return this._files;}}
function receiver(db,{search='?importDrums=1'}={}){
 const elements=new Map(),history=[];
 const el=id=>{
  if(!elements.has(id)){
   const e={style:{},files:[],value:'60',textContent:'',innerHTML:'',hidden:false,disabled:false,
    classList:{toggle(){},add(){},remove(){},contains:()=>false},_listeners:{},
    addEventListener(t,f){(e._listeners[t]??=[]).push(f);},
    dispatchEvent(ev){(e._listeners[ev.type]||[]).forEach(f=>f(ev));return true;},
    querySelector:()=>null,closest:()=>null,append(){},replaceChildren(){},scrollIntoView(){}};
   elements.set(id,e);
  }
  return elements.get(id);
 };
 const window={indexedDB:db.indexedDB,addEventListener(){},
  APSDrumPieces:{NAMES:{},analyze:()=>[],toMidi:()=>new Uint8Array(0)},
  APSDrumKitMap:{buildMap:()=>({}),renderPieces:()=>({tracks:{}})},
  APSDrumTimbre:{sanitizeTimbre:t=>({...t}),DEFAULT_TIMBRE:{},STYLE_PRESETS:[],presetById:()=>({desc:''}),timbreForPreset:()=>({})},
  __sepCore:{pcmToWav:()=>new Blob([]),zipBlobs:async()=>new Blob([])}};
 const context=vm.createContext({console,Blob,File,Event:FakeEvent,DataTransfer:FakeDataTransfer,URL,URLSearchParams,setTimeout,clearTimeout,
  document:{getElementById:el,querySelectorAll:()=>[],querySelector:()=>null,createElement:()=>el('__created__'),body:{append(){}}},
  window,indexedDB:db.indexedDB,location:{search,pathname:'/separador-bateria.html',hash:''},
  history:{replaceState(a,b,url){history.push(url);}},fetch:async()=>{throw Error('fetch não esperado neste teste');}});
 vm.runInContext(bateria,context);
 return {context,el,history};
}
function seedPending(db,{ageMs=0}={}){
 db.store(DRUMS_DB).records.set('latest',{id:'teste-1',name:'Minha_musica_bateria.mp3',type:'audio/mpeg',blob:blob('drums'),createdAt:Date.now()-ageMs});
}

test('o botão mora dentro do ⚙ Avançado do separador e as versões de cache subiram',()=>{
 const detailsStart=separatorHtml.indexOf('<details>');
 const detailsEnd=separatorHtml.indexOf('</details>');
 const btn=separatorHtml.indexOf('id="openDrums"');
 assert.ok(detailsStart>-1&&btn>detailsStart&&btn<detailsEnd,'o botão precisa estar dentro do <details> do Avançado');
 assert.ok(!separatorHtml.slice(0,detailsStart).includes('openDrums'),'nada do fluxo novo fora do Avançado');
 assert.match(separatorHtml,/separador\.js\?v=456/);
 assert.match(bateriaHtml,/separador-bateria\.js\?v=112/);
 assert.match(separator,/DRUMS_HANDOFF_DB='aps-drums-handoff-v1'/);
 assert.match(bateria,/DRUMS_HANDOFF_DB='aps-drums-handoff-v1'/);
});

test('confirma o blob da bateria no banco próprio antes de navegar para a tela por peça',async()=>{
 const db=database(),s=sender(db);s.show();await s.open();
 const row=db.store(DRUMS_DB).records.get('latest');
 assert.ok(row,'a linha pendente precisa existir');
 assert.equal(await row.blob.text(),'audio-original-drums');
 assert.equal(row.type,'audio/mpeg');
 assert.match(row.name,/_bateria\.mp3$/);
 assert.ok(Date.now()-row.createdAt<60000);
 assert.equal(s.navigations.length,1);
 assert.match(s.navigations[0].url,/separador-bateria\.html\?importDrums=1/);
 assert.equal(s.navigations[0].drumsCommits,1,'a navegação só acontece depois do commit');
 assert.equal(db.store(STEMS_DB).records.size,0,'o banco da DAW não é tocado');
 assert.equal(db.store(STEMS_DB).commits.length,0);
});

test('o botão aparece no Avançado quando o resultado tem Bateria e some quando não tem',()=>{
 const db=database(),s=sender(db);
 s.show(['vocals','drums','bass','other']);
 assert.equal(s.el('openDrums').hidden,false);
 assert.equal(s.el('openDrumsNote').hidden,false);
 const s2=sender(database(),{blobs:{vocals:blob('vocals'),bass:blob('bass')}});
 s2.show(['vocals','bass']);
 assert.equal(s2.el('openDrums').hidden,true);
 assert.equal(s2.el('openDrumsNote').hidden,true);
});

test('sem pista de Bateria no resultado, a abertura não grava nem navega',async()=>{
 const db=database(),s=sender(db,{blobs:{vocals:blob('vocals')}});
 s.show(['vocals']);await s.open();
 assert.equal(s.navigations.length,0);
 assert.equal(db.store(DRUMS_DB).records.size,0);
});

test('falha de armazenamento não navega e mantém o resultado do separador',async()=>{
 const db=database();db.failNextWrite=true;
 const s=sender(db);s.show();await s.open();
 assert.equal(s.navigations.length,0);
 assert.equal(db.store(DRUMS_DB).records.size,0);
 assert.match(s.el('phase').textContent,/Não foi possível abrir a bateria por peça/);
 assert.equal(s.el('openDrums').disabled,false);
});

test('a tela por peça consome a pista pendente uma única vez e a deixa pronta',async()=>{
 const db=database();seedPending(db);
 const r=receiver(db);await flush();
 const row=db.store(DRUMS_DB).records.get('latest');
 assert.equal(row,undefined,'a pendência precisa ser consumida');
 const file=r.el('drumsFile').files[0];
 assert.ok(file,'o arquivo precisa estar carregado no passo 1');
 assert.equal(file.name,'Minha_musica_bateria.mp3');
 assert.equal(await file.text(),'audio-original-drums');
 assert.match(r.el('phase').textContent,/Bateria recebida do separador/);
 assert.match(r.el('chosen').textContent,/Minha_musica_bateria\.mp3/);
 assert.ok(r.history.length&&!r.history[0].includes('importDrums'),'a URL é limpa após a importação');
});

test('numa segunda visita, a mesma pista não é importada de novo',async()=>{
 const db=database();seedPending(db);
 receiver(db);await flush();
 const r2=receiver(db);await flush();
 assert.equal(r2.el('drumsFile').files.length,0);
 assert.match(r2.el('phase').textContent,/Não encontrei a bateria enviada do separador/);
});

test('sem o parâmetro de importação, a tela por peça não consome nada e segue manual',async()=>{
 const db=database();seedPending(db);
 const r=receiver(db,{search:''});await flush();
 assert.ok(db.store(DRUMS_DB).records.get('latest'),'a pendência fica intacta sem ?importDrums=1');
 assert.equal(r.el('drumsFile').files.length,0);
 assert.equal(r.el('phase').textContent,'');
});

test('pendência vencida é descartada com aviso, sem carregar arquivo',async()=>{
 const db=database();seedPending(db,{ageMs:31*60*1000});
 const r=receiver(db);await flush();
 assert.equal(db.store(DRUMS_DB).records.get('latest'),undefined);
 assert.equal(r.el('drumsFile').files.length,0);
 assert.match(r.el('phase').textContent,/expirou/);
});
