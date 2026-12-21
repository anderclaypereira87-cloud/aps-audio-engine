(function(){
 'use strict';
 const B=window.APSMixBridge,C=window.APSMicPolarity,host=document.getElementById('apsBandFinalize');
 if(!host||!B||!C)return;
 const panel=document.createElement('details');panel.className='aps-dyn';panel.id='apsMicCheck';
 panel.innerHTML='<summary>Conferir microfones de bumbo ou caixa</summary><p class="sub">Escolha duas pistas da mesma tomada, por exemplo caixa de cima e caixa de baixo. A análise procura cancelamento nos graves, sem mover pistas nem corrigir automaticamente.</p><div class="aps-dyn-grid"><label>Microfone de referência<select id="micRef"></select></label><label>Microfone para comparar<select id="micPair"></select></label></div><div class="aps-dyn-actions"><button type="button" class="mini" id="micScan">Analisar o par</button><button type="button" class="mini" id="micA" disabled>Ouvir o par como está</button><button type="button" class="mini" id="micB" disabled>Ouvir com polaridade invertida</button><button type="button" class="mini" id="micApply" disabled>Usar a inversão nesta pista</button></div><p class="sub">Você ouve só as duas pistas, sem os efeitos da mix. Confira a bateria inteira depois de escolher.</p><p id="micStatus" role="status" class="sub">Importe duas pistas alinhadas.</p>';
 host.insertAdjacentElement('afterend',panel);
 const get=id=>panel.querySelector('#mic'+id),a=get('Ref'),b=get('Pair'),status=get('Status');
 let state=null,src=null,ctx=null,ticket=0;
 function stop(){ticket++;if(src){src.onended=null;try{src.stop();}catch{}src.disconnect();src=null;}}
 function reset(){
  stop();state=null;get('A').disabled=get('B').disabled=get('Apply').disabled=true;
  status.textContent='Escolha os microfones e analise o par.';
 }
 function fill(){
  const tracks=B.all();for(const el of [a,b]){const id=el.value;el.replaceChildren(new Option('Selecione a pista',''));for(const t of tracks)el.add(new Option(t.name+(t.polarityInverted?' · polaridade invertida':''),t.id));el.value=tracks.some(t=>t.id===id)?id:'';}
  get('Scan').disabled=tracks.length<2||B.blocked?.()==='import';
 }
 const changes=()=>{if(panel.open){reset();fill();}};
 window.addEventListener('aps:change',changes);window.addEventListener('aps:import-state',changes);
 window.addEventListener('aps:band-play',stop);
 panel.addEventListener('toggle',()=>panel.open?fill():stop());a.onchange=b.onchange=reset;
 get('Scan').onclick=()=>{
  reset();if(B.blocked?.()){status.textContent='Aguarde o processamento da sessão.';return;}
  const x=B.raw(a.value),y=B.raw(b.value),r=C.analyze(x,y);
  status.textContent=({invalid:'Escolha duas pistas diferentes.',short:'As pistas não têm um trecho simultâneo longo o bastante.',weak:'Pouca captação grave em comum; não dá para concluir.',negative:'Há indício de cancelamento nos graves. Compare com e sem a inversão.',positive:'Os graves já se somam na maior parte dos trechos. Eu manteria como está.',mixed:'O resultado varia. Pode haver diferença de tempo entre os microfones, não só polaridade.'})[r.status];
  if(Number.isFinite(r.start)){state={x,y,r,heard:false};get('A').disabled=get('B').disabled=false;}
 };
 async function listen(flip){
  const s=state;if(!s||B.blocked?.())return;
  window.dispatchEvent(new Event('aps:mic-play'));B.stop();stop();const id=ticket;
  ctx=ctx||new AudioContext();await ctx.resume();if(s!==state||id!==ticket)return;
  const out=C.preview(s.x,s.y,s.r,ctx.sampleRate,flip),buf=ctx.createBuffer(2,out.channels[0].length,ctx.sampleRate);
  out.channels.forEach((c,i)=>buf.copyToChannel(c,i));
  const p=ctx.createBufferSource();p.buffer=buf;src=p;p.connect(ctx.destination);
  p.onended=()=>{p.disconnect();if(src===p)src=null;};p.start();
  if(flip){s.heard=true;get('Apply').disabled=false;}
  status.textContent=(flip?'Ouvindo com inversão.':'Ouvindo como está.')+(out.matched?' Volume aproximado entre versões.':' Uma versão ficou quase em silêncio; a diferença foi mantida.');
 }
 for(const [id,f] of [['A',false],['B',true]])get(id).onclick=()=>listen(f).catch(e=>{status.textContent='Não foi possível ouvir: '+e.message;});
 get('Apply').onclick=()=>{
  const s=state;if(!s?.heard)return;
  const next=!s.y.polarityInverted,name=s.y.name;
  if(B.setPolarity(s.y.id,next))status.textContent=(next?'Polaridade invertida em ':'Polaridade original restaurada em ')+name+'. Você pode mudar de volta nos efeitos da pista.';
 };
})();
