// APS · Abrir bateria por peça — usa a pista "Bateria" do separador (HTDemucs-6s),
// detecta os golpes com aps-drum-pieces.js e recria cada peça com os samples
// acústicos naturais dos kits do APS (aps-drum-kit-map.js + kits/kits.json).
// Cada peça pode ter o timbre ajustado (afinação, graves, médios, agudos e volume)
// pelo painel curto "🎛 Timbre" do próprio card (aps-drum-timbre.js), e os botões
// de estilo aplicam um caráter pronto a todas as peças de uma vez.
// Tudo roda no aparelho: nenhum áudio é enviado a servidor e nenhum timbre é sintetizado.
import {pcmToWav,zipBlobs} from './aps-sep-core.js?v=400';
const $=id=>document.getElementById(id);
const D=window.APSDrumPieces,K=window.APSDrumKitMap,T=window.APSDrumTimbre;
let working=false,outputs=null,outputPcm=null,outputMp3={},midiBlob=null,baseName='bateria';
let previewCtx=null,previewSource=null,previewPieceName=null;
let lastCtx=null,lastEvents=null,lastLength=0,lastSr=44100,kitsJson=null;
let lastDecoded=null,lastKitKey=null,timbres={},currentStyle='natural';
let handedDrumsFile=null;
/* Kits que a tela oferece. Para entrar um kit novo (outra marca/estilo), ele precisa
 * existir em kits/kits.json com samples acústicos próprios ou de licença clara —
 * aí é só acrescentar uma linha aqui e um botão na tela. Por decisão do dono, por
 * enquanto só entram os kits que já são do APS (nada de kit externo/de marca). */
const KITS_UI={
 misto:['aps-acustico','aps-studio'],
 'aps-acustico':['aps-acustico'],
 'aps-studio':['aps-studio']
};
function selectedKitIds(){
 const v=document.querySelector('input[name="kit"]:checked')?.value||'misto';
 return KITS_UI[v]||KITS_UI.misto;
}
/* Instrumento equivalente no MIDI e Sampler ao kit escolhido aqui: os dois
 * kits juntos viram o "combo" do sampler (a mescla dos dois kits, peça a
 * peça); um kit só vira o instrumento dele. É com ESTE som que as notas
 * abrem no editor — especificação do dono, 28/12/2026. */
function samplerKitValue(){
 const ids=selectedKitIds();
 if(ids.length>1)return 'drums:combo';
 return 'drums:'+(ids[0]||'aps-studio');
}

function phase(msg,percent,error=false){
 const el=$('phase');if(!el)return;
 el.textContent=msg;el.style.color=error?'#ffb4a8':'#dbcaab';
 if(percent!==undefined)$('bar').style.width=percent+'%';
}
function download(blob,name){const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);}
function canSharePiece(piece){
 try{
  if(!window.APSShare?.mp3||!outputPcm?.[piece]||!navigator.share||typeof navigator.canShare!=='function')return false;
  const probe=new File([new Blob(['x'],{type:'audio/mpeg'})],baseName+'_'+piece+'.mp3',{type:'audio/mpeg'});
  return navigator.canShare({files:[probe]});
 }catch{return false;}
}
async function sharePiece(piece){
 if(!outputPcm?.[piece]||!window.APSShare?.mp3)throw Error('O compartilhamento em MP3 não está disponível neste navegador.');
 if(!outputMp3[piece]){
  const pcm=outputPcm[piece];
  const buffer={numberOfChannels:1,sampleRate:lastSr,length:pcm.length,getChannelData:()=>pcm};
  outputMp3[piece]=await window.APSShare.mp3(buffer,{kbps:128});
 }
 const name=baseName+'_'+piece+'.mp3';
 const file=new File([outputMp3[piece]],name,{type:'audio/mpeg'});
 await navigator.share({files:[file],title:name});
}
function stopPreview(){
 if(previewSource){try{previewSource.onended=null;previewSource.stop();}catch{}previewSource=null;}
 previewPieceName=null;
}
/* Prévia do "Ouvir": toca direto do PCM que já está em memória (outputPcm),
 * via WebAudio — NUNCA com elemento <audio> + Blob do WAV inteiro. O WAV de
 * uma peça tem a duração inteira da música (~71 MB numa música de 7 min,
 * estéreo 16 bits a 44,1 kHz) e o elemento de mídia de um celular simples
 * trava/falha ao carregar um blob desse tamanho: o processo terminava, as
 * peças apareciam, mas o Ouvir não tocava nada (relato do dono, 28/12/2026).
 * O WAV continua existindo só para Baixar/Compartilhar. Tocar de novo na
 * mesma peça para; tocar em outra peça troca. Qualquer erro vira exceção
 * com mensagem clara, que o botão mostra na tela — nunca silêncio. */
