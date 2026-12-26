// Regressão do bug ao vivo de 26/12/2026: a DAW mostrava "Abrindo pista
// separada: Voz…" e depois "Failed to execute 'transaction' on 'IDBDatabase':
// The database connection is closing." — nenhuma pista carregava.
// O mock de stems-transfer.test.cjs não modela fechamento de conexão
// (transaction() nunca lança depois de close()). Este arquivo usa um modelo
// fiel ao navegador: cada open() devolve uma conexão NOVA e transaction()
// numa conexão fechando/fechada lança InvalidStateError, como no Chrome.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'..');
const separator=fs.readFileSync(path.join(root,'separador.js'),'utf8');
const daw=fs.readFileSync(path.join(root,'daw.html'),'utf8');
// Fatia larga (de "let apsReceivingStems" ao fim do receptor das peças): o
// receptor de pistas agora usa os helpers do modo leve generalizado,
// definidos adiante no arquivo — recorte equivalente ao das suítes
// drum-pieces-daw/open-all-daw.
const receiver=daw.slice(daw.indexOf('let apsReceivingStems=false;'),daw.indexOf('window.APSAudioEngine=window.Timbra;'));
const ids=['vocals','drums','bass','other'];
const blob=id=>new Blob([new TextEncoder().encode('audio-original-'+id)],{type:'audio/mpeg'});

function closingError(){const e=new Error("Failed to execute 'transaction' on 'IDBDatabase': The database connection is closing.");e.name='InvalidStateError';return e;}

function database(){
 const records=new Map(),commits=[];
 const fixture={records,commits,failNextWrite:false,connections:[],poisonNextOpen:false,killDuringDecode:false};
 function makeConnection(){
  const conn={closed:false,objectStoreNames:{contains:()=>true},createObjectStore(){},
   close(){conn.closed=true;},
   transaction(name,mode='readonly'){
    if(conn.closed)throw closingError();
    const tx={},copy=new Map(records),writes=[];let pending=0,finished=false;
    const fail=mode==='readwrite'&&fixture.failNextWrite;if(fail)fixture.failNextWrite=false;
    function request(action){
     const r={};pending++;
     queueMicrotask(()=>{
      r.result=action();r.onsuccess?.();pending--;
      queueMicrotask(()=>{
       if(pending||finished)return;finished=true;
       if(fail){tx.error=Error('Armazenamento cheio');tx.onabort?.();return;}
       if(mode==='readwrite'){records.clear();for(const [k,v] of copy)records.set(k,v);commits.push(writes);}
       tx.oncomplete?.();
      });
     });return r;
    }
    tx.objectStore=()=>({get:key=>request(()=>structuredClone(copy.get(key))),put:(value,key)=>request(()=>{copy.set(key,structuredClone(value));writes.push('put');}),delete:key=>request(()=>{copy.delete(key);writes.push('delete');})});
    return tx;
   }};
  fixture.connections.push(conn);
  return conn;
 }
 // Simula o navegador fechando as conexões abertas (versionchange/onclose).
 fixture.killOpenConnections=()=>{for(const conn of fixture.connections){if(!conn.closed){conn.closed=true;conn.onversionchange?.();conn.onclose?.();}}};
 fixture.indexedDB={open(){const r={};queueMicrotask(()=>{const conn=makeConnection();if(fixture.poisonNextOpen){fixture.poisonNextOpen=false;conn.closed=true;}r.result=conn;r.onsuccess?.();});return r;}};
 return fixture;
}
function ui(){
 const elements=new Map();
 const el=id=>{if(!elements.has(id))elements.set(id,{style:{},files:[],value:'',textContent:'',hidden:true,disabled:false,addEventListener(){}});return elements.get(id);};
 return {el};
}
function sender(db,selected=ids){
 const {el}=ui(),downloads=[],navigations=[];
 const location={};Object.defineProperty(location,'href',{get:()=>navigations.at(-1)?.url||'https://apsaudio.com.br/separador.html',set:url=>navigations.push({url,commits:db.commits.length})});
 const context=vm.createContext({console,Blob,URL,AbortController,DOMException,setTimeout,clearTimeout,
  localStorage:{getItem(){return null;}},document:{getElementById:el,querySelectorAll(){return selected.map(value=>({value,checked:true}));}},
  window:{indexedDB:db.indexedDB,addEventListener(){}},indexedDB:db.indexedDB,location,
  testBlobs:Object.fromEntries(ids.map(id=>[id,blob(id)])),testDownloads:downloads
 });
 vm.runInContext(separator,context);
 vm.runInContext('resultBlobs=testBlobs;resultName="Minha música.wav";download=(blob,name)=>testDownloads.push({blob,name});',context);
 return {context,el,downloads,navigations,open:()=>vm.runInContext('openInDaw()',context)};
}
function editor(db,{maxBytes=1_000_000,decodeFailure=0}={}){
 const {el}=ui(),decoded=[],history=[];el('projectName').value='Projeto vazio';el('saveState').textContent='Projeto aberto';
 const context=vm.createContext({console,URL,indexedDB:db.indexedDB,window:{indexedDB:db.indexedDB,addEventListener(){}},MAX_SECONDS:600,MAX_BYTES:maxBytes,
  $:el,D:{infer:id=>id,clamp:(v,a,b)=>Math.min(b,Math.max(a,v))},location:{href:'https://apsaudio.com.br/daw.html?modulo=gravacao&importStems=1&v=451'},
  history:{replaceState(a,b,url){history.push(url);}},
  initAudio:()=>({decodeAudioData:async bytes=>{decoded.push(new TextDecoder().decode(bytes));if(db.killDuringDecode&&decoded.length===1){db.killDuringDecode=false;db.killOpenConnections();}if(decoded.length===decodeFailure)throw Error('Codec inválido');return {length:4,duration:1,numberOfChannels:2};}}),
  stopPlayback(){},updateDuration(){},redraw(){},selectUI(){},say:message=>{el('status').textContent=message;}
 });
 vm.runInContext('let tracks=[],selected=null,dirty=false,busy=false,notes=[],notesTrack=null;function guard(){return !busy;}function memoryBytes(){return tracks.length*32;}function addTrack(name,buf,type,settings){tracks.push({name,buf,type,...settings});selected=name;dirty=true;}',context);
 vm.runInContext(receiver,context);
 return {context,el,decoded,history,receive:()=>vm.runInContext('apsReceiveStems()',context),state:()=>JSON.parse(vm.runInContext('JSON.stringify({tracks,busy,dirty,selected})',context))};
}

