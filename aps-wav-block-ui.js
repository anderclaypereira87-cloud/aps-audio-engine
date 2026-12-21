(function(){
 'use strict';
 const host=document.getElementById('apsBandFinalize');if(!host)return;
 const section=document.createElement('details');section.className='aps-dyn';section.id='apsFullMix';
 section.innerHTML='<summary>Mix integral em blocos (teste)</summary><p class="sub">Exporte as pistas com o mesmo início, a mesma taxa e os volumes já escolhidos. Esta versão soma as pistas e protege contra estouro de pico; não aplica a mixagem guiada nem faz masterização. Os arquivos ficam no aparelho.</p><label>Pistas WAV ou M4A completas <input id="fullMixFiles" type="file" accept=".wav,.m4a,audio/wav,audio/x-wav,audio/mp4" multiple></label><div class="aps-dyn-actions"><button id="fullMixRun" type="button" class="mini primary">Gerar mix da música inteira</button><button id="fullMixCancel" type="button" class="mini" hidden>Cancelar</button><a id="fullMixDownload" class="mini" download="APS-Mix-Integral.wav" hidden>Baixar WAV integral</a><button id="fullMixDiscard" type="button" class="mini" hidden>Liberar espaço do teste</button></div><progress id="fullMixProgress" max="100" value="0" hidden></progress><p id="fullMixStatus" class="sub" role="status">Use WAV PCM de 16 ou 24 bits ou M4A com AAC, com até 10 minutos.</p>';
 (document.getElementById('apsExcerpt')||host).insertAdjacentElement('afterend',section);
 const q=id=>section.querySelector('#fullMix'+id),files=q('Files'),status=q('Status'),bar=q('Progress'),run=q('Run'),cancel=q('Cancel'),download=q('Download'),discard=q('Discard');
 let worker,url;
 function clear(){
  if(url){URL.revokeObjectURL(url);url=null;}
  download.hidden=discard.hidden=true;download.removeAttribute('href');
 }
 function running(v){files.disabled=run.disabled=v;cancel.hidden=!v;cancel.disabled=false;}
 function onMessage(e){
  const m=e.data;
  if(m.kind==='progress'){bar.value=m.percent;status.textContent=m.stage+'… '+m.percent+'%.';return;}
  running(false);
  if(m.kind==='ready'){
   url=URL.createObjectURL(m.file);download.href=url;download.hidden=discard.hidden=false;bar.value=100;
   status.textContent='Mix pronta: '+m.tracks+' pistas, '+m.seconds.toFixed(1)+' s, WAV de 24 bits.'+(m.gainDb<-.05?' Redução única de '+(-m.gainDb).toFixed(1)+' dB para evitar estouro.':'')+(m.temporaryInRam?' O navegador guardou só o WAV final temporariamente em memória.':'');return;
  }
  bar.hidden=true;status.textContent=m.message||'Não foi possível gerar a mix.';
 }
 run.onclick=()=>{
  if(files.files.length<2||files.files.length>16){status.textContent='Escolha entre 2 e 16 arquivos WAV ou M4A.';return;}
  if(typeof Worker!=='function'){status.textContent='Este navegador não oferece processamento em segundo plano para a mix integral.';return;}
  try{
   if(!worker){
    worker=new Worker('./aps-wav-block-worker.mjs?v=aac1',{type:'module'});
    worker.onmessage=onMessage;
    worker.onerror=()=>{worker.terminate();worker=null;running(false);bar.hidden=true;status.textContent='O motor de mix integral não abriu neste navegador.';};
   }
   clear();running(true);bar.value=0;bar.hidden=false;status.textContent='Conferindo os arquivos e o espaço no aparelho…';
   worker.postMessage({kind:'render',files:Array.from(files.files)});
  }catch(e){running(false);bar.hidden=true;status.textContent=e.message;}
 };
 cancel.onclick=()=>{cancel.disabled=true;status.textContent='Cancelando e limpando arquivos temporários…';worker?.postMessage({kind:'cancel'});};
 discard.onclick=()=>{worker?.postMessage({kind:'discard'});clear();status.textContent='Resultado removido do espaço temporário.';};
 window.addEventListener('pagehide',()=>{clear();worker?.postMessage({kind:'discard'});});
})();