async function previewPiece(piece){
 const pcm=outputPcm?.[piece];
 if(!pcm||!pcm.length)throw Error('A prévia desta peça não ficou pronta. Toque em Baixar WAV para ouvir a peça.');
 if(previewSource&&previewPieceName===piece){stopPreview();phase('Prévia parada. Toque em Ouvir para tocar de novo.');return;}
 stopPreview();
 const AC=window.AudioContext||window.webkitAudioContext;
 if(!AC)throw Error('Este navegador não consegue tocar a prévia aqui. Toque em Baixar WAV para ouvir a peça.');
 try{
  previewCtx=previewCtx||new AC();
  if(previewCtx.state!=='running')await previewCtx.resume();
  const buffer=previewCtx.createBuffer(1,pcm.length,lastSr);
  buffer.getChannelData(0).set(pcm);
  const src=previewCtx.createBufferSource();
  src.buffer=buffer;
  src.connect(previewCtx.destination);
  src.onended=()=>{if(previewSource===src){previewSource=null;previewPieceName=null;}};
  previewSource=src;previewPieceName=piece;
  src.start();
 }catch(e){
  stopPreview();
  throw Error('Não consegui tocar a prévia ('+(e?.message||e)+'). Toque em Baixar WAV para ouvir a peça.');
 }
 phase('▶ Tocando '+(D.NAMES[piece]||piece)+'… toque em Ouvir de novo para parar.');
}

async function decodeFile(ctx,file){
 const buf=await ctx.decodeAudioData(await file.arrayBuffer());
 const sr=buf.sampleRate,mono=new Float32Array(buf.length);
 for(let c=0;c<buf.numberOfChannels;c++){const d=buf.getChannelData(c);for(let i=0;i<buf.length;i++)mono[i]+=d[i]/buf.numberOfChannels;}
 return {mono,sr,duration:buf.duration};
}
/* A decodificação usa OfflineAudioContext (mesmo padrão do separador,
 * createDecodeContext em separador.js): o decodeAudioData de um AudioContext
 * de tempo real pode nunca resolver em navegador sem saída de áudio ou com o
 * contexto suspenso — foi o travamento de 26/12/2026, com a tela parada em
 * "Lendo a pista de bateria…" (10%) por 10+ minutos no navegador em nuvem,
 * enquanto no aparelho do dono a mesma análise concluía. O contexto offline
 * não depende de aparelho de som nem de gesto, e o PCM decodificado é o
 * mesmo. O limite de espera abaixo só transforma um travamento patológico
 * numa mensagem clara, em vez de barra parada para sempre. */
