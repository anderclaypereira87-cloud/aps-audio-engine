// APS Separador · MVSEP via Cloudflare Worker proxy
const PROXY = 'https://aps-mvsep.aps-audio.workers.dev';
const $=id=>document.getElementById(id);
let working=false,transferring=false,resultBlobs=null,player=null,activeController=null,pendingJob=null,resultName='',handedFile=null,waitingHandoff=null;
const PENDING_JOB_KEY='aps_mvsep_pending_v1';

const STEM_MAP={
 vocals:{name:'Voz',icon:'🎤'},
 drums:{name:'Bateria',icon:'🥁'},
 bass:{name:'Baixo',icon:'🎸'},
 guitar:{name:'Guitarra',icon:'🎵'},
 piano:{name:'Piano/Teclado',icon:'🎹'},
 other:{name:'Outros',icon:'🎼'}
};
// Pistas extras do modo 6 pistas (MVSEP sep_type 20 com add_opt1=2 → htdemucs_6s).
const EXTRA_STEMS=['guitar','piano'];
const SEP_MODE_KEY='aps_sep_mode_v1';
function selectedStemMode(){
 const radios=document.querySelectorAll?document.querySelectorAll('input[name="sepMode"]'):[];
 let mode='4';
 radios.forEach(r=>{if(r.checked&&(r.value==='6'||r.value==='4'))mode=r.value;});
 return mode;
}
function savedStemMode(){
 try{return localStorage.getItem(SEP_MODE_KEY)==='6'?'6':'4';}catch{return '4';}
}
function applyStemMode(mode,{save=false}={}){
 const m=mode==='6'?'6':'4';
 if(save){try{localStorage.setItem(SEP_MODE_KEY,m);}catch{}}
 document.querySelectorAll('input[name="sepMode"]').forEach(r=>{
  if(r.value!=='4'&&r.value!=='6')return;
  r.checked=r.value===m;
  r.closest('label')?.classList.toggle('active',r.checked);
 });
 document.querySelectorAll('#instList input').forEach(cb=>{
  if(!EXTRA_STEMS.includes(cb.value))return;
  cb.checked=m==='6';
  const lab=cb.closest('label');
  if(lab){lab.hidden=m!=='6';lab.classList.toggle('active',cb.checked);}
 });
 return m;
}

