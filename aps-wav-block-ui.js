(function(){
 'use strict';
 const host=document.getElementById('apsBandFinalize');if(!host)return;
 const section=document.createElement('details');section.className='aps-dyn';section.id='apsFullMix';
 section.innerHTML='<summary>Mix integral em blocos (teste)</summary><p class="sub">Exporte as pistas com o mesmo início, a mesma taxa e os volumes já escolhidos. Mantenha a mix como foi exportada ou experimente o equilíbrio suave por instrumento. A master opcional ajusta o volume da música inteira sem comprimir os trechos separadamente. Os arquivos ficam no aparelho.</p><label>Pistas WAV ou M4A completas <input id="fullMixFiles" type="file" accept=".wav,.m4a,audio/wav,audio/x-wav,audio/mp4" multiple></label><label>Som da mix <select id="fullMixMode"><option value="plain">Como exportado</option><option value="balanced">Equilibrar banda · suave</option></select></label><label>Finalização <select id="fullMixTarget"><option value="">Só mix, sem master</option><option value="-16">Master natural · alvo −16 LUFS</option><option value="-14">Master presente · alvo −14 LUFS</option></select></label><details id="fullMixChannels" hidden><summary>Volumes por instrumento (opcional)</summary><div id="fullMixControls" class="aps-dyn-grid"></div></details><div class="aps-dyn-actions"><button id="fullMixRun" type="button" class="mini primary">Gerar mix da música inteira</button><button id="fullMixCancel" type="button" class="mini" hidden>Cancelar</button><a id="fullMixDownload" class="mini" download="APS-Mix-Integral.wav" hidden>Baixar WAV integral</a><button id="fullMixDiscard" type="button" class="mini" hidden>Liberar espaço do teste</button></div><audio id="fullMixPreview" controls preload="none" hidden></audio><progress id="fullMixProgress" max="100" value="0" hidden></progress><p id="fullMixStatus" class="sub" role="status">Use WAV PCM de 16 ou 24 bits ou M4A com AAC, com até 10 minutos.</p>';
 (document.getElementById('apsExcerpt')||host).insertAdjacentElement('afterend',section);
 const q=id=>section.querySelector('#fullMix'+id),files=q('Files'),status=q('Status'),bar=q('Progress'),run=q('Run'),cancel=q('Cancel'),download=q('Download'),discard=q('Discard');
 const mode=q('Mode'), target=q('Target'), preview=q('Preview'), channels=q('Channels'), controls=q('Controls');
 let worker,url,levels=[];
 files.addEventListener('change',()=>{
  levels=Array.from(files.files,(f,i)=>{
   const wrap=document.createElement('div'),label=document.createElement('label'),gain=document.createElement('input'),mute=document.createElement('input'),mutel=document.createElement('label');
   label.textContent=f.name+' · volume (dB)';gain.type='number';gain.min=-24;gain.max=6;gain.step=.5;gain.value=0;label.append(gain);
   mute.type='checkbox';mutel.append(mute,document.createTextNode(' Silenciar'));wrap.append(label,mutel);controls.append(wrap);return {gain,mute,wrap};
  });
  for(const e of Array.from(controls.children))if(!levels.some(l=>l.wrap===e))e.remove();
  channels.hidden=!levels.length;
 });
 function clear(){
  preview.pause();preview.removeAttribute('src');preview.load();preview.hidden=true;
  if(url){URL.revokeObjectURL(url);url=null;}
  download.hidden=discard.hidden=true;download.removeAttribute('href');
 }
 function invalidate(){
  if(!url)return;
  clear();worker?.postMessage({kind:'discard'});bar.hidden=true;status.textContent='Configuração mudou. Gere uma nova mix para ouvir.';
 }
 for(const el of [mode,target,files,controls])el.addEventListener('change',invalidate);
 function running(v){files.disabled=run.disabled=mode.disabled=target.disabled=v;for(const l of levels)l.gain.disabled=l.mute.disabled=v;cancel.hidden=!v;cancel.disabled=false;}
 function onMessage(e){
  const m=e.data;
  if(m.kind==='progress'){bar.value=m.percent;status.textContent=m.stage+'… '+m.percent+'%.';return;}
  running(false);
  if(m.kind==='ready'){
   url=URL.createObjectURL(m.file);download.href=url;download.download=m.master?"APS-Master-Integral.wav":"APS-Mix-Integral.wav";download.hidden=discard.hidden=false;preview.src=url;preview.hidden=false;bar.value=100;
   status.textContent=(m.master?'Master pronta: ':'Mix pronta: ')+m.tracks+' pistas, '+m.seconds.toFixed(1)+' s, WAV de 24 bits.'+(m.master?' '+m.master.after.toFixed(1)+' LUFS medidos; pico estimado '+m.master.peakDb.toFixed(1)+' dBTP.'+(m.master.limited?' O pico limitou o volume final.':''):m.gainDb<-.05?' Redução única de '+(-m.gainDb).toFixed(1)+' dB para evitar estouro.':'')+(m.temporaryInRam?' O navegador guardou só o WAV final temporariamente em memória.':'');return;
  }
  bar.hidden=true;status.textContent=m.message||'Não foi possível gerar a mix.';
 }
 run.onclick=()=>{
  if(files.files.length<2||files.files.length>16){status.textContent='Escolha entre 2 e 16 arquivos WAV ou M4A.';return;}
  if(typeof Worker!=='function'){status.textContent='Este navegador não oferece processamento em segundo plano para a mix integral.';return;}
  try{
   if(!worker){
    worker=new Worker('./aps-wav-block-worker.mjs?v=master1',{type:'module'});
    worker.onmessage=onMessage;
    worker.onerror=()=>{worker.terminate();worker=null;running(false);bar.hidden=true;status.textContent='O motor de mix integral não abriu neste navegador.';};
   }
   clear();running(true);bar.value=0;bar.hidden=false;status.textContent='Conferindo os arquivos e o espaço no aparelho…';
   worker.postMessage({kind:'render',files:Array.from(files.files),options:{mode:mode.value,target:target.value?Number(target.value):null,channels:levels.map(l=>({gainDb:l.gain.valueAsNumber,mute:l.mute.checked}))}});
  }catch(e){running(false);bar.hidden=true;status.textContent=e.message;}
 };
 cancel.onclick=()=>{cancel.disabled=true;status.textContent='Cancelando e limpando arquivos temporários…';worker?.postMessage({kind:'cancel'});};
 discard.onclick=()=>{worker?.postMessage({kind:'discard'});clear();status.textContent='Resultado removido do espaço temporário.';};
 window.addEventListener('pagehide',()=>{clear();worker?.postMessage({kind:'discard'});});
})();