function createDecodeContext(){
 if(window.OfflineAudioContext)return new window.OfflineAudioContext(2,44100,44100);
 const AC=window.AudioContext||window.webkitAudioContext;
 if(!AC)return null;
 const ctx=new AC({sampleRate:44100});
 if(ctx.state==='suspended')ctx.resume?.().catch(()=>{});
 return ctx;
}
const DECODE_TIMEOUT_MS=120000;
function withTimeout(promise,ms,makeError){
 return new Promise((resolve,reject)=>{
  const timer=setTimeout(()=>reject(makeError()),ms);
  promise.then(v=>{clearTimeout(timer);resolve(v);},e=>{clearTimeout(timer);reject(e);});
 });
}
async function loadKitSamples(ctx,map,neededPieces){
 const decoded={},files=new Set();
 for(const p of neededPieces)for(const f of map[p]?.files||[])files.add(f);
 let done=0;
 for(const f of files){
  const res=await fetch('./'+f);
  if(!res.ok)throw Error('Não consegui carregar o sample acústico '+f+' (HTTP '+res.status+').');
  const b=await ctx.decodeAudioData(await res.arrayBuffer());
  decoded[f]=b.getChannelData(0).slice();
  done++;phase('Carregando samples acústicos naturais… '+done+' de '+files.size,45+Math.round(25*done/files.size));
 }
 return decoded;
}
/* Recarrega os samples só quando o kit muda; ajustes de timbre reusam o cache. */
async function ensureDecoded(){
 const ids=selectedKitIds(),key=ids.join('+');
 if(lastDecoded&&lastKitKey===key)return K.buildMap(kitsJson,ids);
 const map=K.buildMap(kitsJson,ids);
 const needed=[...new Set(lastEvents.map(e=>e.piece))];
 lastDecoded=await loadKitSamples(lastCtx,map,needed);
 lastKitKey=key;
 return map;
}
function buildOutputs(map){
 const {tracks}=K.renderPieces(lastEvents,map,lastDecoded,lastSr,lastLength,timbres);
 outputs={};outputPcm={};outputMp3={};
 for(const [piece,track] of Object.entries(tracks)){outputs[piece]=pcmToWav(track,track,lastSr);outputPcm[piece]=track;}
 return [...new Set(lastEvents.map(e=>e.piece))].filter(p=>!outputs[p]);
}
/* Reconstrói os WAVs com os timbres atuais (sem recarregar samples). */
async function rebuildOutputs(){
 const map=await ensureDecoded();
 return buildOutputs(map);
}

