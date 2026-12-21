/* Controls and scheduling for non-destructive channel dynamics. */
(function(root,factory){
  const api=factory(root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.APSChannelDynamics=api;
})(globalThis,function(root){
  'use strict';
  const fields={
    threshold:[-80,0,-36,'Limiar (dBFS)',.5],ratio:[1,12,2.2,'Razão (:1)',.1],range:[0,40,12,'Redução máxima (dB)',.5],
    attack:[.15,40,1,'Ataque (ms)',.1],hold:[0,600,45,'Sustentação (ms)',1],release:[8,1000,125,'Soltura (ms)',1],
    sidechainHP:[0,5000,35,'Filtro detector: passa-altas (Hz)',1],sidechainLP:[0,20000,5200,'Filtro detector: passa-baixas (Hz)',1]
  };
  const compFields={threshold:[-60,0,-21,'Limiar (dBFS)',.5],ratio:[1,20,3,'Razão (:1)',.1],knee:[0,40,12,'Joelho (dB)',.5],attack:[0,300,15,'Ataque (ms)',.5],release:[10,1000,180,'Soltura (ms)',1],makeup:[0,12,0,'Compensação (dB)',.5]};
  const profiles={kick:'Bumbo',snare:'Caixa',tom:'Tom / surdo',close:'Microfone próximo',vocal:'Voz',bass:'Baixo',overheads:'Overheads / pratos',room:'Sala / ambiência'};
  const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
  const safe=(source,table)=>Object.fromEntries(Object.entries(table).map(([k,[a,b,d]])=>[k,Number.isFinite(source?.[k])?clamp(source[k],a,b):d]));
  function profile(name){
    const n=String(name||'').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
    if(/\b(overheads?|oh|pratos?|ride|crash|chimbal|hi[- ]?hat)\b/.test(n))return 'overheads';
    if(/\b(room|ambiencia|sala)\b/.test(n))return 'room';
    if(/\b(kick|bumbo)\b/.test(n))return 'kick';
    if(/\b(snare|caixa)\b/.test(n))return 'snare';
    if(/\b(tom\d*|tons|surdo)\b/.test(n))return 'tom';
    if(/\b(voz|vozes|vocals?|vox|coro)\b/.test(n))return 'vocal';
    if(/\b(baixo|bass|contrabaixo)\b/.test(n))return 'bass';
    return 'close';
  }
  function sanitizeBleed(data){
    const f=safe(data,fields);if(f.sidechainLP&&f.sidechainHP>=f.sidechainLP)f.sidechainHP=0;
    const p=Object.hasOwn(profiles,data?.profile)?data.profile:'close';
    return {...f,enabled:data?.enabled===true,profile:p};
  }
  // Starting points for the same transparent channel compressor, not hardware emulations.
  const compModes=Object.freeze({
    peaks:['Segurar picos',-13,4,8,3,95],
    bass:['Firmar o baixo',-22,3,12,24,145],
    punch:['Dar ataque à bateria',-19,4,10,34,110],
    voice:['Estabilizar a voz',-21,2.7,16,12,160],
    glue:['Unir a dinâmica do grupo',-16,1.6,18,30,230]
  });
  function compPreset(id){
    if(!Object.hasOwn(compModes,id))return null;
    const [,threshold,ratio,knee,attack,release]=compModes[id];
    return sanitizeComp({threshold,ratio,knee,attack,release,enabled:true});
  }
  const sanitizeComp=data=>({...safe(data,compFields),enabled:data?.enabled===true});
  let worker=null, id=0;const pending=new Map(), cache=new WeakMap();
  function workerFail(error){
    for(const job of pending.values()){clearTimeout(job.timer);job.reject(error);}pending.clear();
    worker?.terminate();worker=null;
  }
  function calculate(buffer,action,opts){
    if(!root.Worker){
      if(buffer.duration>12) return Promise.reject(Error('Este navegador não processa faixas longas em segundo plano. Use o Chrome ou teste um trecho curto.'));
      const ch=Array.from({length:buffer.numberOfChannels},(_,i)=>buffer.getChannelData(i));
      return Promise.resolve().then(()=>action==='suggest'?root.APSBleedCore.suggest(ch,buffer.sampleRate,opts):root.APSBleedCore.gainCurve(ch,buffer.sampleRate,opts));
    }
    if(!worker){
      worker=new Worker('./aps-bleed-worker.js?v=1');
      worker.onmessage=e=>{const j=pending.get(e.data.id);if(!j)return;pending.delete(e.data.id);clearTimeout(j.timer);e.data.error?j.reject(Error(e.data.error)):j.resolve(e.data.value);};
      worker.onerror=()=>workerFail(Error('O processador de vazamento não carregou. Atualize a página.'));
    }
    const ch=Array.from({length:buffer.numberOfChannels},(_,i)=>new Float32Array(buffer.getChannelData(i)));
    return new Promise((resolve,reject)=>{
      const jobId=++id,timer=setTimeout(()=>workerFail(Error('A análise passou do tempo. Tente um trecho menor.')),45000);
      pending.set(jobId,{resolve,reject,timer});
      try{worker.postMessage({id:jobId,action,opts,rate:buffer.sampleRate,channels:ch},ch.map(x=>x.buffer));}
      catch(e){clearTimeout(timer);pending.delete(jobId);reject(e);}
    });
  }
  async function recommend(t,p){return sanitizeBleed({...await calculate(t.buf,'suggest',p),profile:p});}
  const key=t=>JSON.stringify(sanitizeBleed(t.bleed));
  async function prepare(list,forceBypass=false){
    if(forceBypass)return;
    const active=new Map();
    for(const t of list)if(t.buf&&t.bleed?.enabled&&!t.bypass){const keys=active.get(t.buf)||new Set();keys.add(key(t));active.set(t.buf,keys);}
    for(const [buffer,keys] of active)for(const k of cache.get(buffer)?.keys()||[])if(!keys.has(k))cache.get(buffer).delete(k);
    for(const t of list){
      if(!t.buf||!t.bleed?.enabled||t.bypass||t.bleed.ratio<=1||t.bleed.range<=0)continue;
      let listCache=cache.get(t.buf);
      if(!listCache){listCache=new Map();cache.set(t.buf,listCache);}
      const k=key(t);
      if(!listCache.has(k)){
        const job=calculate(t.buf,'curve',sanitizeBleed(t.bleed));
        listCache.set(k,job);
        try{listCache.set(k,await job);}catch(e){if(listCache.get(k)===job)listCache.delete(k);throw e;}
      }else await listCache.get(k);
    }
  }
  function curveFor(t){const x=t.bleed?.enabled?cache.get(t.buf)?.get(key(t)):null;return x?.values?.length?x:null;}
  function segment(curve,sampleRate,from,remaining){
    const R=sampleRate/curve.stepSamples;
    const n=Math.max(2,Math.ceil(remaining*R)+1),a=new Float32Array(n),v=curve.values;
    for(let i=0;i<n;i++){const x=clamp((from+remaining*i/(n-1))*R,0,v.length-1),j=Math.floor(x);a[i]=v[j]+((v[j+1]??v[j])-v[j])*(x-j);}
    return a;
  }
  function mount(host,t,{change,say,isCurrent,detach,replaceTake}){
    const d=host.ownerDocument,make=(tag,text,cls)=>{const e=d.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e;};
    function controls(section,table,config,commit){
      const grid=make('div','','aps-dyn-grid');
      for(const [k,[min,max,,label,step]] of Object.entries(table)){
        const wrap=make('label',label),el=make('input');el.type='number';el.min=min;el.max=max;el.step=step;el.value=config[k];el.dataset.param=k;
        el.addEventListener('change',()=>{if(!Number.isFinite(el.valueAsNumber)){el.value=config[k];return;}commit(k,clamp(el.valueAsNumber,min,max));});wrap.append(el);grid.append(wrap);
      }
      section.append(grid);
    }
    function check(section,title,on,apply){
      const l=make('label','','aps-dyn-check'),i=make('input');i.type='checkbox';i.checked=on;i.onchange=()=>apply(i.checked);l.append(i,d.createTextNode(title));section.append(l);
    }
    const b=make('details','','aps-dyn'),c=make('details','','aps-dyn');b.dataset.dyn='bleed';c.dataset.dyn='comp';
    b.open=!!t.bleed?.enabled;c.open=!!t.channelComp?.enabled;
    const bleed=sanitizeBleed(t.bleed||{profile:profile(t.name)});
    b.append(make('summary','Limpeza de vazamento'),make('p','Reduz o som que vazou nos intervalos. Não separa instrumentos tocando junto no mesmo microfone. O original não muda.','sub'));
    const bar=make('div','','aps-dyn-actions'),select=make('select');select.setAttribute('aria-label','Tipo de captação');
    for(const [k,v] of Object.entries(profiles)){const opt=make('option',v);opt.value=k;select.append(opt);}select.value=bleed.profile;
    const suggest=make('button','Analisar pista','mini');suggest.type='button';
    suggest.onclick=async()=>{
      if(!isCurrent())return;suggest.disabled=true;suggest.textContent='Analisando…';
      const requestProfile=select.value,orig=t.buf;
      try{const next=await recommend(t,requestProfile);if(!isCurrent()||orig!==t.buf||!b.isConnected)return;
        say(next.enabled?'Limpeza sugerida aplicada. Use o bypass para comparar.':'A sugestão deixou a limpeza desligada para preservar esta pista.');
        change('bleed',next,'bleed');
      }catch(e){say(e.message,true);}
      finally{suggest.disabled=false;suggest.textContent='Analisar pista';}
    };
    bar.append(select,suggest);b.append(bar);
    check(b,' Ativar limpeza nesta pista',bleed.enabled,v=>change('bleed',{...bleed,profile:select.value,enabled:v},'bleed'));
    controls(b,fields,bleed,(k,v)=>{const next={...bleed,[k]:v,profile:select.value};if(next.sidechainLP&&next.sidechainHP>=next.sidechainLP){say('O passa-altas do detector deve ficar abaixo do passa-baixas.',true);b.querySelector('[data-param="'+k+'"]').value=bleed[k];return;}change('bleed',next,'bleed');});
    const comp=sanitizeComp(t.channelComp);
    c.append(make('summary','Compressor de canal'),make('p','Tem prioridade sobre a compressão automática enquanto estiver ativado.','sub'));
    const choose=make('select');choose.setAttribute('aria-label','Ponto de partida do compressor');
    const first=make('option','Escolher pelo resultado…');first.value='';choose.append(first);
    for(const [id,[label]] of Object.entries(compModes)){const option=make('option',label);option.value=id;choose.append(option);}
    choose.onchange=()=>{const values=compPreset(choose.value);if(values)change('channelComp',values,'comp');};
    c.append(choose);
    check(c,' Ativar compressor manual',comp.enabled,v=>change('channelComp',{...comp,enabled:v},'comp'));
    controls(c,compFields,comp,(k,v)=>change('channelComp',{...comp,[k]:v},'comp'));
    if(detach==='bleed')b.open=true;if(detach==='comp')c.open=true;host.append(b,c);
    if(replaceTake){
      const take=make('details','','aps-dyn'),f=make('input');f.type='file';f.accept='audio/*,.wav,.aif,.aiff,.flac,.mp3,.m4a';f.setAttribute('aria-label','Importar take alternativo alinhado');
      take.append(make('summary','Comparar com outro take'),make('p','Importe uma gravação ou timbre já renderizado com o mesmo início e duração. Fica em outra pista, com a original apenas no mudo.','sub'),f);
      f.onchange=async()=>{const file=f.files?.[0];if(!file)return;f.disabled=true;try{await replaceTake(file);}catch(e){say(e.message,true);}finally{f.value='';f.disabled=false;}};
      host.append(take);
    }

  }
  return {sanitizeBleed,sanitizeComp,compPreset,prepare,curveFor,segment,recommend,profile,mount};
});
