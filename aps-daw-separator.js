/* APS — Separador DENTRO da DAW (substitui a biblioteca de loops, decisão
 * do dono de 29/12/2026: "no lugar desses loops tu coloca separador, que a
 * pessoa já separa, já aperta e já fica na própria DAW").
 *
 * A pessoa escolhe uma pista do projeto (ou importa um áudio ali mesmo) e:
 *  - "Separar pistas (nuvem)": usa o MESMO serviço e o mesmo contrato do
 *    separador (proxy aps-mvsep → MVSEP, sep_type 20; cota 'separacoes'
 *    conferida antes e debitada depois, via APSQuota — dono nunca é
 *    debitado; pedido salvo na mesma chave localStorage do separador, para
 *    uma página poder retomar o pedido da outra);
 *  - "Abrir bateria por peças (neste aparelho)": os mesmos módulos da tela
 *    de peças (aps-drum-pieces.js detecta os golpes; aps-drum-kit-map.js
 *    recria as peças com os kits do APS; kit padrão APS Completo).
 * O resultado NÃO sai da DAW: ele é entregue pelos MESMOS canais que as
 * telas separadas já usam — as entregas em IndexedDB (aps-stems-transfer-v1
 * e aps-drum-pieces-transfer-v1) seguidas dos eventos que os receptores da
 * própria DAW já escutam ('aps:import-transferred-stems' e
 * 'aps:import-drum-pieces'). Quem adiciona as pistas ao projeto aberto é o
 * receptor provado da DAW, no modo leve, como nas entregas de fora.
 *
 * A separação usa o áudio INTEIRO da pista escolhida (sem o recorte
 * início/fim dela) e as pistas novas entram no começo do projeto, igual às
 * entregas atuais do separador. */
