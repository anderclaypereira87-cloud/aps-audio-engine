(function(){
 'use strict';
 const B=window.APSMixBridge,host=document.getElementById('apsBandFinalize');
 if(!host||!B?.importExcerpt)return;
 const p=document.createElement('details');p.id='apsExcerpt';p.className='aps-dyn';
 p.innerHTML='<summary>Importar só um trecho (menos memória)</summary><p class="sub">Escolha as pistas que começam juntas e diga qual parte da música quer testar. A APS recorta todas no mesmo ponto, cria cópias de trabalho e não altera os arquivos originais.</p><div class="aps-dyn-grid"><label>Pistas de áudio<input id="apsExcerptFiles" type="file" accept="audio/*,.wav,.aiff,.aif,.m4a,.flac,.mp3,.ogg" multiple></label><label>Começar em (segundos)<input id="apsExcerptStart" type="number" value="0" min="0" step="0.01"></label><label>Duração (segundos)<input id="apsExcerptLength" type="number" value="36" min="1" max="180" step="0.01"></label></div><div class="aps-dyn-actions"><button class="mini primary" type="button" id="apsExcerptRun">Importar o mesmo trecho das pistas</button></div><p class="sub" id="apsExcerptStatus" role="status">Os recortes entram juntos no início da sessão.</p>';
 host.insertAdjacentElement('afterend',p);
 const get=n=>p.querySelector('#apsExcerpt'+n),button=get('Run'),files=get('Files'),start=get('Start'),len=get('Length'),status=get('Status');
 button.onclick=async()=>{
  if(!files.files.length){status.textContent='Escolha os arquivos primeiro.';return;}
  if(!start.checkValidity()||!len.checkValidity()||!Number.isFinite(start.valueAsNumber)||!Number.isFinite(len.valueAsNumber)){status.textContent='Preencha o início e uma duração de 1 a 180 segundos.';return;}
  const list=Array.from(files.files);
  for(const e of [button,files,start,len])e.disabled=true;
  try{
   const unit=start.valueAsNumber, sec=len.valueAsNumber;
   const result=await B.importExcerpt(list,unit,sec,s=>status.textContent=s);
   status.textContent=result.count+' pistas importadas, do segundo '+unit+' ao '+(unit+sec).toFixed(2)+' da música. Ocupam cerca de '+Math.ceil(result.bytes/1048576)+' MB de áudio em memória.';
   files.value='';
  }catch(e){status.textContent=e.message;}
  finally{for(const e of [button,files,start,len])e.disabled=false;}
 };
})();