/* ---------- Timbre por peça: painel curto dentro do card ---------- */
const TIMBRE_FIELDS=[
 {key:'pitch',label:'Afinação',min:-6,max:6,step:1,fmt:v=>(v>0?'+':'')+v+(v===0?' (original)':'')},
 {key:'bass',label:'Graves',min:-12,max:12,step:1,fmt:v=>(v>0?'+':'')+v+' dB'},
 {key:'mid',label:'Médios',min:-12,max:12,step:1,fmt:v=>(v>0?'+':'')+v+' dB'},
 {key:'treble',label:'Agudos',min:-12,max:12,step:1,fmt:v=>(v>0?'+':'')+v+' dB'},
 {key:'volume',label:'Volume',min:0,max:150,step:5,fmt:v=>v+'%'}
];
function timbreOf(piece){return T.sanitizeTimbre(timbres[piece]||{});}
function markStyleCustom(){
 currentStyle='custom';
 document.querySelectorAll('#styleRow .stylebtn').forEach(b=>b.classList.toggle('active',b.dataset.style===currentStyle));
}
async function applyTimbreChange(piece,statusEl){
 if(working||!lastEvents)return;
 working=true;
 try{
  if(statusEl)statusEl.textContent='Aplicando…';
  await rebuildOutputs();
  if(statusEl)statusEl.textContent='✔ Timbre aplicado. Toque em Ouvir para conferir.';
 }catch(e){if(statusEl)statusEl.textContent='Erro: '+(e?.message||e);}
 finally{working=false;}
}
function buildTimbrePanel(piece){
 const panel=document.createElement('div');panel.className='timbre';panel.hidden=true;
 const status=document.createElement('div');status.className='tstatus';
 for(const f of TIMBRE_FIELDS){
  const cur=timbreOf(piece)[f.key];
  const row=document.createElement('label');row.className='trow';
  const val=document.createElement('span');val.className='tval';val.textContent=f.fmt(cur);
  row.innerHTML='<span class="tlabel">'+f.label+': </span>';
  row.append(val);
  const input=document.createElement('input');
  input.type='range';input.min=f.min;input.max=f.max;input.step=f.step;input.value=cur;input.dataset.field=f.key;
  input.addEventListener('input',()=>{val.textContent=f.fmt(Number(input.value));});
  input.addEventListener('change',()=>{
   timbres[piece]={...timbreOf(piece),[f.key]:Number(input.value)};
   markStyleCustom();
   applyTimbreChange(piece,status);
  });
  row.append(input);panel.append(row);
 }
 const reset=document.createElement('button');reset.type='button';reset.className='treset';reset.textContent='↩ Voltar ao som original desta peça';
 reset.onclick=async()=>{
  timbres[piece]={...T.DEFAULT_TIMBRE};
  markStyleCustom();
  await applyTimbreChange(piece,status);
  showResults(lastEvents,piece);
 };
 panel.append(reset,status);
 return panel;
}
function showResults(events,keepOpenPiece){
 const box=$('result');box.replaceChildren();
 const counts={};for(const e of events)counts[e.piece]=(counts[e.piece]||0)+1;
 for(const piece of Object.keys(outputs)){
  const card=document.createElement('div');card.className='resultcard';
  card.innerHTML=`<h3>${D.NAMES[piece]||piece} · ${counts[piece]||0} golpes</h3><label class="dawpick"><input type="checkbox" class="daw-sel" value="${piece}" checked> Enviar à DAW</label><div class="buttons"><button class="listen">▶ Ouvir</button><button class="dl">↓ Baixar WAV</button><button class="tbtn">🎛 Timbre</button></div>`;
  card.querySelector('.listen').onclick=()=>previewPiece(piece).catch(e=>phase('Erro ao tocar: '+e.message,undefined,true));
  card.querySelector('.dl').onclick=()=>download(outputs[piece],baseName+'_'+piece+'.wav');
  if(canSharePiece(piece)){
   const share=document.createElement('button');share.className='share';share.textContent='↗ Compartilhar';
   share.onclick=()=>sharePiece(piece).catch(e=>{if(e?.name!=='AbortError')phase('Erro ao compartilhar: '+e.message,undefined,true);});
   card.querySelector('.buttons').append(share);
  }
  const panel=buildTimbrePanel(piece);
  card.querySelector('.tbtn').onclick=()=>{panel.hidden=!panel.hidden;};
  if(piece===keepOpenPiece)panel.hidden=false;
  card.append(panel);
  box.append(card);
 }
 $('resultsPanel').hidden=false;
 $('resultsPanel').scrollIntoView({behavior:'smooth'});
}
/* ---------- Estilos prontos (presets com nomes do dono, sobre os kits do APS) ---------- */
function buildStyleRow(){
 const row=$('styleRow');if(!row||!T)return;
 row.replaceChildren();
 const title=document.createElement('div');title.className='styletitle';title.textContent='Estilo das peças (um toque muda todas):';
 row.append(title);
 const wrap=document.createElement('div');wrap.className='stylewrap';
 for(const p of T.STYLE_PRESETS){
  const b=document.createElement('button');b.type='button';b.className='stylebtn'+(p.id===currentStyle?' active':'');
  b.dataset.style=p.id;b.textContent=p.name;b.title=p.desc;
  b.onclick=()=>applyStyle(p.id);
  wrap.append(b);
 }
 row.append(wrap);
 const desc=document.createElement('div');desc.className='styledesc';desc.id='styleDesc';
 desc.textContent=T.presetById(currentStyle).desc;row.append(desc);
}
async function applyStyle(id){
 if(working||!lastEvents)return;
 currentStyle=id;
 const p=T.presetById(id);
 for(const piece of Object.keys(outputs||{}))timbres[piece]=T.timbreForPreset(id,piece);
 document.querySelectorAll('#styleRow .stylebtn').forEach(b=>b.classList.toggle('active',b.dataset.style===id));
 const desc=$('styleDesc');if(desc)desc.textContent=p.desc;
 working=true;
 try{
  phase('Aplicando o estilo '+p.name+'…',85);
  await rebuildOutputs();
  phase('Estilo '+p.name+' aplicado. Ouça as peças — e mexa no Timbre de qualquer peça, se quiser.',100);
  showResults(lastEvents);
 }catch(e){phase(e?.message||'Não foi possível aplicar o estilo.',undefined,true);}
 finally{working=false;}
}