(function(root){
'use strict';
const PROXY='https://aps-mvsep.aps-audio.workers.dev';
const PENDING_JOB_KEY='aps_mvsep_pending_v1';
const STEM_MAP={
 vocals:{name:'Voz',icon:'🎤'},
 drums:{name:'Bateria',icon:'🥁'},
 bass:{name:'Baixo',icon:'🎸'},
 guitar:{name:'Guitarra',icon:'🎵'},
 piano:{name:'Piano/Teclado',icon:'🎹'},
 other:{name:'Outros',icon:'🎼'}
};
const EXTRA_STEMS=['guitar','piano'];
const STEM_ORDER=['vocals','drums','bass','guitar','piano','other'];
const UPLOAD_DIRECT_LIMIT_BYTES=40*1024*1024;

function mapStem(name){
 const n=(name||'').toLowerCase();
 if(n.includes('vocal')||n.includes('voz'))return 'vocals';
 if(n.includes('drum')||n.includes('bateria'))return 'drums';
 if(n.includes('bass')||n.includes('baixo'))return 'bass';
 if(n.includes('guitar')||n.includes('guitarra'))return 'guitar';
 if(n.includes('piano')||n.includes('teclado'))return 'piano';
 if(n.includes('other')||n.includes('outro'))return 'other';
 return null;
}
function instrumentsForMode(mode){
 return mode==='6'?STEM_ORDER.slice():STEM_ORDER.filter(id=>!EXTRA_STEMS.includes(id));
}
const STEM_EXTENSIONS={'audio/mpeg':'mp3','audio/wav':'wav','audio/x-wav':'wav','audio/flac':'flac','audio/mp4':'m4a','audio/ogg':'ogg','audio/webm':'webm'};
function stemFileEntry(id,blob){
 if(!STEM_MAP[id]||!blob)return null;
 const mime=(blob.type||'').split(';')[0].toLowerCase();
 const ext=STEM_EXTENSIONS[mime]||'mp3';
 return {id,name:STEM_MAP[id].name+'.'+ext,type:STEM_EXTENSIONS[mime]?mime:'audio/mpeg',blob};
}
/* Monta a linha da entrega de pistas (mesmo formato de separador.js). */
function buildStemsRow(name,blobsByStem,instruments){
 const stems=[];
 for(const id of instruments||[]){
  const entry=stemFileEntry(id,blobsByStem&&blobsByStem[id]);
  if(entry)stems.push(entry);
 }
 return {id:Date.now()+'-'+Math.random().toString(36).slice(2),name:String(name||'APS').replace(/\.[^.]+$/,''),stems,createdAt:Date.now()};
}
/* Monta a linha da entrega de peças (mesmo formato de separador-bateria.js). */
function buildPiecesRow(name,bpm,pieces,midi){
 return {id:Date.now()+'-'+Math.random().toString(36).slice(2),name:String(name||'bateria'),
  bpm:Math.max(40,Math.min(240,Number(bpm)||120)),pieces:pieces||[],midi:midi||null,createdAt:Date.now()};
}
const api={PROXY,PENDING_JOB_KEY,STEM_MAP,EXTRA_STEMS,STEM_ORDER,mapStem,instrumentsForMode,stemFileEntry,buildStemsRow,buildPiecesRow};
if(typeof module!=='undefined'&&module.exports){module.exports=api;return;}
if(!root.document)return;

/* ------------------------------ interface ------------------------------ */
const host=document.getElementById('apsSeparatorPanel');
const B=root.APSMixBridge;
if(!host||!B)return;
const $=id=>document.getElementById(id);
host.innerHTML=
 '<div class="ph"><div><h2>✂️ Separador</h2><p class="sub">Separe sem sair da DAW: escolha uma pista do projeto (ou importe um áudio), separe, e as pistas novas entram neste projeto.</p></div></div>'+
 '<div class="aps-sep">'+
 '<div class="aps-sep-row"><label>Fonte<select id="apsSepSource" aria-label="Fonte da separação"></select></label>'+
 '<input id="apsSepFile" type="file" accept="audio/*,.wav,.mp3,.m4a,.flac,.ogg,.opus" hidden></div>'+
 '<div class="aps-sep-row"><button type="button" id="apsSepCloud" class="accent">Separar pistas (nuvem)</button>'+
 '<label>Modo<select id="apsSepMode" aria-label="Modo da separação"><option value="4">4 pistas</option><option value="6">6 pistas</option></select></label>'+
 '<span class="sub" id="apsQuotaLine"></span></div>'+
 '<div class="aps-sep-row"><button type="button" id="apsSepDrums">🥁 Abrir bateria por peças (neste aparelho)</button>'+
 '<label>Kit<select id="apsSepKit" aria-label="Kit da bateria"><option value="misto">APS Completo</option><option value="aps-acustico">APS Acústico</option><option value="aps-studio">APS Studio</option></select></label></div>'+
 '<p class="sub" id="apsSepStatus" role="status">Escolha uma pista do projeto ou importe um áudio para separar. A bateria por peças usa a fonte como pista de bateria.</p>'+
 '<div class="aps-sep-row"><button type="button" id="apsSepStop" class="mini" hidden>Parar de acompanhar (o pedido continua no serviço)</button></div>'+
 '</div>';
const style=document.createElement('style');
style.textContent='.aps-sep{display:grid;gap:10px}.aps-sep-row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}.aps-sep select{max-width:100%;padding:7px;border-radius:7px;background:#242d39;color:#fff;border:1px solid #484e60}';
document.head.append(style);

const sel=$('apsSepSource'),fileInput=$('apsSepFile'),statusEl=$('apsSepStatus');
let importedFile=null,working=false,controller=null,kitsJsonCache=null;
function status(msg,bad){statusEl.textContent=msg;statusEl.style.color=bad?'#ffb1aa':'';}
function setWorking(on){
 working=on;
 $('apsSepCloud').disabled=on;$('apsSepDrums').disabled=on;sel.disabled=on;
 $('apsSepStop').hidden=!on;
}
function refreshSources(){
 const current=sel.value;
 sel.innerHTML='';
 const tracks=B.list();
 if(!tracks.length){
  const o=document.createElement('option');o.value='';o.textContent='(nenhuma pista no projeto ainda)';sel.append(o);
 }else{
  for(const t of tracks){
   const o=document.createElement('option');o.value='track:'+t.id;o.textContent='Pista: '+t.name;sel.append(o);
  }
 }
 const oi=document.createElement('option');oi.value='import';oi.textContent='📁 Importar um áudio…';sel.append(oi);
 if(importedFile){const of=document.createElement('option');of.value='file';of.textContent='Arquivo: '+importedFile.name;sel.append(of);}
 if([...sel.options].some(o=>o.value===current))sel.value=current;
 else if(importedFile)sel.value='file';
}
sel.addEventListener('change',()=>{if(sel.value==='import'){fileInput.click();}});
fileInput.addEventListener('change',()=>{
 const f=fileInput.files&&fileInput.files[0];
 if(f){importedFile=f;refreshSources();sel.value='file';status('Fonte: '+f.name+'. Toque em separar.');}
 fileInput.value='';
});
sel.addEventListener('focus',refreshSources);
refreshSources();
if(root.APSQuota&&root.APSQuota.renderBalance)root.APSQuota.renderBalance($('apsQuotaLine')).catch(()=>{});

/* --------------------------- fonte → áudio --------------------------- */
let sepCorePromise=null;
function loadSepCore(){
 if(!sepCorePromise)sepCorePromise=import('./aps-sep-core.js');
 return sepCorePromise;
}
function createDecodeContext(){
 if(root.OfflineAudioContext)return new root.OfflineAudioContext(2,44100,44100);
 const AC=root.AudioContext||root.webkitAudioContext;
 return AC?new AC({sampleRate:44100}):null;
}
async function sourceBuffer(){
 if(sel.value==='file'&&importedFile){
  const ctx=createDecodeContext();
  if(!ctx)throw Error('Este navegador não consegue ler arquivos de áudio.');
  try{return await ctx.decodeAudioData(await importedFile.arrayBuffer());}
  finally{if(ctx.close)try{await ctx.close();}catch{}}
 }
 if(sel.value&&sel.value.startsWith('track:')){
  const id=sel.value.slice(6);
  await B.ensureLazy(id);
  const buf=B.buffer(id);
  if(!buf)throw Error('Não consegui acessar o áudio dessa pista.');
  return buf;
 }
 throw Error('Escolha uma pista do projeto ou importe um áudio primeiro.');
}
async function sourceFile(){
 if(sel.value==='file'&&importedFile)return importedFile;
 const buf=await sourceBuffer();
 const core=await loadSepCore();
 const L=buf.getChannelData(0),R=buf.numberOfChannels>1?buf.getChannelData(1):L;
 const blob=core.pcmToWav(L,R,buf.sampleRate);
 const track=B.list().find(t=>'track:'+t.id===sel.value);
 const name=(track?track.name:'pista').replace(/\.[^.]+$/,'');
 return new File([blob],name+'.wav',{type:'audio/wav'});
}
function sourceName(){
 if(sel.value==='file'&&importedFile)return importedFile.name.replace(/\.[^.]+$/,'');
 const track=B.list().find(t=>'track:'+t.id===sel.value);
 return (track?track.name:'pista').replace(/\.[^.]+$/,'');
}

/* --------------------- entrega pelos canais da DAW --------------------- */
function openTransferDb(name){
 return new Promise((resolve,reject)=>{
  if(!root.indexedDB)return reject(Error('Este navegador não permite a transferência automática das pistas.'));
  const r=indexedDB.open(name,1);
  r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('sessions'))r.result.createObjectStore('sessions');};
  r.onsuccess=()=>{const conn=r.result;conn.onversionchange=()=>{try{conn.close();}catch{}};resolve(conn);};
  r.onerror=()=>reject(r.error);
  r.onblocked=()=>reject(Error('O acesso ao armazenamento local está bloqueado por outra aba do APS. Feche as outras abas do estúdio e tente novamente.'));
 });
}
async function putTransferRow(dbName,row){
 let db=await openTransferDb(dbName);
 const put=()=>new Promise((resolve,reject)=>{
  const tx=db.transaction('sessions','readwrite');
  tx.objectStore('sessions').put(row,'latest');
  tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||Error('Não foi possível salvar a entrega.'));
 });
 try{await put();}
 catch(e){
  if(!(e&&(e.name==='InvalidStateError'||/connection is closing/i.test(String(e.message||e)))))throw e;
  try{db.close();}catch{}
  db=await openTransferDb(dbName);
  await put();
 }finally{try{db.close();}catch{}}
}
async function deliverStems(row){
 await putTransferRow('aps-stems-transfer-v1',row);
 root.dispatchEvent(new CustomEvent('aps:import-transferred-stems'));
}
async function deliverPieces(row){
 await putTransferRow('aps-drum-pieces-transfer-v1',row);
 root.dispatchEvent(new CustomEvent('aps:import-drum-pieces'));
}

