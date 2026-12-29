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
  assert.equal(C.PART_BYTES,6*1024*1024);
  assert.equal(C.MAX_TOTAL_BYTES,256*1024*1024);
});
t('planUpload: até 40 MB linha única; acima, em partes; teto total de 256 MB',()=>{
  assert.deepEqual(C.planUpload(1024),{mode:'single',total:1024,parts:1});
  assert.deepEqual(C.planUpload(C.MAX_BYTES),{mode:'single',total:C.MAX_BYTES,parts:1});
  const big=C.MAX_BYTES+1;
  assert.equal(C.planUpload(big).mode,'parts');
  assert.equal(C.planUpload(big).parts,Math.ceil(big/C.PART_BYTES));
  // O projeto único da Caravelas (~161 MB) cabe em partes, com folga.
  const caravelas=168642122+64*1024;
  assert.equal(C.planUpload(caravelas).mode,'parts');
  assert.equal(C.planUpload(caravelas).parts,27);
  assert.equal(C.planUpload(C.MAX_TOTAL_BYTES).mode,'parts');
  assert.equal(C.planUpload(C.MAX_TOTAL_BYTES+1).mode,'too-big');
  assert.throws(()=>C.planUpload(0),/vazio/);
});
t('splitChunks/joinChunks: ida e volta exata, último pedaço menor',()=>{
  const a=new Uint8Array(C.PART_BYTES*2+12345);for(let i=0;i<a.length;i++)a[i]=(i*13)%253;
  const chunks=C.splitChunks(a);
  assert.equal(chunks.length,3);
  assert.equal(chunks[0].length,C.PART_BYTES);
  assert.equal(chunks[1].length,C.PART_BYTES);
  assert.equal(chunks[2].length,12345);
  const back=C.joinChunks(chunks,a.length);
  assert.equal(back.length,a.length);
  assert.deepEqual([...back.subarray(0,64)],[...a.subarray(0,64)]);
  assert.deepEqual([...back.subarray(C.PART_BYTES-8,C.PART_BYTES+8)],[...a.subarray(C.PART_BYTES-8,C.PART_BYTES+8)]);
  assert.deepEqual([...back.subarray(-64)],[...a.subarray(-64)]);
});
t('joinChunks confere o total: falta parte ou sobra byte, ele recusa',()=>{
  const a=new Uint8Array(1000).fill(7);
  const chunks=C.splitChunks(a);
  assert.throws(()=>C.joinChunks(chunks,1001),/Faltam partes/);
  assert.throws(()=>C.joinChunks([new Uint8Array(600),new Uint8Array(600)],1000),/não conferem/);
});
t('splitChunks recusa o que passa do teto total',()=>{
  assert.throws(()=>C.splitChunks(new Uint8Array(C.MAX_TOTAL_BYTES+1)),/grande demais/);
});
t('buildManifest monta o manifesto e parsePayload o aceita',()=>{
  const m=C.buildManifest({size:168707658,tracks:14,partIds:['a','b','c']});
  assert.equal(m.format,'APS');assert.equal(m.kind,'aps-project');assert.equal(m.encoding,'base64-parts');
  assert.equal(m.size,168707658);assert.equal(m.tracks,14);assert.equal(m.parts,3);
  assert.deepEqual(m.partIds,['a','b','c']);
  assert.equal(C.parsePayload(m),m);
  assert.throws(()=>C.buildManifest({size:1,partIds:[]}),/sem partes/);
  assert.throws(()=>C.parsePayload({format:'APS',encoding:'base64-parts',size:10,partIds:[]}),/desconhecido/);
  assert.throws(()=>C.parsePayload({format:'APS',encoding:'base64-parts',size:0,partIds:['a']}),/desconhecido/);
});
t('buildPartPayload monta a parte e parsePayload a aceita como base64',()=>{
  const p=C.buildPartPayload({b64:'QUJD',index:2,of:27});
  assert.equal(p.kind,'aps-project-part');assert.equal(p.encoding,'base64');
  assert.equal(p.index,2);assert.equal(p.of,27);assert.equal(p.content,'QUJD');
  assert.equal(C.parsePayload(p).content,'QUJD');
  assert.throws(()=>C.buildPartPayload({b64:''}),/vazia/);
});
t('manifesto + partes remontam o .aps inteiro em base64',()=>{
  const a=new Uint8Array(C.PART_BYTES+999);for(let i=0;i<a.length;i++)a[i]=(i*29)%251;
  const chunks=C.splitChunks(a);
  const partIds=chunks.map((c,i)=>'id-'+i);
  const m=C.buildManifest({size:a.length,tracks:3,partIds});
  const back=C.joinChunks(m.partIds.map(id=>C.b64ToBytes(C.buildPartPayload({b64:C.bytesToB64(chunks[partIds.indexOf(id)]),index:0,of:chunks.length}).content)),m.size);
  assert.deepEqual([...back],[...a]);
});
console.log(`${n} testes ok`);