async function renderWithKit(){
 const map=await ensureDecoded();
 phase('Recriando cada peça com samples acústicos…',75);
 const missing=buildOutputs(map);
 if(missing.length)phase('Este kit não tem sample de: '+missing.map(p=>D.NAMES[p]||p).join(', ')+'. Essas peças ficaram de fora; o kit APS Completo tem todas.',100);
 return missing;
}
async function main(){
 if(working)return;
 const file=$('drumsFile').files[0]||handedDrumsFile;
 if(!file){phase('Escolha a pista de bateria primeiro.',0,true);return;}
 if(!D||!K||!T){phase('Os módulos da bateria não carregaram. Recarregue a página.',0,true);return;}
 working=true;$('start').disabled=true;$('resultsPanel').hidden=true;stopPreview();outputs=null;outputPcm=null;outputMp3={};
 timbres={};currentStyle='natural';lastDecoded=null;lastKitKey=null;
 baseName=(file.name||'bateria').replace(/\.[^.]+$/,'').replace(/[^a-z0-9_-]/gi,'_').slice(0,40)||'bateria';
 try{
  phase('Lendo a pista de bateria…',10);
  const ctx=createDecodeContext();
  if(!ctx)throw Error('Este navegador não consegue ler arquivos de áudio.');
  const {mono,sr}=await withTimeout(decodeFile(ctx,file),DECODE_TIMEOUT_MS,()=>Error('A leitura da bateria demorou demais e foi interrompida. Recarregue a página e tente de novo; se continuar, envie a bateria em WAV ou um trecho menor.'));
  phase('Detectando os golpes de cada peça…',30);
  const events=D.analyze(mono,sr,{sensitivity:Number($('sens').value)||60});
  if(!events.length)throw Error('Nenhum golpe foi detectado. Aumente a sensibilidade ou confira se o arquivo é a pista de bateria.');
  lastCtx=ctx;lastEvents=events;lastLength=mono.length;lastSr=sr;
  kitsJson=kitsJson||await (await fetch('./kits/kits.json')).json();
  await renderWithKit();
  const bpm=Math.max(40,Math.min(240,Number($('bpm').value)||120));
  midiBlob=new Blob([D.toMidi(events,bpm,0)],{type:'audio/midi'});
  const ghosts=events.filter(e=>e.ghost).length;
  phase('Pronto! '+events.length+' golpes detectados ('+ghosts+' notas fantasmas) em '+Object.keys(outputs).length+' peças. Baixe cada WAV, o MIDI ou tudo em ZIP.',100);
  buildStyleRow();
  showResults(events);
 }catch(e){
  phase(e?.message||'Não foi possível abrir a bateria por peça.',undefined,true);
  console.error(e);
 }finally{working=false;$('start').disabled=false;}
}
$('start').addEventListener('click',main);
document.querySelectorAll('#kitList .kit').forEach(lab=>{
 const input=lab.querySelector('input');
 input.addEventListener('change',async()=>{
  document.querySelectorAll('#kitList .kit').forEach(l=>l.classList.toggle('active',l.querySelector('input').checked));
  if(!lastEvents||working)return;
  working=true;$('start').disabled=true;
  try{
   phase('Trocando o kit e recriando as peças…',60);
   const missing=await renderWithKit();
   if(!missing.length)phase('Kit trocado! Ouça as peças com o novo kit.',100);
   showResults(lastEvents);
  }catch(e){phase(e?.message||'Não foi possível trocar o kit.',undefined,true);}
  finally{working=false;$('start').disabled=false;}
 });
});
$('sens').addEventListener('input',()=>{$('sensOut').textContent=$('sens').value;});
$('drumsFile').addEventListener('change',()=>{
 const f=$('drumsFile').files[0],btn=$('fileBtn');
 if(f){$('chosen').textContent=f.name+' · '+(f.size/1048576).toFixed(1)+' MB';btn.classList.add('has-file');btn.innerHTML='✔ '+f.name+'<br><small style="font-weight:500">toque para trocar</small>';}
});
$('downloadMidi')?.addEventListener('click',()=>{if(midiBlob)download(midiBlob,baseName+'_bateria.mid');});
$('downloadZip')?.addEventListener('click',async()=>{
 if(!outputs)return;
 phase('Montando o ZIP com as peças e o MIDI…',100);
 const files=Object.entries(outputs).map(([piece,blob])=>({name:baseName+'_'+piece+'.wav',blob}));
 if(midiBlob)files.push({name:baseName+'_bateria.mid',blob:midiBlob});
 const zip=await zipBlobs(files);
 download(zip,baseName+'_pecas.zip');
 phase('ZIP com '+files.length+' arquivos baixado.',100);
});
window.addEventListener('pagehide',stopPreview);