/* ------------------- separação na nuvem (mesmo contrato) ------------------- */
function readPendingJob(){
 try{
  const job=JSON.parse(localStorage.getItem(PENDING_JOB_KEY)||'null');
  if(job&&typeof job.hash==='string'&&job.hash&&typeof job.name==='string'&&Array.isArray(job.instruments)&&job.instruments.length&&job.instruments.every(id=>STEM_MAP[id])){
   job.mode=job.mode==='6'||job.mode==='4'?job.mode:(job.instruments.some(id=>EXTRA_STEMS.includes(id))?'6':'4');
   return job;
  }
 }catch{}
 return null;
}
function rememberJob(job){try{localStorage.setItem(PENDING_JOB_KEY,JSON.stringify(job));}catch{}}
function forgetJob(hash){
 try{
  const saved=JSON.parse(localStorage.getItem(PENDING_JOB_KEY)||'null');
  if(saved&&saved.hash===hash)localStorage.removeItem(PENDING_JOB_KEY);
 }catch{}
}
function ensureActive(signal){if(signal&&signal.aborted)throw signal.reason||new DOMException('Acompanhamento pausado.','AbortError');}
function waitForPoll(signal){
 ensureActive(signal);
 return new Promise((resolve,reject)=>{
  const stop=()=>{clearTimeout(timer);reject(signal.reason||new DOMException('Acompanhamento pausado.','AbortError'));};
  const timer=setTimeout(()=>{if(signal)signal.removeEventListener('abort',stop);resolve();},5000);
  if(signal)signal.addEventListener('abort',stop,{once:true});
 });
}
function elapsed(job){
 const seconds=Math.max(0,Math.floor((Date.now()-(job.createdAt||Date.now()))/1000));
 return Math.floor(seconds/60)+' min '+String(seconds%60).padStart(2,'0')+' s';
}
function showCloudStatus(data,job){
 const details=data.data||{};
 if(data.status==='waiting'){
  const order=Number(details.current_order);
  status('Na fila do serviço de separação'+(Number.isFinite(order)&&order>0?' · posição '+order:'')+' · '+elapsed(job)+' de espera.');
 }else if(data.status==='distributing'){status('Preparando o áudio para separar os instrumentos…');}
 else if(data.status==='merging'){status('Finalizando as pistas separadas…');}
 else if(data.status==='processing'){status('Separando os instrumentos… · '+elapsed(job)+' desde o envio.');}
 else throw Error('O serviço retornou um estado desconhecido. Seu pedido foi mantido para nova consulta.');
}
function formatMB(bytes){return (Number(bytes)/1048576).toFixed(1).replace('.',',');}
/* Arquivo grande: compacta para MP3 antes de enviar (mesma regra e mesmo
 * codificador do separador: APSShare.mp3, carregado pela DAW). */