function phase(msg,percent,error=false){
 const el=$('phase');if(!el)return;
 el.textContent=msg;el.style.color=error?'#ffb4a8':'#dbcaab';
 if(percent!==undefined)$('bar').style.width=percent+'%';
}
function selectedInstruments(){
 return [...document.querySelectorAll('#instList input:checked')].map(cb=>cb.value);
}
function readPendingJob(){
 try{
  const job=JSON.parse(localStorage.getItem(PENDING_JOB_KEY)||'null');
  if(job&&typeof job.hash==='string'&&job.hash&&typeof job.name==='string'&&Array.isArray(job.instruments)&&job.instruments.length&&job.instruments.every(id=>STEM_MAP[id])){
   job.mode=job.mode==='6'||job.mode==='4'?job.mode:(job.instruments.some(id=>EXTRA_STEMS.includes(id))?'6':'4');
   return job;
  }
 }catch{}
 return pendingJob;
}
function rememberJob(job){
 pendingJob=job;
 try{localStorage.setItem(PENDING_JOB_KEY,JSON.stringify(job));}catch{}
 syncControls();
}
function forgetJob(hash){
 if(pendingJob?.hash===hash)pendingJob=null;
 try{
  const saved=JSON.parse(localStorage.getItem(PENDING_JOB_KEY)||'null');
  if(saved?.hash===hash)localStorage.removeItem(PENDING_JOB_KEY);
 }catch{}
}
function syncControls(){
 const saved=!!pendingJob;
 const completed=pendingJob?.status==='done';
 $('start').disabled=working||transferring;
 $('start').textContent=saved?(completed?'Reabrir resultado':'Continuar separação'):'♫ Separar agora';
 $('cancel').disabled=!working;
 $('song').disabled=working||saved||transferring;
 document.querySelectorAll('#instList input').forEach(cb=>{cb.disabled=working||saved||transferring;});
 document.querySelectorAll('input[name="sepMode"]').forEach(r=>{if(r.value==='4'||r.value==='6')r.disabled=working||saved||transferring;});
 const reset=$('newSeparation');if(reset){reset.hidden=!saved;reset.disabled=working||transferring;reset.textContent=completed?'Escolher outra música':'Escolher outra música (o pedido anterior continua no serviço)';}
 const note=$('pendingNote');if(note){
  note.hidden=!saved;
  note.textContent=completed?'Você pode reabrir as pistas neste aparelho, sem reenviar a música, enquanto o resultado estiver disponível no serviço.':'Seu pedido está salvo neste aparelho. Você pode voltar a esta página e tocar em Continuar separação, sem reenviar a música. Pausar o acompanhamento mantém o pedido na fila do serviço.';
 }
}
function ensureActive(signal){if(signal?.aborted)throw signal.reason||new DOMException('Acompanhamento pausado.','AbortError');}
function waitForPoll(signal){
 ensureActive(signal);
 return new Promise((resolve,reject)=>{
  const stop=()=>{clearTimeout(timer);reject(signal.reason||new DOMException('Acompanhamento pausado.','AbortError'));};
  const timer=setTimeout(()=>{signal?.removeEventListener('abort',stop);resolve();},5000);
  signal?.addEventListener('abort',stop,{once:true});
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
  const position=Number.isFinite(order)&&order>0?' · posição '+order:'';
  phase('Na fila do serviço de separação'+position+' · '+elapsed(job)+' de espera.',20);
 }else if(data.status==='distributing'){
  phase('Preparando o áudio para separar os instrumentos…',35);
 }else if(data.status==='merging'){
  phase('Finalizando as pistas separadas…',80);
 }else if(data.status==='processing'){
  phase('Separando os instrumentos… · '+elapsed(job)+' desde o envio.',55);
 }else{
  throw Error('O serviço retornou um estado desconhecido. Seu pedido foi mantido para nova consulta.');
 }
}
function stopPreview(){try{player?.pause();}catch{}player=null;}
async function preview(blob){stopPreview();const u=URL.createObjectURL(blob);const a=new Audio(u);player=a;a.onended=()=>URL.revokeObjectURL(u);await a.play();}
function download(blob,name){const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);}
function shareFileFor(blob,name){
 const type=(blob?.type||'').split(';')[0].toLowerCase()||'audio/mpeg';
 return new File([blob],name,{type});
}
function canShareResult(blob,name){
 try{
  if(!navigator.share||typeof navigator.canShare!=='function')return false;
  return navigator.canShare({files:[shareFileFor(blob,name)]});
 }catch{return false;}
}
async function shareResult(blob,name){
 const file=shareFileFor(blob,name);
 await navigator.share({files:[file],title:name});
}
function prefix(){return(resultName||$('song').files[0]?.name||handedFile?.name||'APS').replace(/\.[^.]+$/,'').replace(/[^a-z0-9_-]/gi,'_').slice(0,40)||'APS';}
function showResult(blobsByStem,selected=selectedInstruments()){
 const box=$('result');box.replaceChildren();
 let shown=0;
 // Modo 6 pistas: guitarra e piano entram no resultado se vieram do serviço,
 // mesmo que a caixa deles tenha sido desmarcada por restauração de pedido salvo.
 if(pendingJob?.mode==='6'){selected=[...new Set([...selected,...EXTRA_STEMS.filter(id=>blobsByStem[id])])];}
 selected.forEach(id=>{
  const info=STEM_MAP[id];if(!info||!blobsByStem[id])return;
  shown++;
  const card=document.createElement('div');card.className='resultcard';
  card.innerHTML=`<h3>${info.icon} ${info.name}</h3><label class="dawpick"><input type="checkbox" class="daw-sel" value="${id}" checked> Enviar à DAW</label><div class="buttons"><button class="listen">▶ Ouvir</button><button class="dl">↓ Baixar</button></div>`;
  card.querySelector('.listen').onclick=()=>preview(blobsByStem[id]).catch(e=>phase('Erro ao tocar: '+e.message,undefined,true));
  card.querySelector('.dl').onclick=()=>download(blobsByStem[id],prefix()+'_'+id+'.mp3');
  if(canShareResult(blobsByStem[id],prefix()+'_'+id+'.mp3')){
   const share=document.createElement('button');share.className='share';share.textContent='↗ Compartilhar';
   share.onclick=()=>shareResult(blobsByStem[id],prefix()+'_'+id+'.mp3').catch(e=>{if(e?.name!=='AbortError')phase('Erro ao compartilhar: '+e.message,undefined,true);});
   card.querySelector('.buttons').append(share);
  }
  if(id==='vocals'){
   const conv=document.createElement('button');conv.className='vozconv';conv.textContent='🎤 Converter com a minha voz';
   conv.onclick=()=>convertWithMyVoice(blobsByStem[id]).catch(e=>phase('Não foi possível enviar a voz ao Voz Studio: '+(e?.message||'tente novamente.'),undefined,true));
   card.append(conv);
  }
  box.append(card);
 });
 if(shown===0){
  phase('Separação concluída, mas nenhum arquivo reconhecido. Tente de novo.',100,true);
  return;
 }
 resultBlobs=blobsByStem;
 syncDrumsButton();
 $('resultsPanel').hidden=false;
 $('resultsPanel').scrollIntoView({behavior:'smooth'});
}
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
// Envio de arquivos grandes: o caminho navegador → Worker → MVSEP não aguenta
// corpos muito grandes. A borda da Cloudflare corta uploads acima de ~100 MB e
// o Worker carrega o corpo inteiro na memória (request.formData()) para montar
// um segundo envio ao MVSEP — duas cópias do arquivo. Na prática, um WAV de
// 110,8 MB falhou repetidamente com "Failed to fetch" a ~10% do envio, enquanto
// arquivos de ~53 MB passam. Acima do limiar abaixo, a página compacta a música
// para MP3 ANTES de enviar (lamejs via APSShare, o mesmo codificador que a DAW
// e a tela de bateria por peça já usam); o MVSEP devolve as pistas em MP3 de
// qualquer forma, então o resultado da separação é o mesmo.
const UPLOAD_DIRECT_LIMIT_BYTES=40*1024*1024;
function uploadNeedsCompaction(file){
 return !!file&&Number(file.size)>UPLOAD_DIRECT_LIMIT_BYTES;
}
function formatMB(bytes){return (Number(bytes)/1048576).toFixed(1).replace('.',',');}
async function ensureShareEncoder(){
 if(window.APSShare?.mp3)return window.APSShare;
 await new Promise((resolve,reject)=>{
  try{
   const s=document.createElement('script');
   s.src='./aps-share.js?v=270';
   s.onload=()=>resolve();
   s.onerror=()=>reject(Error('Não foi possível carregar o codificador MP3.'));
   (document.head||document.documentElement||document.body).appendChild(s);
  }catch(e){reject(e);}
 });
 if(window.APSShare?.mp3)return window.APSShare;
 throw Error('Codificador MP3 indisponível neste navegador.');
}
function createDecodeContext(){
 if(window.OfflineAudioContext)return new window.OfflineAudioContext(2,44100,44100);
 const AC=window.AudioContext||window.webkitAudioContext;
 return AC?new AC():null;
}
async function prepareUploadFile(file,{signal}={}){
 if(!uploadNeedsCompaction(file))return file;
 const help=' Tente enviar a música já em MP3 ou um arquivo menor.';
 phase('Arquivo grande: enviando versão compacta para separar — o resultado é o mesmo.',3);
 let share;
 try{share=await ensureShareEncoder();}
 catch{throw Error('Este navegador não conseguiu carregar o codificador para preparar a versão compacta deste arquivo grande ('+formatMB(file.size)+' MB).'+help);}
 ensureActive(signal);
 const ctx=createDecodeContext();
 if(!ctx)throw Error('Este navegador não consegue preparar a versão compacta de arquivos grandes ('+formatMB(file.size)+' MB).'+help);
 let buffer;
 try{
  const raw=await file.arrayBuffer();
  ensureActive(signal);
  buffer=await ctx.decodeAudioData(raw);
 }catch(e){
  ensureActive(signal);
  throw Error('Não foi possível preparar a versão compacta deste arquivo grande ('+formatMB(file.size)+' MB) neste aparelho.'+help);
 }finally{
  if(ctx.close){try{await ctx.close();}catch{}}
 }
 ensureActive(signal);
 // Taxa escolhida pela duração; se mesmo assim passar do limiar, baixa a taxa.
 const rates=buffer.duration>420?[192,160,128]:[320,192,128];
 let blob=null;
 for(const kbps of rates){
  ensureActive(signal);
  try{
   blob=await share.mp3(buffer,{kbps,onProgress:p=>phase('Arquivo grande: compactando a música para enviar… '+Math.round(p*100)+'% — o resultado é o mesmo.',3+Math.round(p*5))});
  }catch(e){
   ensureActive(signal);
   throw Error('Não foi possível compactar este arquivo grande ('+formatMB(file.size)+' MB) neste aparelho.'+help);
  }
  if(blob?.size&&blob.size<=UPLOAD_DIRECT_LIMIT_BYTES)break;
  blob=null;
 }
 ensureActive(signal);
 if(!blob)throw Error('Mesmo compactada, esta música continua grande demais para enviar ('+formatMB(file.size)+' MB). Divida a música em partes ou envie um arquivo menor.');
 const base=(file.name||'musica').replace(/\.[^.]+$/,'');
 return new File([blob],base+'.mp3',{type:'audio/mpeg'});
}
async function runCloud(file,{signal}={}){
 let saved=readPendingJob();
 if(!saved){
  if(!file)throw Error('Escolha um arquivo de áudio primeiro.');
  // ECONOMIA DE CRÉDITOS (29/12/2026): conferir ANTES de criar o pedido.
  // A cota 'separacoes' do plano (concedida pelo Worker aps-pagamentos) é
  // conferida no servidor via APSQuota.ensureStart — sem crédito, ele já
  // mostra o bloqueio COM saída (upgrade direto para a cobrança do plano
  // maior) e aqui o pedido nem é criado. Pedido SALVO sendo retomado não
  // passa por esta conferência: ele já foi criado, e o débito dele acontece
  // uma única vez, na conclusão (chargeJob, abaixo). Sem o módulo de cotas
  // na página (ex.: script falhou), não trava o separador.
  const quotaMod=window.APSQuota;
  const gate=(quotaMod&&quotaMod.ensureStart)?await quotaMod.ensureStart():{ok:true};
  if(!gate.ok)throw Error(gate.message||'Separação não iniciada.');
  // Arquivo grande é compactado para MP3 antes do envio (ver prepareUploadFile);
  // o pedido salvo continua com o nome original da música.
  const uploadFile=await prepareUploadFile(file,{signal});
  // A credencial do MVSEP deve ser configurada como segredo no Worker Cloudflare.
  phase('Enviando música…',10);
  const form=new FormData();
  form.append('audiofile',uploadFile,uploadFile.name);
  form.append('sep_type','20');
  const mode=selectedStemMode();
  if(mode==='6')form.append('add_opt1','2'); // htdemucs_6s: 6 pistas (+ guitarra e piano)
  form.append('output_format','0');
  const res=await fetch(PROXY+'/create',{method:'POST',body:form,signal});
  const created=await res.json().catch(()=>({}));
  if(!res.ok||!created.success||!created.data?.hash){
   const msg=created.data?.message||created.message||created.error||(created.errors&&created.errors[0])||'Erro ao enviar';
   throw Error(msg);
  }
  saved={hash:created.data.hash,name:file.name,instruments:selectedInstruments(),mode,createdAt:Date.now()};
  rememberJob(saved);
 }
 resultName=saved.name;
 const hash=saved.hash;
 let finalData;
 while(true){
  ensureActive(signal);
  const st=await fetch(PROXY+'/status?hash='+encodeURIComponent(hash),{signal});
  const data=await st.json().catch(()=>null);
  ensureActive(signal);
  if(data?.status==='failed'||data?.status==='not_found'){
   forgetJob(hash);
   throw Error(data.data?.message||data.message||'O serviço não encontrou uma separação válida. Escolha a música para um novo envio.');
  }
  if(!st.ok||!data||data.success===false)throw Error(data?.data?.message||data?.message||'Não foi possível consultar a separação.');
  if(data.status==='done'){finalData=data;break;}
  showCloudStatus(data,saved);
  await waitForPoll(signal);
 }
 const files=finalData.data?.files||[];
 if(!Array.isArray(files)||files.length===0)throw Error('A separação terminou, mas o serviço não retornou arquivos de áudio.');
 phase('Baixando pistas…',90);
 const blobsByStem={};
 for(const f of files){
  if(!f.url)continue;
  // MVSEP identifica as pistas em `type`; `download` é o nome do arquivo.
  const stem=mapStem(f.type||f.name||f.download);
  if(!stem)continue;
  const proxyUrl=PROXY+'/download?url='+encodeURIComponent(f.url);
  ensureActive(signal);
  const audioRes=await fetch(proxyUrl,{signal});
  if(!audioRes.ok)throw Error('Não foi possível baixar a pista '+STEM_MAP[stem].name+' (HTTP '+audioRes.status+'). Tente novamente.');
  const blob=await audioRes.blob();
  ensureActive(signal);
  if(!blob.size)throw Error('O serviço retornou um arquivo vazio para a pista '+STEM_MAP[stem].name+'.');
  blobsByStem[stem]=blob;
 }
 if(!Object.keys(blobsByStem).length)throw Error('A separação terminou, mas os tipos de pista retornados pelo serviço não foram reconhecidos.');
 // ECONOMIA DE CRÉDITOS (29/12/2026): debitar DEPOIS do uso bem-sucedido —
 // a separação terminou e as pistas baixaram. Qualquer falha ANTES deste
 // ponto (envio, fila, download) sai por throw e NÃO debita. O débito é
 // marcado no pedido (charged) para "Reabrir resultado" não debitar de
 // novo; se o débito falhar por rede/servidor, charged fica false e a
 // próxima abertura tenta outra vez — o resultado é entregue do mesmo
 // jeito, porque o uso já aconteceu. A conta do dono nunca é debitada
 // (chargeJob resolve isso pelo status do servidor).
 let charged=!!saved.charged;
 const quotaCharge=window.APSQuota;
 if(quotaCharge&&quotaCharge.chargeJob){
  try{ const q=await quotaCharge.chargeJob(saved); if(q&&q.charged)charged=true; }catch(e){}
 }
 rememberJob({...saved,status:'done',charged});
 return blobsByStem;
}
/* Escolha do que vai para a DAW (pedido do dono, 29/12/2026): cada pista do
 * resultado tem a caixa "Enviar à DAW", marcada por padrão; os botões de
 * envio entregam SÓ as marcadas, pelo mesmo canal de sempre
 * (aps-stems-transfer-v1). Sem caixas no DOM (resultado antigo), vale a
 * seleção da separação, como antes. */
