/* APS band workflow: mix in-place with undo, then listen/export from a separate render. */
(function(){
'use strict';
const get=id=>document.getElementById(id), host=get('apsBandMixer'), Core=window.APSBandFinalizeCore, bridge=window.APSMixBridge;
if(!host||!Core||!bridge)return;
const panel=document.createElement('details');panel.id='apsBandFinalize';panel.className='aps-dyn';panel.open=true;
panel.innerHTML=`<summary>Finalizar banda</summary>
<div class="aps-band-simple"><p>Três passos pra ouvir sua banda com mais definição, sem mexer nos arquivos originais.</p>
<div class="aps-dyn-actions"><button id="bandQuickImport" class="mini" type="button">1 · Importar as pistas</button>
<label>2 · Escolher o som<select id="bandQuickSound"><option value="natural">Natural · preservar a dinâmica</option><option value="clear">Mais claro · instrumentos definidos</option><option value="impact">Mais impacto · graves presentes</option></select></label>
<button id="bandQuickRun" class="mini primary" type="button">3 · Preparar meu som</button></div>
<p class="sub">As pistas devem começar juntas. Se você só tem um MP3 estéreo, use o separador antes de mixar cada instrumento.</p></div>
<details id="bandAdvanced"><summary>Opções avançadas</summary>
<div class="aps-dyn-grid">
<label>Estilo da mix<select id="bandGenre"></select></label>
<label>Alvo da master<select id="bandTarget"><option value="-16">−16 LUFS · mais dinâmica</option><option value="-14" selected>−14 LUFS · equilibrado</option><option value="-12">−12 LUFS · mais presente</option></select></label>
<label>Teto de pico estimado<select id="bandCeil"><option value="-2">−2 dBTP</option><option value="-1" selected>−1 dBTP</option></select></label>
<label>Referência opcional<input type="file" id="bandReference" accept="audio/*,.wav,.flac,.m4a,.mp3"></label>
</div>
<label class="aps-dyn-check"><input type="checkbox" id="bandBleed"> Sugerir redução de vazamento em bumbo, caixa e tons</label>
<label class="aps-dyn-check"><input type="checkbox" id="bandEQ" checked> Aplicar equalização suave na master</label>
<div class="aps-dyn-actions"><button id="bandRun" class="mini primary" type="button">Mixar e preparar master</button><button id="bandUseMix" class="mini" type="button">Masterizar minha mix atual</button></div>
<p class="sub">Para mudar o timbre sem apagar a execução: <a href="./bateria.html#aps-drum-analyzer" target="_blank" rel="noopener">trocar samples de bateria ↗</a> · <button id="bandOpenBass" class="mini" type="button">Abrir AmpS (Baixo)</button> · ou selecione uma pista e importe um take alinhado em “Comparar com outro take”.</p></details><p id="bandStatus" class="status" role="status" aria-live="polite">Importe as pistas alinhadas e prepare uma prévia.</p>
<div id="bandReport" class="sub" hidden></div>
<div class="aps-dyn-actions" id="bandPreview" hidden><button id="bandPlay" class="mini" type="button">▶ Ouvir mix</button><label>Comparar <select id="bandCompare"><option value="before">Antes · sessão original</option><option value="mix">Só a mixagem</option><option value="master">Depois · master pronta</option></select></label><button id="bandDownloadMix" class="mini" type="button">↓ Mix WAV 24 bits</button><button id="bandDownloadMaster" class="mini" type="button">↓ Master WAV 24 bits</button></div>`;
host.append(panel);
const label=()=>get('bandStatus'), presets=get('bandGenre'), preview=get('bandPreview'), resultView=get('bandReport');
Object.entries(window.APSMixAI.GENRES).forEach(([k,v])=>presets.add(new Option(v.label,k)));
const say=(message,error=false)=>{label().textContent=message;label().dataset.kind=error?'error':'';};
let ctx, source, at=0, pos=0, version=0, state=null, busy=false, pick='master', clickId=0;
const actionIds=['bandQuickRun','bandQuickImport','bandRun','bandUseMix','apsAIMix'];
const configIds=['bandQuickSound','bandGenre','bandTarget','bandCeil','bandReference','bandEQ','bandBleed'];
const secondsMsg='Importando as pistas… espere terminar para preparar o som.';
function syncActions(){
 const importing=bridge.blocked?.()==='import';
 for(const id of actionIds){const button=get(id);if(button)button.disabled=busy||importing;}
 for(const id of configIds){const field=get(id);if(field)field.disabled=busy;}
 if(importing&&!busy)say(secondsMsg);
 else if(!busy&&label().textContent===secondsMsg)say('A importação terminou. Confira as pistas e prepare seu som.');
}
window.addEventListener('aps:import-state',syncActions);
function stop(keep=true){
 if(source){if(keep)pos=Math.max(0,ctx.currentTime-at);source.onended=null;try{source.stop();}catch{}source.disconnect();source=null;}
 if(!keep)pos=0;clickId++;paint();
}
function stale(){
 version++;stop(false);
 if(state){state=null;preview.hidden=true;resultView.hidden=true;say('A sessão mudou. Prepare uma nova prévia.');}
}
window.addEventListener('aps:change',stale);
for(const id of ['bandQuickSound','bandGenre','bandTarget','bandCeil','bandReference','bandEQ','bandBleed','bypass','masterGain','masterComp'])get(id)?.addEventListener('change',stale);
function work(channels,rate,settings,meterOnly=false){
 if(typeof Worker!=='function')return Promise.reject(Error('A finalização em segundo plano precisa de um navegador com Web Workers.'));
 return new Promise((resolve,reject)=>{
   const w=new Worker('./aps-master-worker.js?v=1');
   const close=()=>{clearTimeout(timer);w.terminate();};
   const timer=setTimeout(()=>{close();reject(Error('A masterização demorou demais. Experimente um trecho menor.'));},120000);
   w.onerror=()=>{close();reject(Error('O motor de master não carregou. Atualize a página.'));};
   w.onmessage=e=>{close();e.data.error?reject(Error(e.data.error)):resolve(e.data.result);};
   try{w.postMessage({channels,rate,settings,meterOnly},channels.map(v=>v.buffer));}catch(e){close();reject(e);}
 });
}
const okSpan=t=>t>=.45&&t<=((navigator.deviceMemory??8)<=4?180:480);
const intentions={
 natural:{target:-16,eq:false,comp:.82,width:.95,bright:-.25,space:.66,duck:.6},
 clear:{target:-14,eq:true,comp:.95,width:1,bright:1.1,space:.76,duck:.8},
 impact:{target:-12,eq:true,comp:1.15,width:1.03,bright:.15,space:.8,duck:1.15}
};
const copies=b=>[new Float32Array(b.getChannelData(0)),new Float32Array(b.getChannelData(1))];
async function run(mixFirst,quick=false){
 if(busy)return;
 const blocked=bridge.blocked?.();
 if(blocked){syncActions();if(blocked!=='import')say(blocked==='record'?'Pare a gravação antes de finalizar.':'Aguarde o processamento da sessão antes de finalizar.');return;}
 const list=bridge.all();if(list.length<(mixFirst?2:1)){say(mixFirst?'São precisas pelo menos duas pistas para mixar a banda.':'Importe ou grave uma pista primeiro.',true);return;}
 if(bridge.isRecording()){say('Pare a gravação antes de finalizar.',true);return;}
 if(!okSpan(bridge.total())){say('Use uma sessão de 0,5 segundo a 8 minutos; em aparelhos com pouca memória o limite é de 3 minutos.',true);return;}
 if(get('bypass').checked){say('Desative “Ouvir sem efeitos (A/B)” antes de finalizar.',true);return;}
 busy=true;stop(false);state=null;preview.hidden=true;resultView.hidden=true;
 syncActions();
 try{
   bridge.stop();
   const intent=quick?(intentions[get('bandQuickSound').value]||intentions.natural):null;
   const controls={target:intent?.target??Number(get('bandTarget').value),ceiling:Number(get('bandCeil').value),eq:intent?.eq??get('bandEQ').checked};
   const ref=get('bandReference').files?.[0],curPreset=presets.value,bleed=quick||get('bandBleed').checked;
   let before=null, beforeLufs=null;
   if(mixFirst){
    const v=version;
    say('Guardando o som que você tinha antes…');
    before=await bridge.renderMix();
    if(version!==v)throw Error('A sessão mudou. Tente de novo.');
    beforeLufs=(await work(copies(before),before.sampleRate,{},true)).lufs;
    if(version!==v)throw Error('A sessão mudou. Tente de novo.');
    const genre=get('apsAIGenre'),opt=get('apsAIOptBleed');genre.value=curPreset;opt.checked=bleed;
    say('Analisando e equilibrando os instrumentos…');
    await window.APSMixAI.aiMix(intent);bridge.stop();
   }
   const thisVersion=version;
   say('Renderizando a mix da sessão…');
   const b=await bridge.renderMix();
   if(version!==thisVersion)throw Error('A sessão mudou durante a renderização. Prepare outra vez.');
   if(ref){
     if(ref.size>60*1024*1024)throw Error('Use uma referência de até 60 MB.');
     ctx=ctx||new AudioContext();
     const rb=await ctx.decodeAudioData(await ref.arrayBuffer());
     if(rb.duration<.45)throw Error('Use uma referência com pelo menos meio segundo.');
     const refStats=await window.APSMixAI.analyze(rb), mixStats=await window.APSMixAI.analyze(b);
     if(refStats.silent)throw Error('A referência selecionada está em silêncio.');
     controls.match=Core.matchCurve(mixStats.bands,refStats.bands);
   }
   say('Masterizando no aparelho e conferindo picos…');
   const channels=copies(b),rate=b.sampleRate;
   const output=await work(channels,rate,controls);
   if(version!==thisVersion)throw Error('A sessão mudou durante a masterização. Prepare outra vez.');
   const master=new AudioBuffer({length:output.channels[0].length,numberOfChannels:2,sampleRate:rate});
   output.channels.forEach((ch,i)=>master.copyToChannel(ch,i));
   const quiet=Math.min(beforeLufs??Infinity,output.before,output.after);
   const gain=v=>Math.pow(10,(quiet-v)/20);
   state={before,mix:b,master,gains:{before:before?gain(beforeLufs):1,mix:gain(output.before),master:gain(output.after)}};
   resultView.textContent=quick?'Ouça o antes e depois no mesmo volume. Seu arquivo final mantém o volume da master.':'Mix '+output.before.toFixed(1)+' LUFS · Master '+output.after.toFixed(1)+' LUFS · Pico estimado '+output.tpAfter.toFixed(1)+' dBTP'+(ref?' · Referência analisada':'')+'. Comparação no mesmo volume; o arquivo mantém o volume final.';
   resultView.hidden=false;preview.hidden=false;pick='master';pos=0;
   get('bandCompare').options[0].disabled=!before;paint();
   say(Math.abs(output.after-controls.target)>.9?'Prévia pronta. O limitador preservou o teto; o volume final não bateu o alvo exato.':'Prévia pronta. Compare e baixe a versão que já ouviu.');
 }catch(e){say(e.message,true);}
 finally{busy=false;syncActions();}
}
const playLabels={before:'Antes',mix:'Só a mixagem',master:'Depois'};
function paint(){get('bandPlay').textContent=source?'■ Pausar':'▶ Ouvir '+playLabels[pick].toLowerCase();get('bandCompare').value=pick;}
window.addEventListener('aps:mic-play',()=>stop(true));
async function play(){
 window.dispatchEvent(new Event('aps:band-play'));
 const take=state,choice=pick,id=++clickId;if(!take)return;bridge.stop();ctx=ctx||new AudioContext();await ctx.resume();if(state!==take||clickId!==id||pick!==choice)return;
 const b=take[choice];if(!b)return;
 if(pos>=b.duration-.01)pos=0;
 const g=ctx.createGain(),s=ctx.createBufferSource();s.buffer=b;g.gain.value=take.gains[choice];s.connect(g);g.connect(ctx.destination);source=s;
 s.onended=()=>{s.disconnect();g.disconnect();if(source!==s)return;source=null;pos=0;paint();};source.start(0,pos);at=ctx.currentTime-pos;paint();
}
get('bandOpenBass').onclick=()=>{document.querySelector('[data-aps-tab="baixo"]')?.click();};
get('bandQuickImport').onclick=()=>get('apsMixImport').click();
get('bandQuickRun').onclick=()=>run(true,true);
get('bandRun').onclick=()=>run(true);
get('bandUseMix').onclick=()=>run(false);
get('bandPlay').onclick=()=>{if(source){stop(true);paint();}else play().catch(e=>say(e.message,true));};
get('bandCompare').onchange=()=>{const value=get('bandCompare').value;if(!state?.[value]){paint();return;}const wasPlaying=!!source;stop(true);pick=value;paint();if(wasPlaying)play().catch(e=>say(e.message,true));};
function download(which){
 if(!state)return;
 try{
 const b=state[which],w=Core.wav24([b.getChannelData(0),b.getChannelData(1)],b.sampleRate);
 const url=URL.createObjectURL(new Blob([w],{type:'audio/wav'}));const a=document.createElement('a');
 const name=(get('projectName')?.value||'Sessão APS').replace(/[^\p{L}\p{N} _.-]/gu,'_').slice(0,80);
 a.href=url;a.download=name+'_'+which+'_24bit.wav';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
 }catch(e){say(e.message,true);}
}
get('bandDownloadMix').onclick=()=>download('mix');
get('bandDownloadMaster').onclick=()=>download('master');
syncActions();
})();