async function prepareUploadFile(file,{signal}={}){
 if(!file||Number(file.size)<=UPLOAD_DIRECT_LIMIT_BYTES)return file;
 const help=' Tente enviar a música já em MP3 ou um arquivo menor.';
 const share=root.APSShare;
 if(!share||!share.mp3)throw Error('Este navegador não conseguiu preparar a versão compacta deste arquivo grande ('+formatMB(file.size)+' MB).'+help);
 status('Arquivo grande: compactando para enviar — o resultado da separação é o mesmo.');
 const ctx=createDecodeContext();
 if(!ctx)throw Error('Este navegador não consegue preparar a versão compacta de arquivos grandes ('+formatMB(file.size)+' MB).'+help);
 let buffer;
 try{buffer=await ctx.decodeAudioData(await file.arrayBuffer());}
 catch{throw Error('Não foi possível preparar a versão compacta deste arquivo grande ('+formatMB(file.size)+' MB) neste aparelho.'+help);}
 finally{if(ctx.close)try{await ctx.close();}catch{}}
 ensureActive(signal);
 const rates=buffer.duration>420?[192,160,128]:[320,192,128];
 let blob=null;
 for(const kbps of rates){
  ensureActive(signal);
  blob=await share.mp3(buffer,{kbps,onProgress:p=>status('Arquivo grande: compactando… '+Math.round(p*100)+'%')});
  if(blob&&blob.size&&blob.size<=UPLOAD_DIRECT_LIMIT_BYTES)break;
  blob=null;
 }
 ensureActive(signal);
 if(!blob)throw Error('Mesmo compactada, esta música continua grande demais para enviar ('+formatMB(file.size)+' MB).');
 return new File([blob],(file.name||'musica').replace(/\.[^.]+$/,'')+'.mp3',{type:'audio/mpeg'});
}
async function runCloud(file,mode,{signal}={}){
 let saved=readPendingJob();
 if(saved&&saved.status==='done'){
  /* Resultado já concluído e entregue uma vez: um toque novo é um pedido novo. */
  forgetJob(saved.hash);saved=null;
 }
 if(!saved){
  if(!file)throw Error('Escolha a fonte da separação primeiro.');
  const quotaMod=root.APSQuota;
  const gate=(quotaMod&&quotaMod.ensureStart)?await quotaMod.ensureStart():{ok:true};
  if(!gate.ok)throw Error(gate.message||'Separação não iniciada.');
  const uploadFile=await prepareUploadFile(file,{signal});
  status('Enviando a música para o serviço de separação…');
  const form=new FormData();
  form.append('audiofile',uploadFile,uploadFile.name);
  form.append('sep_type','20');
  if(mode==='6')form.append('add_opt1','2');
  form.append('output_format','0');
  const res=await fetch(PROXY+'/create',{method:'POST',body:form,signal});
  const created=await res.json().catch(()=>({}));
  if(!res.ok||!created.success||!created.data||!created.data.hash){
   const msg=created.data&&created.data.message||created.message||created.error||(created.errors&&created.errors[0])||'Erro ao enviar';
   throw Error(msg);
  }
  saved={hash:created.data.hash,name:file.name,instruments:instrumentsForMode(mode),mode,createdAt:Date.now()};
  rememberJob(saved);
 }else{
  status('Continuando a separação salva (pedido já enviado, sem reenviar a música)…');
 }
 const hash=saved.hash;
 let finalData;
 while(true){
  ensureActive(signal);
  const st=await fetch(PROXY+'/status?hash='+encodeURIComponent(hash),{signal});
  const data=await st.json().catch(()=>null);
  ensureActive(signal);
  if(data&&(data.status==='failed'||data.status==='not_found')){
   forgetJob(hash);
   throw Error((data.data&&data.data.message)||data.message||'O serviço não encontrou uma separação válida.');
  }
  if(!st.ok||!data||data.success===false)throw Error((data&&data.data&&data.data.message)||(data&&data.message)||'Não foi possível consultar a separação.');
  if(data.status==='done'){finalData=data;break;}
  showCloudStatus(data,saved);
  await waitForPoll(signal);
 }
 const files=(finalData.data&&finalData.data.files)||[];
 if(!Array.isArray(files)||!files.length)throw Error('A separação terminou, mas o serviço não retornou arquivos de áudio.');
 status('Baixando as pistas separadas…');
 const blobsByStem={};
 for(const f of files){
  if(!f.url)continue;
  const stem=mapStem(f.type||f.name||f.download);
  if(!stem)continue;
  ensureActive(signal);
  const audioRes=await fetch(PROXY+'/download?url='+encodeURIComponent(f.url),{signal});
  if(!audioRes.ok)throw Error('Não foi possível baixar a pista '+STEM_MAP[stem].name+' (HTTP '+audioRes.status+').');
  const blob=await audioRes.blob();
  ensureActive(signal);
  if(!blob.size)throw Error('O serviço retornou um arquivo vazio para a pista '+STEM_MAP[stem].name+'.');
  blobsByStem[stem]=blob;
 }
 if(!Object.keys(blobsByStem).length)throw Error('A separação terminou, mas os tipos de pista retornados pelo serviço não foram reconhecidos.');
 let charged=!!saved.charged;
 const quotaCharge=root.APSQuota;
 if(quotaCharge&&quotaCharge.chargeJob){
  try{const q=await quotaCharge.chargeJob(saved);if(q&&q.charged)charged=true;}catch(e){}
 }
 rememberJob({...saved,status:'done',charged});
 return {blobsByStem,saved};
}
$('apsSepCloud').addEventListener('click',async()=>{
 if(working)return;
 const pending=readPendingJob();
 setWorking(true);controller=new AbortController();
 try{
  const file=pending&&pending.status!=='done'?null:await sourceFile();
  const mode=pending&&pending.status!=='done'?pending.mode:$('apsSepMode').value;
  const {blobsByStem,saved}=await runCloud(file,mode,{signal:controller.signal});
  const row=buildStemsRow(saved.name,blobsByStem,saved.instruments);
  if(!row.stems.length)throw Error('Nenhuma pista reconhecida para abrir no projeto.');
  await deliverStems(row);
  status('✅ Separação pronta: '+row.stems.length+' pista(s) entraram neste projeto (toque numa pista para carregar o áudio dela).');
  if(root.APSQuota&&root.APSQuota.renderBalance)root.APSQuota.renderBalance($('apsQuotaLine')).catch(()=>{});
 }catch(e){
  if(e&&e.name==='AbortError')status('Acompanhamento pausado. O pedido continua no serviço e fica salvo: toque em Separar de novo para continuar de onde parou.');
  else status(e&&e.message?e.message:'Não foi possível separar agora.',true);
 }finally{controller=null;setWorking(false);}
});
$('apsSepStop').addEventListener('click',()=>{if(controller)controller.abort();});