function deliverySelectedIds(){
 const boxes=[...document.querySelectorAll('#result .daw-sel')];
 if(!boxes.length)return selectedInstruments();
 return boxes.filter(b=>b.checked).map(b=>b.value);
}
function selectedResultStems(ids){
 if(!resultBlobs)return [];
 const selected=ids||selectedInstruments();
 const extensions={'audio/mpeg':'mp3','audio/wav':'wav','audio/x-wav':'wav','audio/flac':'flac','audio/mp4':'m4a','audio/ogg':'ogg','audio/webm':'webm'};
 return Object.entries(resultBlobs).filter(([id])=>selected.includes(id)).map(([id,blob])=>{
  const mime=blob.type.split(';')[0].toLowerCase();
  const ext=extensions[mime]||'mp3';
  return {id,name:STEM_MAP[id].name+'.'+ext,type:extensions[mime]?mime:'audio/mpeg',blob};
 });
}
async function openInDaw(){
 if(!resultBlobs||transferring)return;
 const stems=selectedResultStems(deliverySelectedIds());
 if(!stems.length){phase(document.querySelector('#result .daw-sel')?'Marque ao menos uma pista para enviar à DAW.':'Não há pistas selecionadas para abrir na DAW.',undefined,true);return;}
 transferring=true;syncControls();$('openDaw').disabled=true;$('downloadAll').disabled=true;
 phase('Abrindo as pistas no estúdio…',100);
 let db;
 const openTransfer=()=>new Promise((resolve,reject)=>{
  const r=indexedDB.open('aps-stems-transfer-v1',1);
  r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('sessions'))r.result.createObjectStore('sessions');};
  r.onsuccess=()=>{const conn=r.result;conn.onversionchange=()=>{try{conn.close();}catch{}};resolve(conn);};
  r.onerror=()=>reject(r.error);
  r.onblocked=()=>reject(Error('O acesso ao armazenamento local está bloqueado por outra aba do APS. Feche as outras abas do estúdio e tente novamente.'));
 });
 try{
  if(!window.indexedDB)throw Error('Este navegador não permite a transferência automática das pistas.');
  db=await openTransfer();
  const row={id:Date.now()+'-'+Math.random().toString(36).slice(2),name:(resultName||prefix()).replace(/\.[^.]+$/,''),stems,createdAt:Date.now()};
  const putRow=()=>new Promise((resolve,reject)=>{
   const tx=db.transaction('sessions','readwrite');
   tx.objectStore('sessions').put(row,'latest');
   tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||Error('Não foi possível salvar as pistas para abrir no estúdio.'));
  });
  try{await putRow();}
  catch(e){
   // Se o navegador começou a fechar a conexão antes da escrita, reabre o banco e tenta uma vez.
   if(!(e&&(e.name==='InvalidStateError'||/connection is closing/i.test(String(e.message||e)))))throw e;
   try{db.close();}catch{}
   db=await openTransfer();
   await putRow();
  }
  location.href='./daw.html?modulo=gravacao&importStems=1&v=451';
 }catch(e){
  phase('Não foi possível abrir as pistas na DAW: '+(e?.message||'tente novamente.'),undefined,true);
 }finally{
  db?.close();transferring=false;syncControls();$('openDaw').disabled=false;$('downloadAll').disabled=false;
 }
}
/* ---------- Abrir TUDO na DAW: instrumentos + bateria aberta em peças ----------
 * Pedido do dono (26/12/2026): a separação completa de uma vez na DAW, para
 * mixar de verdade — Voz, Baixo, Outros (e Guitarra/Piano no modo 6 pistas)
 * como pistas, e a Bateria NÃO entra como pista única: ela é aberta nas 11
 * peças aqui mesmo, reusando os módulos da tela de peças (aps-drum-pieces.js
 * detecta os golpes; aps-drum-kit-map.js recria cada peça com os samples dos
 * kits do APS, no kit padrão da tela: APS Completo = acústico + studio).
 * Tudo vai numa entrega ÚNICA no banco aps-drum-pieces-transfer-v1 (o mesmo
 * das peças), com combined:true — o receptor da DAW estendido abre os
 * instrumentos decodificados e as peças no MODO LEVE (sem decodificar: cada
 * peça carrega quando a pessoa toca nela), e guarda o MIDI da bateria para
 * corrigir os golpes. Se a abertura em peças falhar no meio (módulo não
 * carregou, nenhum golpe etc.), a entrega cai para as pistas da separação —
 * com a Bateria como pista única — e a DAW avisa: a separação principal
 * nunca se perde. */
