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
let working=false,player=null,outputs=null,midiBlob=null,baseName='bateria';
let lastCtx=null,lastEvents=null,lastLength=0,lastSr=44100,kitsJson=null;
let lastDecoded=null,lastKitKey=null,timbres={},currentStyle='natural';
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

function phase(msg,percent,error=false){
 const el=$('phase');if(!el)return;
 el.textContent=msg;el.style.color=error?'#ffb4a8':'#dbcaab';
 if(percent!==undefined)$('bar').style.width=percent+'%';
}
function download(blob,name){const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);}
function stopPreview(){try{player?.pause();}catch{}player=null;}
async function preview(blob){stopPreview();const u=URL.createObjectURL(blob);const a=new Audio(u);player=a;a.onended=()=>URL.revokeObjectURL(u);await a.play();}

async function decodeFile(ctx,file){
 const buf=await ctx.decodeAudioData(await file.arrayBuffer());
 const sr=buf.sampleRate,mono=new Float32Array(buf.length);
 for(let c=0;c<buf.numberOfChannels;c++){const d=buf.getChannelData(c);for(let i=0;i<buf.length;i++)mono[i]+=d[i]/buf.numberOfChannels;}
 return {mono,sr,duration:buf.duration};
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
 outputs={};
 for(const [piece,track] of Object.entries(tracks))outputs[piece]=pcmToWav(track,track,lastSr);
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
  card.innerHTML=`<h3>${D.NAMES[piece]||piece} · ${counts[piece]||0} golpes</h3><div class="buttons"><button class="listen">▶ Ouvir</button><button class="dl">↓ Baixar WAV</button><button class="tbtn">🎛 Timbre</button></div>`;
  card.querySelector('.listen').onclick=()=>preview(outputs[piece]).catch(e=>phase('Erro ao tocar: '+e.message,undefined,true));
  card.querySelector('.dl').onclick=()=>download(outputs[piece],baseName+'_'+piece+'.wav');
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
 const file=$('drumsFile').files[0];
 if(!file){phase('Escolha a pista de bateria primeiro.',0,true);return;}
 if(!D||!K||!T){phase('Os módulos da bateria não carregaram. Recarregue a página.',0,true);return;}
 working=true;$('start').disabled=true;$('resultsPanel').hidden=true;stopPreview();outputs=null;
 timbres={};currentStyle='natural';lastDecoded=null;lastKitKey=null;
 baseName=(file.name||'bateria').replace(/\.[^.]+$/,'').replace(/[^a-z0-9_-]/gi,'_').slice(0,40)||'bateria';
 try{
  phase('Lendo a pista de bateria…',10);
  const ctx=new (window.AudioContext||window.webkitAudioContext)({sampleRate:44100});
  const {mono,sr}=await decodeFile(ctx,file);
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