/* ---------- Bateria vinda do separador (sem baixar nem reenviar) ----------
 * O separador grava o blob da bateria em aps-drums-handoff-v1/sessions/latest
 * e navega para cá com ?importDrums=1. Ao abrir, a pista pendente é carregada
 * no passo 1, pronta para o "Abrir por peça", e consumida uma única vez.
 * Sem o parâmetro, a tela funciona como sempre: enviar o arquivo à mão. */
const DRUMS_HANDOFF_DB='aps-drums-handoff-v1';
const DRUMS_HANDOFF_MAX_AGE_MS=30*60*1000;
function wantedDrumsImport(){
 const params=new URLSearchParams(location.search);
 if(params.get('importDrums')!=='1')return false;
 params.delete('importDrums');
 const qs=params.toString();
 try{history.replaceState({},'',location.pathname+(qs?'?'+qs:'')+location.hash);}catch{}
 return true;
}
function openDrumsHandoffDb(){
 return new Promise((resolve,reject)=>{
  if(!window.indexedDB)return reject(Error('Este navegador não permite a transferência automática.'));
  const r=indexedDB.open(DRUMS_HANDOFF_DB,1);
  r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('sessions'))r.result.createObjectStore('sessions');};
  r.onsuccess=()=>resolve(r.result);
  r.onerror=()=>reject(r.error);
 });
}
async function readDrumsHandoffRow(consume){
 let db;
 try{
  db=await openDrumsHandoffDb();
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
function showChosenDrums(file){
 if(!file)return;
 $('chosen').textContent=file.name+' · '+(file.size/1048576).toFixed(1)+' MB';
 const btn=$('fileBtn');
 btn.classList.add('has-file');
 btn.innerHTML='✔ '+file.name+'<br><small style="font-weight:500">recebida do separador · toque para trocar</small>';
}
function assignDrumsFile(file){
 handedDrumsFile=file;
 const picker=$('drumsFile');
 try{
  const dt=new DataTransfer();
  dt.items.add(file);
  picker.files=dt.files;
 }catch{}
 picker.dispatchEvent(new Event('change'));
 if(!picker.files?.length)showChosenDrums(file);
}
async function importDrumsHandoff(){
 if(!wantedDrumsImport())return;
 try{
  const row=await readDrumsHandoffRow(false);
  if(!row||!row.blob||!(row.blob instanceof Blob)||!row.blob.size){
   phase('Não encontrei a bateria enviada do separador. Escolha o arquivo manualmente, no passo 1.',0,true);
   return;
  }
  if(row.createdAt&&Date.now()-Number(row.createdAt)>DRUMS_HANDOFF_MAX_AGE_MS){
   await readDrumsHandoffRow(true);
   phase('A bateria enviada do separador expirou. Volte ao separador e toque em Abrir bateria por peça de novo.',0,true);
   return;
  }
  const name=row.name||'bateria.mp3';
  const file=new File([row.blob],name,{type:row.type||row.blob.type||'audio/mpeg'});
  assignDrumsFile(file);
  await readDrumsHandoffRow(true);
  phase('Bateria recebida do separador: '+name+'. Agora toque em Abrir por peça, no passo 2.',0);
 }catch(e){
  phase('Não foi possível carregar a bateria do separador. Escolha o arquivo manualmente, no passo 1.',0,true);
  console.error(e);
 }
}
importDrumsHandoff();

/* ---------- Abrir por peças (DAW) e abrir o MIDI (editor MIDI e Sampler) ----------
 * Especificação do dono, 28/12/2026:
 * - "Abrir peças na DAW": os WAVs das peças JÁ RENDERIZADAS com o kit, o
 *   estilo e os timbres escolhidos nesta tela são gravados no banco próprio
 *   (aps-drum-pieces-transfer-v1, store sessions, chave latest) e a DAW
 *   (daw.html?importDrumPieces=1) consome a entrega uma única vez: uma pista
 *   de áudio por peça, no modo leve. A entrega vai SEM MIDI (midi: null).
 * - "Abrir MIDI no editor": o MESMO MIDI do "Baixar MIDI" (golpes ORIGINAIS
 *   detectados, sem quantizar — a quantização é uma etapa separada, que o
 *   dono aplica depois no editor, se quiser) é gravado no banco do MIDI e
 *   Sampler (aps-midi-file-transfer-v1) junto com o kit escolhido aqui, e a
 *   navegação vai DIRETO para midi-sampler.html?importMidi=1, onde as notas
 *   abrem no piano roll já com o som desse kit carregado.
 * Até 28/12/2026 o botão do MIDI mandava peças+MIDI para a DAW, que só
 * mostrava um aviso com o botão "Corrigir golpes" — divergia da
 * especificação e foi substituído por este caminho direto.
 * Mesmo padrão resiliente do separador: só navega depois do commit e, se a
 * conexão estiver fechando, reabre o banco e tenta uma vez. */
const PIECES_DAW_DB='aps-drum-pieces-transfer-v1';
let sendingDaw=false;
function openPiecesDawDb(){
 return new Promise((resolve,reject)=>{
  if(!window.indexedDB)return reject(Error('Este navegador não permite a transferência automática.'));
  const r=indexedDB.open(PIECES_DAW_DB,1);
  r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('sessions'))r.result.createObjectStore('sessions');};
  r.onsuccess=()=>{const conn=r.result;conn.onversionchange=()=>{try{conn.close();}catch{}};resolve(conn);};
  r.onerror=()=>reject(r.error);
  r.onblocked=()=>reject(Error('O acesso ao armazenamento local está bloqueado por outra aba do APS. Feche as outras abas do estúdio e tente novamente.'));
 });
}
/* Escolha das peças que vão para a DAW (pedido do dono, 29/12/2026): cada
 * peça do resultado tem a caixa "Enviar à DAW", marcada por padrão; a
 * entrega (aps-drum-pieces-transfer-v1) leva SÓ as marcadas. Sem caixas no
 * DOM, vão todas, como antes. O MIDI não entra nesta escolha: ele só sai
 * pelo botão de MIDI, como já era. */
