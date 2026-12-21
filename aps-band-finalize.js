/* APS band workflow: mix in-place with undo, then listen/export from a separate render. */
(function(){
'use strict';
const get=id=>document.getElementById(id), host=get('apsBandMixer'), Core=window.APSBandFinalizeCore, bridge=window.APSMixBridge;
if(!host||!Core||!bridge)return;
const panel=document.createElement('details');panel.id='apsBandFinalize';panel.className='aps-dyn';panel.open=true;
panel.innerHTML=`<summary>Finalizar banda</summary>
<p class="sub">Prepare a mix por pista, compare a master no mesmo volume e exporte WAV estéreo de 24 bits. Este fluxo roda no aparelho.</p>
<div class="aps-dyn-grid">
<label>Estilo da mix<select id="bandGenre"></select></label>
<label>Alvo da master<select id="bandTarget"><option value="-16">−16 LUFS · mais dinâmica</option><option value="-14" selected>−14 LUFS · equilibrado</option><option value="-12">−12 LUFS · mais presente</option></select></label>
<label>Teto de pico estimado<select id="bandCeil"><option value="-2">−2 dBTP</option><option value="-1" selected>−1 dBTP</option></select></label>
<label>Referência opcional<input type="file" id="bandReference" accept="audio/*,.wav,.flac,.m4a,.mp3"></label>
</div>
<label class="aps-dyn-check"><input type="checkbox" id="bandBleed"> Sugerir redução de vazamento em bumbo, caixa e tons</label>
<label class="aps-dyn-check"><input type="checkbox" id="bandEQ" checked> Aplicar equalização suave na master</label>
<div class="aps-dyn-actions"><button id="bandRun" class="mini primary" type="button">Mixar e preparar master</button><button id="bandUseMix" class="mini" type="button">Masterizar minha mix atual</button></div>
<p class="sub">Para mudar o timbre sem apagar a execução: <a href="./bateria.html#aps-drum-analyzer" target="_blank" rel="noopener">trocar samples de bateria ↗</a> · <button id="bandOpenBass" class="mini" type="button">Abrir AmpS (Baixo)</button> · ou selecione uma pista e importe um take alinhado em “Comparar com outro take”.</p><p id="bandStatus" class="status" role="status" aria-live="polite">Importe as pistas alinhadas e prepare uma prévia.</p>
<div id="bandReport" class="sub" hidden></div>
<div class="aps-dyn-actions" id="bandPreview" hidden><button id="bandPlay" class="mini" type="button">▶ Ouvir mix</button><button id="bandCompare" class="mini" type="button" aria-pressed="false">Alternar pra master</button><button id="bandDownloadMix" class="mini" type="button">↓ Mix WAV 24 bits</button><button id="bandDownloadMaster" class="mini" type="button">↓ Master WAV 24 bits</button></div>`;
host.append(panel);
const label=()=>get('bandStatus'), presets=get('bandGenre'), preview=get('bandPreview'), resultView=get('bandReport');
Object.entries(window.APSMixAI.GENRES).forEach(([k,v])=>presets.add(new Option(v.label,k)));
const say=(message,error=false)=>{label().textContent=message;label().dataset.kind=error?'error':'';};
let ctx, source, at=0, pos=0, version=0, state=null, busy=false, masterOn=false;
function stop(keep=true){
 if(source){if(keep)pos=Math.max(0,ctx.currentTime-at);source.onended=null;try{source.stop();}catch{}source.disconnect();source=null;}
 if(!keep)pos=0;get('bandPlay').textContent=masterOn?'▶ Ouvir master':'▶ Ouvir mix';
}
function stale(){
 version++;stop(false);
 if(state){state=null;preview.hidden=true;resultView.hidden=true;say('A sessão mudou. Prepare uma nova prévia.');}
}
window.addEventListener('aps:change',stale);
for(const id of ['bandGenre','bandTarget','bandCeil','bandReference','bandEQ','bandBleed','bypass','masterGain','masterComp'])get(id)?.addEventListener('change',stale);
function work(channels,rate,settings){
 if(typeof Worker!=='function')return Promise.reject(Error('A finalização em segundo plano precisa de um navegador com Web Workers.'));
 return new Promise((resolve,reject)=>{
   const w=new Worker('./aps-master-worker.js?v=1');
   const close=()=>{clearTimeout(timer);w.terminate();};
   const timer=setTimeout(()=>{close();reject(Error('A masterização demorou demais. Experimente um trecho menor.'));},120000);
   w.onerror=()=>{close();reject(Error('O motor de master não carregou. Atualize a página.'));};
   w.onmessage=e=>{close();e.data.error?reject(Error(e.data.error)):resolve(e.data.result);};
   try{w.postMessage({channels,rate,settings},channels.map(v=>v.buffer));}catch(e){close();reject(e);}
 });
}
const okSpan=t=>t>=.45&&t<=((navigator.deviceMemory??8)<=4?180:480);
async function run(mixFirst){
 if(busy)return;
 const list=bridge.all();if(list.length<(mixFirst?2:1)){say(mixFirst?'São precisas pelo menos duas pistas para mixar a banda.':'Importe ou grave uma pista primeiro.',true);return;}
 if(bridge.isRecording()){say('Pare a gravação antes de finalizar.',true);return;}
 if(!okSpan(bridge.total())){say('Use uma sessão de 0,5 segundo a 8 minutos; em aparelhos com pouca memória o limite é de 3 minutos.',true);return;}
 if(get('bypass').checked){say('Desative “Ouvir sem efeitos (A/B)” antes de finalizar.',true);return;}
 busy=true;stop(false);state=null;preview.hidden=true;resultView.hidden=true;
 const buttons=['bandRun','bandUseMix','apsAIMix','bandGenre','bandTarget','bandCeil','bandReference','bandEQ','bandBleed'].map(get).filter(Boolean);buttons.forEach(b=>b.disabled=true);
 try{
   bridge.stop();
   const controls={target:Number(get('bandTarget').value),ceiling:Number(get('bandCeil').value),eq:get('bandEQ').checked};
   const ref=get('bandReference').files?.[0],curPreset=presets.value,bleed=get('bandBleed').checked;
   if(mixFirst){
    const genre=get('apsAIGenre'),opt=get('apsAIOptBleed');genre.value=curPreset;opt.checked=bleed;
    say('Analisando instrumentos e preparando a mixagem…');
    await window.APSMixAI.aiMix();bridge.stop();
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
   const channels=[new Float32Array(b.getChannelData(0)),new Float32Array(b.getChannelData(1))],rate=b.sampleRate;
   const output=await work(channels,rate,controls);
   if(version!==thisVersion)throw Error('A sessão mudou durante a masterização. Prepare outra vez.');
   const master=new AudioBuffer({length:output.channels[0].length,numberOfChannels:2,sampleRate:rate});
   output.channels.forEach((ch,i)=>master.copyToChannel(ch,i));
   state={mix:b,master,gains:Core.gains(output.before,output.after)};
   resultView.textContent='Mix '+output.before.toFixed(1)+' LUFS · Master '+output.after.toFixed(1)+' LUFS · Pico estimado '+output.tpAfter.toFixed(1)+' dBTP'+(ref?' · Referência analisada':'')+'. A comparação reduz o volume da versão mais alta; o arquivo mantém o volume final.';
   resultView.hidden=false;preview.hidden=false;masterOn=false;pos=0;paint();
   say(Math.abs(output.after-controls.target)>.9?'Prévia pronta. O limitador preservou o teto; o volume final não bateu o alvo exato.':'Prévia pronta. Compare e baixe a versão que já ouviu.');
 }catch(e){say(e.message,true);}
 finally{busy=false;buttons.forEach(b=>b.disabled=false);}
}
function paint(){get('bandPlay').textContent=source?'■ Pausar':masterOn?'▶ Ouvir master':'▶ Ouvir mix';get('bandCompare').textContent=masterOn?'Alternar pra mix':'Alternar pra master';get('bandCompare').setAttribute('aria-pressed',String(masterOn));}
async function play(){
 const take=state;if(!take)return;bridge.stop();ctx=ctx||new AudioContext();await ctx.resume();if(state!==take)return;
 const b=masterOn?take.master:take.mix;
 if(pos>=b.duration-.01)pos=0;
 const g=ctx.createGain(),s=ctx.createBufferSource();s.buffer=b;g.gain.value=take.gains[masterOn?1:0];s.connect(g);g.connect(ctx.destination);source=s;
 s.onended=()=>{if(source!==s)return;source=null;pos=0;paint();};source.start(0,pos);at=ctx.currentTime-pos;paint();
}
get('bandOpenBass').onclick=()=>{document.querySelector('[data-aps-tab="baixo"]')?.click();};
get('bandRun').onclick=()=>run(true);
get('bandUseMix').onclick=()=>run(false);
get('bandPlay').onclick=()=>{if(source){stop(true);paint();}else play().catch(e=>say(e.message,true));};
get('bandCompare').onclick=()=>{const wasPlaying=!!source;stop(true);masterOn=!masterOn;paint();if(wasPlaying)play().catch(e=>say(e.message,true));};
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
})();
