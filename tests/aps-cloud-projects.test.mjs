// node tests/aps-cloud-projects.test.mjs — testes das funções puras de aps-cloud-projects.js
import {createRequire} from 'module';import assert from 'assert';
const C=createRequire(import.meta.url)('../aps-cloud-projects.js');let n=0;const t=(name,f)=>{f();n++;console.log('ok',name);};

t('base64 ida e volta com todos os bytes',()=>{
  const a=new Uint8Array(256*3);for(let i=0;i<a.length;i++)a[i]=i%256;
  const back=C.b64ToBytes(C.bytesToB64(a));
  assert.deepEqual([...back],[...a]);
});
t('base64 ida e volta maior que o bloco interno',()=>{
  const a=new Uint8Array(200000);for(let i=0;i<a.length;i++)a[i]=(i*7)%251;
  const back=C.b64ToBytes(C.bytesToB64(a));
  assert.equal(back.length,a.length);assert.deepEqual([...back.subarray(0,64)],[...a.subarray(0,64)]);
  assert.deepEqual([...back.subarray(-64)],[...a.subarray(-64)]);
});
t('buildPayload monta o jsonb esperado',()=>{
  const p=C.buildPayload({b64:'QUJD',size:3,tracks:2});
  assert.equal(p.format,'APS');assert.equal(p.encoding,'base64');assert.equal(p.content,'QUJD');
  assert.equal(p.size,3);assert.equal(p.tracks,2);assert.equal(p.version,'2.3.0');
});
t('buildPayload rejeita conteúdo vazio',()=>assert.throws(()=>C.buildPayload({b64:''}),/vazio/));
t('parsePayload aceita o formato e rejeita estranhos',()=>{
  const p=C.buildPayload({b64:'QUJD',size:3,tracks:1});
  assert.equal(C.parsePayload(p).content,'QUJD');
  assert.throws(()=>C.parsePayload(null),/desconhecido/);
  assert.throws(()=>C.parsePayload({format:'OUTRO',encoding:'base64',content:'QUJD'}),/desconhecido/);
  assert.throws(()=>C.parsePayload({format:'APS',encoding:'base64',content:''}),/desconhecido/);
});
t('shouldSyncSilent: primeiro envio sempre; mesmo tamanho espera 5 min; tamanho novo envia',()=>{
  const now=1000000000;
  assert.equal(C.shouldSyncSilent(null,now,10),true);
  assert.equal(C.shouldSyncSilent({at:now-1000,size:10},now,10),false);
  assert.equal(C.shouldSyncSilent({at:now-C.SILENT_MIN_MS,size:10},now,10),true);
  assert.equal(C.shouldSyncSilent({at:now-1000,size:11},now,10),true);
});
t('mapa local lê/escreve e tolera lixo',()=>{
  let v=null;const store={getItem:()=>v,setItem:(k,x)=>{v=x;}};
  assert.deepEqual(C.readMap(store),{});
  C.writeMap(store,{a:{cloudId:'x',at:1,size:2}});
  assert.equal(C.readMap(store).a.cloudId,'x');
  v='{quebrado';assert.deepEqual(C.readMap(store),{});
});
t('constantes do desenho',()=>{
  assert.equal(C.TABLE,'aps_projects');
  assert.equal(C.MAX_BYTES,40*1024*1024);
});
console.log(`${n} testes ok`);