function selectedPieceIds(){
 const boxes=[...document.querySelectorAll('#result .daw-sel')];
 if(!boxes.length)return Object.keys(outputs||{});
 return boxes.filter(b=>b.checked).map(b=>b.value);
}
function piecesDelivery(includeMidi){
 const sel=selectedPieceIds();
 const pieces=Object.entries(outputs||{}).filter(([piece])=>sel.includes(piece)).map(([piece,blob])=>({id:piece,name:(D.NAMES[piece]||piece)+'.wav',type:'audio/wav',blob}));
 const midi=includeMidi&&midiBlob?{name:baseName+'_bateria.mid',type:'audio/midi',blob:midiBlob}:null;
 return {pieces,midi};
}
async function sendPiecesToDaw(editMidi){
 if(sendingDaw||!outputs)return;
 const {pieces,midi}=piecesDelivery(editMidi);
 if(!pieces.length){phase(Object.keys(outputs).length?'Marque ao menos uma peça para enviar à DAW.':'Abra a bateria por peça primeiro.',0,true);return;}
 sendingDaw=true;
 const btnP=$('openPiecesDaw'),btnM=$('openMidiDaw');
 if(btnP)btnP.disabled=true;
 if(btnM)btnM.disabled=true;
 phase(editMidi?'Abrindo as peças e o MIDI na DAW…':'Abrindo as peças na DAW…',100);
 let db;
 try{
  db=await openPiecesDawDb();
  const bpm=Math.max(40,Math.min(240,Number($('bpm').value)||120));
  const row={id:Date.now()+'-'+Math.random().toString(36).slice(2),name:baseName,bpm,pieces,midi,createdAt:Date.now()};
  const putRow=()=>new Promise((resolve,reject)=>{
   const tx=db.transaction('sessions','readwrite');
   tx.objectStore('sessions').put(row,'latest');
   tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||Error('Não foi possível salvar as peças para abrir na DAW.'));
  });
  try{await putRow();}
  catch(e){
   if(!(e&&(e.name==='InvalidStateError'||/connection is closing/i.test(String(e.message||e)))))throw e;
   try{db.close();}catch{}
   db=await openPiecesDawDb();
   await putRow();
  }
  location.href='./daw.html?modulo=mixagem&importDrumPieces=1'+(editMidi?'&editMidi=1':'');
 }catch(e){
  phase('Não foi possível abrir na DAW: '+(e?.message||'tente novamente.'),undefined,true);
 }finally{
  try{db?.close();}catch{}
  sendingDaw=false;
  if(btnP)btnP.disabled=false;
  if(btnM)btnM.disabled=false;
 }
}
$('openPiecesDaw')?.addEventListener('click',()=>sendPiecesToDaw(false));
/* ---------- Abrir o MIDI DIRETO no editor (MIDI e Sampler), com o kit escolhido ---------- */
const MIDI_SAMPLER_DB='aps-midi-file-transfer-v1';
function openMidiSamplerDb(){
 return new Promise((resolve,reject)=>{
  if(!window.indexedDB)return reject(Error('Este navegador não permite a transferência automática.'));
  const r=indexedDB.open(MIDI_SAMPLER_DB,1);
  r.onupgradeneeded=()=>{if(!r.result.objectStoreNames.contains('sessions'))r.result.createObjectStore('sessions');};
  r.onsuccess=()=>{const conn=r.result;conn.onversionchange=()=>{try{conn.close();}catch{}};resolve(conn);};
  r.onerror=()=>reject(r.error);
  r.onblocked=()=>reject(Error('O acesso ao armazenamento local está bloqueado por outra aba do APS. Feche as outras abas do estúdio e tente novamente.'));
 });
}
async function sendMidiToSampler(){
 if(sendingDaw)return;
 if(!midiBlob){phase('Abra a bateria por peça primeiro.',0,true);return;}
 sendingDaw=true;
 const btnP=$('openPiecesDaw'),btnM=$('openMidiDaw');
 if(btnP)btnP.disabled=true;
 if(btnM)btnM.disabled=true;
 phase('Abrindo o MIDI no editor, com o som do kit escolhido…',100);
 let db;
 try{
  db=await openMidiSamplerDb();
  const bpm=Math.max(40,Math.min(240,Number($('bpm').value)||120));
  const row={id:Date.now()+'-'+Math.random().toString(36).slice(2),name:baseName+'_bateria.mid',bpm,blob:midiBlob,kit:samplerKitValue(),createdAt:Date.now()};
  const putRow=()=>new Promise((resolve,reject)=>{
   const tx=db.transaction('sessions','readwrite');
   tx.objectStore('sessions').put(row,'latest');
   tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||Error('Não foi possível salvar o MIDI para abrir no editor.'));
  });
  try{await putRow();}
  catch(e){
   if(!(e&&(e.name==='InvalidStateError'||/connection is closing/i.test(String(e.message||e)))))throw e;
   try{db.close();}catch{}
   db=await openMidiSamplerDb();
   await putRow();
  }
  location.href='./midi-sampler.html?importMidi=1';
 }catch(e){
  phase('Não foi possível abrir o MIDI no editor: '+(e?.message||'tente novamente.'),undefined,true);
 }finally{
  try{db?.close();}catch{}
  sendingDaw=false;
  if(btnP)btnP.disabled=false;
  if(btnM)btnM.disabled=false;
 }
}
$('openMidiDaw')?.addEventListener('click',()=>sendMidiToSampler());