const ALL_DAW_DB='aps-drum-pieces-transfer-v1';
const ALL_STEM_ORDER=['vocals','bass','guitar','piano','other','drums'];
const ALL_DAW_BPM=120;
let allKitsJson=null;
async function loadPcmToWav(){
 // Nos testes, o codificador é injetado em window.__sepCore (mesma convenção
 // da tela de peças); no navegador, importa o módulo real sob demanda.
 if(window.__sepCore?.pcmToWav)return window.__sepCore.pcmToWav;
 const m=await import('./aps-sep-core.js?v=400');
 return m.pcmToWav;
}
async function decodeDrumsMono(blob){
 const ctx=new (window.AudioContext||window.webkitAudioContext)({sampleRate:44100});
 try{
  const buf=await ctx.decodeAudioData(await blob.arrayBuffer());
  const mono=new Float32Array(buf.length);
  for(let c=0;c<buf.numberOfChannels;c++){const d=buf.getChannelData(c);for(let i=0;i<buf.length;i++)mono[i]+=d[i]/buf.numberOfChannels;}
  return {mono,sr:buf.sampleRate,length:buf.length};
 }finally{try{ctx.close();}catch{}}
}
async function buildDrumPiecesFromStem(drumsBlob){
 const D=window.APSDrumPieces,K=window.APSDrumKitMap;
 if(!D||!K)throw Error('Os módulos da bateria não carregaram.');
 phase('Abrindo a bateria em peças…',92);
 const {mono,sr,length}=await decodeDrumsMono(drumsBlob);
 const events=D.analyze(mono,sr,{sensitivity:60});
 if(!events.length)throw Error('Nenhum golpe foi detectado na bateria.');
 phase('Recriando cada peça com os samples do APS…',95);
 allKitsJson=allKitsJson||await (await fetch('./kits/kits.json')).json();
 const map=K.buildMap(allKitsJson,['aps-acustico','aps-studio']);
 const ctx=new (window.AudioContext||window.webkitAudioContext)({sampleRate:44100});
 const decoded={},files=new Set();
 for(const p of new Set(events.map(e=>e.piece)))for(const f of map[p]?.files||[])files.add(f);
 try{
  for(const f of files){
   const res=await fetch('./'+f);
   if(!res.ok)throw Error('Não consegui carregar o sample acústico '+f+' (HTTP '+res.status+').');
   const b=await ctx.decodeAudioData(await res.arrayBuffer());
   decoded[f]=b.getChannelData(0).slice();
  }
 }finally{try{ctx.close();}catch{}}
 const {tracks}=K.renderPieces(events,map,decoded,sr,length);
 const pcmToWav=await loadPcmToWav();
 const order=Array.isArray(D.PIECES)?D.PIECES:Object.keys(D.NAMES||{});
 const pieces=Object.entries(tracks)
  .sort((a,b)=>order.indexOf(a[0])-order.indexOf(b[0]))
  .map(([piece,track])=>({id:piece,name:(D.NAMES[piece]||piece)+'.wav',type:'audio/wav',blob:pcmToWav(track,track,sr)}));
 if(!pieces.length)throw Error('As peças da bateria não puderam ser geradas.');
 return {pieces,midiBlob:new Blob([D.toMidi(events,ALL_DAW_BPM,0)],{type:'audio/midi'}),bpm:ALL_DAW_BPM};
}
function openAllTransferDb(){
 return new Promise((resolve,reject)=>{
  const r=indexedDB.open(ALL_DAW_DB,1);
  r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('sessions'))r.result.createObjectStore('sessions');};
  r.onsuccess=()=>{const conn=r.result;conn.onversionchange=()=>{try{conn.close();}catch{}};resolve(conn);};
  r.onerror=()=>reject(r.error);
  r.onblocked=()=>reject(Error('O acesso ao armazenamento local está bloqueado por outra aba do APS. Feche as outras abas do estúdio e tente novamente.'));
 });
}
async function openAllInDaw(){
 if(!resultBlobs||transferring)return;
 const deliveryIds=deliverySelectedIds();
 if(document.querySelector('#result .daw-sel')&&!deliveryIds.length){phase('Marque ao menos uma pista para enviar à DAW.',undefined,true);return;}
 transferring=true;syncControls();
 const btns=[$('openDaw'),$('downloadAll'),$('openDrums'),$('openAllDaw')];
 btns.forEach(b=>{if(b)b.disabled=true;});
 phase('Preparando tudo para abrir na DAW…',90);
 let db,pieces=[],midi=null,bpm=ALL_DAW_BPM,piecesFailed=false;
 try{
  if(!window.indexedDB)throw Error('Este navegador não permite a transferência automática.');
  if(resultBlobs.drums&&deliveryIds.includes('drums')){
   try{
    const built=await buildDrumPiecesFromStem(resultBlobs.drums);
    pieces=built.pieces;bpm=built.bpm;
    midi={name:prefix()+'_bateria.mid',type:'audio/midi',blob:built.midiBlob};
   }catch(e){
    console.warn('Abrir tudo na DAW: a bateria em peças falhou; seguindo com as pistas da separação.',e);
    piecesFailed=true;pieces=[];midi=null;
   }
  }
  // Com as peças prontas, a Bateria original não entra (entra aberta em
  // peças); se as peças falharam, ela entra como pista única, como no
  // "Abrir na DAW" — a separação principal nunca se perde.
  const stems=selectedResultStems(deliveryIds)
   .filter(s=>piecesFailed||s.id!=='drums')
   .sort((a,b)=>ALL_STEM_ORDER.indexOf(a.id)-ALL_STEM_ORDER.indexOf(b.id));
  if(!stems.length&&!pieces.length)throw Error('Não há pistas selecionadas para abrir na DAW.');
  db=await openAllTransferDb();
  const row={id:Date.now()+'-'+Math.random().toString(36).slice(2),name:(resultName||prefix()).replace(/\.[^.]+$/,''),bpm,combined:true,piecesFailed,stems,pieces,midi,createdAt:Date.now()};
  const putRow=()=>new Promise((resolve,reject)=>{
   const tx=db.transaction('sessions','readwrite');
   tx.objectStore('sessions').put(row,'latest');
   tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||Error('Não foi possível salvar a separação para abrir na DAW.'));
  });
  try{await putRow();}
  catch(e){
   // Se o navegador começou a fechar a conexão antes da escrita, reabre o banco e tenta uma vez.
   if(!(e&&(e.name==='InvalidStateError'||/connection is closing/i.test(String(e.message||e)))))throw e;
   try{db.close();}catch{}
   db=await openAllTransferDb();
   await putRow();
  }
  location.href='./daw.html?modulo=mixagem&importDrumPieces=1&openAll=1';
 }catch(e){
  phase('Não foi possível abrir tudo na DAW: '+(e?.message||'tente novamente.'),undefined,true);
 }finally{
  db?.close();transferring=false;syncControls();
  btns.forEach(b=>{if(b)b.disabled=false;});
 }
}
// Entrega da bateria para a tela de bateria por peça: o blob que o separador já
// tem em memória é gravado no IndexedDB (mesmo padrão do "Abrir na DAW") e a
// página separador-bateria.html o consome uma única vez ao abrir. Banco próprio
// para não se misturar com aps-stems-transfer-v1 (DAW) nem aps-drum-transfer-v1
// (Drum Sampler → DAW).
const DRUMS_HANDOFF_DB='aps-drums-handoff-v1';
const DRUMS_EXTENSIONS={'audio/mpeg':'mp3','audio/wav':'wav','audio/x-wav':'wav','audio/flac':'flac','audio/mp4':'m4a','audio/ogg':'ogg','audio/webm':'webm'};
function syncDrumsButton(){
 const has=!!resultBlobs?.drums;
 const btn=$('openDrums');if(btn)btn.hidden=!has;
 const note=$('openDrumsNote');if(note)note.hidden=!has;
}
async function openDrumsPieces(){
 if(!resultBlobs?.drums||transferring)return;
 transferring=true;syncControls();
 const btn=$('openDrums');if(btn)btn.disabled=true;
 $('openDaw').disabled=true;$('downloadAll').disabled=true;
 phase('Abrindo a bateria por peça…',100);
 let db;
 const openTransfer=()=>new Promise((resolve,reject)=>{
  const r=indexedDB.open(DRUMS_HANDOFF_DB,1);
  r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('sessions'))r.result.createObjectStore('sessions');};
  r.onsuccess=()=>{const conn=r.result;conn.onversionchange=()=>{try{conn.close();}catch{}};resolve(conn);};
  r.onerror=()=>reject(r.error);
  r.onblocked=()=>reject(Error('O acesso ao armazenamento local está bloqueado por outra aba do APS. Feche as outras abas do estúdio e tente novamente.'));
 });
 try{
  if(!window.indexedDB)throw Error('Este navegador não permite a transferência automática da bateria.');
  db=await openTransfer();
  const blob=resultBlobs.drums;
  const mime=(blob.type||'').split(';')[0].toLowerCase();
  const ext=DRUMS_EXTENSIONS[mime]||'mp3';
  const row={id:Date.now()+'-'+Math.random().toString(36).slice(2),name:prefix()+'_bateria.'+ext,type:mime||'audio/mpeg',blob,createdAt:Date.now()};
  const putRow=()=>new Promise((resolve,reject)=>{
   const tx=db.transaction('sessions','readwrite');
   tx.objectStore('sessions').put(row,'latest');
   tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||Error('Não foi possível salvar a bateria para abrir por peça.'));
  });
  try{await putRow();}
  catch(e){
   // Se o navegador começou a fechar a conexão antes da escrita, reabre o banco e tenta uma vez.
   if(!(e&&(e.name==='InvalidStateError'||/connection is closing/i.test(String(e.message||e)))))throw e;
   try{db.close();}catch{}
   db=await openTransfer();
   await putRow();
  }
  location.href='./separador-bateria.html?importDrums=1';
 }catch(e){
  phase('Não foi possível abrir a bateria por peça: '+(e?.message||'tente novamente.'),undefined,true);
 }finally{
  db?.close();transferring=false;syncControls();
  if(btn)btn.disabled=false;$('openDaw').disabled=false;$('downloadAll').disabled=false;
 }
}
/* "Converter com a minha voz" (frente Voz Studio opcional, 29/12/2026):
 * manda a pista de voz separada direto ao Voz Studio — grava a guia no
 * IndexedDB 'aps-voz-guide-v1' (uso único) e abre voice-singer.html?guia=1
 * já no passo 3. A trava do opcional é conferida aqui (se o módulo de cota
 * estiver presente) e DE NOVO dentro do Voz Studio na hora de converter;
 * nada é cobrado neste clique — o débito é só no sucesso da conversão. */