/* ------------------- bateria por peças (neste aparelho) ------------------- */
const KIT_IDS={misto:['aps-acustico','aps-studio'],'aps-acustico':['aps-acustico'],'aps-studio':['aps-studio']};
async function loadKitSamples(ctx,map,neededPieces,onProgress){
 const decoded={},files=new Set();
 for(const p of neededPieces)for(const f of (map[p]&&map[p].files)||[])files.add(f);
 let done=0;
 for(const f of files){
  const res=await fetch('./'+f);
  if(!res.ok)throw Error('Não consegui carregar o sample acústico '+f+' (HTTP '+res.status+').');
  const b=await ctx.decodeAudioData(await res.arrayBuffer());
  decoded[f]=b.getChannelData(0).slice();
  done++;onProgress(done,files.size);
 }
 return decoded;
}
$('apsSepDrums').addEventListener('click',async()=>{
 if(working)return;
 const D=root.APSDrumPieces,K=root.APSDrumKitMap;
 if(!D||!K){status('Os módulos da bateria por peça não carregaram. Recarregue a página.',true);return;}
 setWorking(true);
 try{
  status('Lendo o áudio da fonte…');
  const buf=await sourceBuffer();
  const sr=buf.sampleRate,mono=new Float32Array(buf.length);
  for(let c=0;c<buf.numberOfChannels;c++){const d=buf.getChannelData(c);for(let i=0;i<buf.length;i++)mono[i]+=d[i]/buf.numberOfChannels;}
  status('Detectando os golpes de cada peça…');
  await new Promise(r=>setTimeout(r,30));
  const events=D.analyze(mono,sr,{sensitivity:60});
  if(!events.length)throw Error('Nenhum golpe foi detectado. Confira se a fonte é a pista de bateria (sensibilidade padrão 60, a mesma da tela de peças).');
  const kitIds=KIT_IDS[$('apsSepKit').value]||KIT_IDS.misto;
  kitsJsonCache=kitsJsonCache||await (await fetch('./kits/kits.json')).json();
  const map=K.buildMap(kitsJsonCache,kitIds);
  const ctx=createDecodeContext();
  if(!ctx)throw Error('Este navegador não consegue carregar os samples do kit.');
  let decoded;
  try{
   decoded=await loadKitSamples(ctx,map,[...new Set(events.map(e=>e.piece))],(done,total)=>status('Carregando os samples do kit… '+done+' de '+total));
  }finally{if(ctx.close)try{await ctx.close();}catch{}}
  status('Recriando cada peça com o kit escolhido…');
  const {tracks}=K.renderPieces(events,map,decoded,sr,buf.length,{});
  const core=await loadSepCore();
  const pieces=[];
  for(const [piece,track] of Object.entries(tracks)){
   pieces.push({id:piece,name:(D.NAMES[piece]||piece)+'.wav',type:'audio/wav',blob:core.pcmToWav(track,track,sr)});
  }
  if(!pieces.length)throw Error('Nenhuma peça pôde ser recriada com este kit.');
  const midi=new Blob([D.toMidi(events,B.bpm(),0)],{type:'audio/midi'});
  const row=buildPiecesRow(sourceName(),B.bpm(),pieces,{name:sourceName()+'_bateria.mid',type:'audio/midi',blob:midi});
  await deliverPieces(row);
  status('✅ Bateria aberta em '+pieces.length+' peças neste projeto ('+events.length+' golpes, kit '+$('apsSepKit').selectedOptions[0].textContent+'). O MIDI da bateria ficou guardado para corrigir os golpes.');
 }catch(e){
  status(e&&e.message?e.message:'Não foi possível abrir a bateria por peças.',true);
 }finally{setWorking(false);}
});
})(typeof self!=='undefined'?self:this);