test('happy path still imports and consumes with per-open connections',async()=>{
 const db=database();await sender(db).open();const e=editor(db);await e.receive();
 assert.deepEqual(e.state().tracks.map(t=>t.name),['Voz','Bateria','Baixo','Outros']);
 assert.equal(db.records.has('latest'),false);
 assert.equal(e.state().busy,false);
});

test('import survives the browser closing the connection during decode (live bug)',async()=>{
 const db=database();await sender(db).open();db.killDuringDecode=true;
 const e=editor(db);await e.receive();
 assert.deepEqual(e.state().tracks.map(t=>t.name),['Voz','Bateria','Baixo','Outros']);
 assert.deepEqual(e.decoded,ids.map(id=>'audio-original-'+id));
 assert.equal(db.records.has('latest'),false);
 assert.equal(e.state().busy,false);
});

test('import survives a connection that is already closing at read time',async()=>{
 const db=database();await sender(db).open();db.poisonNextOpen=true;
 const e=editor(db);await e.receive();
 assert.equal(e.state().tracks.length,4);
 assert.equal(db.records.has('latest'),false);
});

test('a genuine storage failure on consume still rolls back and is not retried into a commit',async()=>{
 const db=database();await sender(db).open();db.failNextWrite=true;const e=editor(db);
 await assert.rejects(e.receive(),/Armazenamento cheio/);
 assert.equal(e.state().tracks.length,0);assert.equal(e.state().dirty,false);
 assert.ok(db.records.has('latest'));
 assert.equal(e.el('projectName').value,'Projeto vazio');
});

test('separator reopens and still commits when its first connection is closing',async()=>{
 const db=database();const s=sender(db);db.poisonNextOpen=true;await s.open();
 const row=db.records.get('latest');
 assert.ok(row);assert.deepEqual(row.stems.map(x=>x.id),ids);
 assert.equal(s.navigations.length,1);
 assert.match(s.navigations[0].url,/daw\.html\?modulo=gravacao&importStems=1/);
});

test('separator storage failure still does not navigate or retry into a commit',async()=>{
 const db=database();db.failNextWrite=true;const s=sender(db);await s.open();
 assert.equal(s.navigations.length,0);assert.equal(db.records.has('latest'),false);
 assert.match(s.el('phase').textContent,/Não foi possível abrir/);
});