async function convertWithMyVoice(blob){
 if(!blob)throw Error('A pista de voz não está pronta.');
 if(window.APSVozQuota){
  const gate=await window.APSVozQuota.ensureStart('conversao');
  if(!gate.ok)return; // o bloqueio com a saída (compra do opcional) já foi mostrado
 }
 if(!window.indexedDB)throw Error('Este navegador não permite a transferência automática.');
 const db=await new Promise((resolve,reject)=>{
  const r=indexedDB.open('aps-voz-guide-v1',1);
  r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('guide'))r.result.createObjectStore('guide');};
  r.onsuccess=()=>resolve(r.result);
  r.onerror=()=>reject(r.error);
 });
 try{
  await new Promise((resolve,reject)=>{
   const tx=db.transaction('guide','readwrite');
   tx.objectStore('guide').put({name:prefix()+'_voz.mp3',type:blob.type||'audio/mpeg',blob,createdAt:Date.now()},'latest');
   tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||Error('Não foi possível salvar a guia.'));
  });
 }finally{db.close();}
 location.href='./voice-singer.html?guia=1';
}
function downloadAll(){
 if(transferring)return;
 const stems=selectedResultStems();
 if(!stems.length){phase('Não há pistas selecionadas para baixar.',undefined,true);return;}
 for(const stem of stems)download(stem.blob,prefix()+'_'+stem.id+'.'+stem.name.split('.').pop());
 phase('Download das pistas iniciado no aparelho.',100);
}
async function main(){
 if(working||transferring)return;
 pendingJob=readPendingJob();
 const file=$('song').files[0]||handedFile;if(!pendingJob&&!file){phase('Escolha um arquivo de áudio primeiro.',0,true);return;}
 const selected=pendingJob?.instruments||selectedInstruments();if(!selected.length){phase('Selecione pelo menos um instrumento.',0,true);return;}
 const controller=new AbortController();activeController=controller;
 working=true;syncControls();$('resultsPanel').hidden=true;stopPreview();resultBlobs=null;syncDrumsButton();
 try{
  const blobs=await runCloud(file,{signal:controller.signal});
  ensureActive(controller.signal);
  resultBlobs=blobs;
  phase('Pronto! Escolha baixar no aparelho ou abrir na DAW de gravação.',100);
  showResult(blobs,selected);
 }catch(e){
  if(controller.signal.aborted){
   phase(pendingJob?'Acompanhamento pausado. Seu pedido continua salvo; toque em Continuar separação.':'Envio interrompido.',undefined);
  }else{
   const resume=pendingJob?' Toque em '+(pendingJob.status==='done'?'Reabrir resultado':'Continuar separação')+' para consultar o mesmo pedido.':'';
   phase((e?.message||'Não foi possível concluir a separação.')+resume,undefined,true);
   console.error(e);
  }
 }finally{working=false;activeController=null;syncControls();}
}
$('start').addEventListener('click',main);
$('cancel').addEventListener('click',()=>activeController?.abort());
$('newSeparation')?.addEventListener('click',()=>{
 if(working||transferring)return;
 if(pendingJob)forgetJob(pendingJob.hash);
 $('song').value='';handedFile=null;$('song').dispatchEvent(new Event('change'));
 syncControls();
 if(waitingHandoff){if(applyHandoff(waitingHandoff,{fromPending:true}))readHandoffRow(true).catch(()=>{});return;}
 phase('Escolha a música para iniciar outra separação.',0);
});
// Saldo da cota de separações, visível antes de a pessoa gastar (aps-quota.js).
if(window.APSQuota&&window.APSQuota.renderBalance)window.APSQuota.renderBalance();
$('openDaw')?.addEventListener('click',openInDaw);
$('openAllDaw')?.addEventListener('click',openAllInDaw);
$('openDrums')?.addEventListener('click',openDrumsPieces);
$('downloadAll')?.addEventListener('click',downloadAll);
window.addEventListener('pagehide',()=>{stopPreview();activeController?.abort();});
pendingJob=readPendingJob();
document.querySelectorAll('input[name="sepMode"]').forEach(r=>{
 if(r.value!=='4'&&r.value!=='6')return;
 r.addEventListener?.('change',()=>applyStemMode(r.value,{save:true}));
});
applyStemMode(pendingJob?.mode||savedStemMode());
if(pendingJob){
 resultName=pendingJob.name;
 $('apsChosenSong').textContent=pendingJob.name+' · pedido salvo';
 $('fileBtn').textContent='✔ '+pendingJob.name;
 document.querySelectorAll('#instList input').forEach(cb=>{
  cb.checked=pendingJob.instruments.includes(cb.value);
  cb.closest('label').classList.toggle('active',cb.checked);
 });
 syncControls();
 phase(pendingJob.status==='done'?'Toque em Reabrir resultado para baixar novamente suas pistas.':'Pedido salvo. Toque em Continuar separação para consultar o resultado sem reenviar a música.',20);
}

const HANDOFF_DB='aps-separator-handoff-v1';
const HANDOFF_MAX_AGE_MS=30*60*1000;
const SEPARATOR_MAX_SECONDS=300;
function formatHandoffDuration(seconds){
 const total=Math.max(0,Math.round(Number(seconds)||0));
 return Math.floor(total/60)+' min '+String(total%60).padStart(2,'0')+' s';
}
function wantedAudioImport(){
 const params=new URLSearchParams(location.search);
 if(params.get('importAudio')!=='1')return false;
 params.delete('importAudio');
 const qs=params.toString();
 const url=location.pathname+(qs?'?'+qs:'')+location.hash;
 try{history.replaceState({},'',url);}catch{}
 return true;
}
function openHandoffDb(){
 return new Promise((resolve,reject)=>{
  if(!window.indexedDB)return reject(Error('Este navegador não permite a transferência automática.'));
  const r=indexedDB.open(HANDOFF_DB,1);
  r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('sessions'))r.result.createObjectStore('sessions');};
  r.onsuccess=()=>resolve(r.result);
  r.onerror=()=>reject(r.error);
 });
}
async function readHandoffRow(consume){
 let db;
 try{
  db=await openHandoffDb();
  return await new Promise((resolve,reject)=>{
   const tx=db.transaction('sessions',consume?'readwrite':'readonly');
   const store=tx.objectStore('sessions');
   const get=store.get('latest');
   get.onsuccess=()=>{
    const row=get.result||null;
    if(consume&&row)store.delete('latest');
    resolve(row);
   };
   get.onerror=()=>reject(get.error);
  });
 }finally{db?.close();}
}
function showChosenSong(file){
 const status=$('apsChosenSong'),btn=$('fileBtn');
 if(!file)return;
 if(status)status.textContent='Selecionado: '+file.name;
 if(btn){
  btn.textContent='✔ '+file.name;
  btn.classList.add('has-file');
 }
}
function assignSongFile(file){
 const picker=$('song');
 handedFile=file;
 try{
  const dt=new DataTransfer();
  dt.items.add(file);
  picker.files=dt.files;
 }catch{}
 picker.dispatchEvent(new Event('change'));
 if(!picker.files?.length)showChosenSong(file);
}
function applyHandoff(row,{fromPending=false}={}){
 if(!row?.blob||!(row.blob instanceof Blob)||!row.blob.size){
  phase('Não encontrei a música enviada da página de IA. Escolha o arquivo de novo.',0,true);
  waitingHandoff=null;
  return false;
 }
 if(row.createdAt&&Date.now()-Number(row.createdAt)>HANDOFF_MAX_AGE_MS){
  phase('A música enviada da página de IA expirou. Gere ou envie o arquivo de novo.',0,true);
  waitingHandoff=null;
  return false;
 }
 const name=row.name||'musica-ia.mp3';
 const file=new File([row.blob],name,{type:row.type||row.blob.type||'audio/mpeg'});
 assignSongFile(file);
 waitingHandoff=null;
 const duration=Number(row.duration);
 const overLimit=Number.isFinite(duration)&&duration>SEPARATOR_MAX_SECONDS;
 const label=Number.isFinite(duration)?' ('+formatHandoffDuration(duration)+')':'';
 if(overLimit){
  phase('Música da criação com IA carregada'+label+'. O separador usa no máximo 5 minutos por vez. Escolha os instrumentos e toque em Separar agora.',0,true);
 }else{
  phase((fromPending?'Pedido anterior encerrado. ':'')+'Música da criação com IA carregada'+label+'. Escolha os instrumentos e toque em Separar agora. A contagem do plano gratuito segue a mesma de sempre.',0);
 }
 return true;
}
async function importAudioHandoff(){
 if(!wantedAudioImport())return;
 try{
  const row=await readHandoffRow(false);
  if(!row){
   phase('Não encontrei a música enviada da página de IA. Escolha o arquivo de novo.',0,true);
   return;
  }
  if(pendingJob){
   waitingHandoff=row;
   phase('Há uma separação salva neste aparelho. Toque em Escolher outra música para carregar a música da IA, ou continue o pedido anterior.',20);
   return;
  }
  if(applyHandoff(row))await readHandoffRow(true);
 }catch(e){
  phase('Não foi possível carregar a música da criação com IA. Escolha o arquivo manualmente.',0,true);
  console.error(e);
 }
}
importAudioHandoff();
