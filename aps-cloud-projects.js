/* APS Projetos na Nuvem — sincronização dos projetos (.aps) com a conta do usuário.
 *
 * Como funciona:
 * - Deslogado: nada muda. Os projetos continuam só no aparelho (IndexedDB, como sempre).
 * - Logado: ao salvar em "Meus Projetos", a DAW também envia o MESMO arquivo .aps
 *   (session.json + pistas WAV + vídeo, se houver) para a tabela public.aps_projects
 *   do Supabase do APS, amarrado ao usuário (RLS: cada um só vê os próprios).
 * - Na DAW aparece o painel "Projetos na nuvem da sua conta": a pessoa abre qualquer
 *   projeto da nuvem em qualquer aparelho, com o mesmo login.
 *
 * O cliente Supabase é o MESMO do site (auth-config.js + APSPay.sb(), via APSAccount) —
 * nenhuma configuração paralela. O .aps viaja em base64 dentro do jsonb "data",
 * porque o formato serializado do projeto é um ZIP binário.
 *
 * Limite prático: até MAX_BYTES (40 MB) o projeto sobe numa linha só, como sempre.
 * Acima disso, ele sobe EM PARTES (PART_BYTES por pedaço) — é o que permite o
 * projeto único da Caravelas (~161 MB) — até MAX_TOTAL_BYTES (256 MB): a linha
 * do projeto vira um manifesto (encoding 'base64-parts', com os ids das partes)
 * e cada parte é uma linha kind 'aps-project-part' na MESMA tabela, sem mudar
 * o esquema. Acima do teto total, o projeto fica só no aparelho e o painel
 * avisa. Base64 infla ~33% e linhas gigantes no PostgREST ficam lentas — por
 * isso partes de 6 MB (~8 MB em base64 por linha).
 */
(function(root){
'use strict';
const TABLE='aps_projects';
const MAP_KEY='aps-cloud-projects-map-v1'; // localId -> {cloudId, at, size}
const MAX_BYTES=40*1024*1024;              // até este tamanho, o .aps sobe numa linha só
const PART_BYTES=6*1024*1024;              // tamanho de cada parte dos projetos grandes
const MAX_TOTAL_BYTES=256*1024*1024;       // teto total do .aps (numa linha ou em partes)
const SILENT_MIN_MS=5*60*1000;             // autosave: no mínimo 5 min entre envios do mesmo projeto
const FALLBACK_MS=4000;                    // sem âncora na DAW: espera ela surgir até montar no alternativo

// ---------------- Funções puras (testadas em tests/aps-cloud-projects.test.mjs) ----------------
function bytesToB64(bytes){
  let bin='';const CH=0x8000;
  for(let i=0;i<bytes.length;i+=CH){bin+=String.fromCharCode.apply(null,bytes.subarray(i,i+CH));}
  return root.btoa?root.btoa(bin):Buffer.from(bin,'binary').toString('base64');
}
function b64ToBytes(b64){
  const bin=root.atob?root.atob(b64):Buffer.from(b64,'base64').toString('binary');
  const out=new Uint8Array(bin.length);
  for(let i=0;i<bin.length;i++)out[i]=bin.charCodeAt(i);
  return out;
}
// O que vai na coluna "data" (jsonb) da aps_projects.
function buildPayload({b64,size,tracks,version}){
  if(typeof b64!=='string'||!b64)throw Error('Conteúdo do projeto vazio.');
  return {format:'APS',kind:'aps-project',version:String(version||'2.3.0'),encoding:'base64',
    size:Number(size)||0,tracks:Number(tracks)||0,content:b64};
}
// Manifesto de um projeto grande: a linha do projeto não guarda o conteúdo,
// e sim os ids das linhas-parte, na ordem de remontagem.
function buildManifest({size,tracks,version,partIds}){
  if(!Array.isArray(partIds)||!partIds.length)throw Error('Projeto em partes sem partes.');
  return {format:'APS',kind:'aps-project',version:String(version||'2.3.0'),encoding:'base64-parts',
    size:Number(size)||0,tracks:Number(tracks)||0,parts:partIds.length,partIds:partIds.map(String)};
}
// O que vai na coluna "data" de cada linha-parte.
function buildPartPayload({b64,index,of}){
  if(typeof b64!=='string'||!b64)throw Error('Parte do projeto vazia.');
  return {format:'APS',kind:'aps-project-part',encoding:'base64',index:Number(index)||0,of:Number(of)||0,content:b64};
}
// Valida o que veio da nuvem antes de tentar abrir.
function parsePayload(data){
  if(!data||typeof data!=='object')throw Error('Projeto da nuvem em formato desconhecido.');
  if(data.format!=='APS')throw Error('Projeto da nuvem em formato desconhecido.');
  if(data.encoding==='base64-parts'){
    if(!Array.isArray(data.partIds)||!data.partIds.length||!(Number(data.size)>0))
      throw Error('Projeto da nuvem em formato desconhecido.');
    return data;
  }
  if(data.encoding!=='base64'||typeof data.content!=='string'||!data.content)
    throw Error('Projeto da nuvem em formato desconhecido.');
  return data;
}
// Como um .aps de "size" bytes sobe: numa linha só, em partes, ou não sobe.
function planUpload(size){
  const total=Number(size)||0;
  if(total<=0)throw Error('Conteúdo do projeto vazio.');
  if(total>MAX_TOTAL_BYTES)return {mode:'too-big',total,parts:0};
  if(total<=MAX_BYTES)return {mode:'single',total,parts:1};
  return {mode:'parts',total,parts:Math.ceil(total/PART_BYTES)};
}
// Divide os bytes do .aps em pedaços de PART_BYTES (o último pode ser menor).
function splitChunks(bytes){
  if(planUpload(bytes.length).mode==='too-big')throw Error('Projeto grande demais para a nuvem.');
  const chunks=[];
  for(let i=0;i<bytes.length;i+=PART_BYTES)chunks.push(bytes.subarray(i,Math.min(bytes.length,i+PART_BYTES)));
  return chunks;
}
// Remonta os bytes a partir das partes, conferindo o tamanho total esperado.
function joinChunks(chunks,total){
  const out=new Uint8Array(Number(total)||0);
  let off=0;
  for(const c of chunks){
    if(off+c.length>out.length)throw Error('Partes do projeto não conferem com o tamanho total.');
    out.set(c,off);off+=c.length;
  }
  if(off!==out.length)throw Error('Faltam partes do projeto ('+off+' de '+out.length+' bytes).');
  return out;
}
// Autosave não deve reenviar o mesmo conteúdo a cada minuto.
function shouldSyncSilent(entry,now,size){
  if(!entry)return true;
  if(entry.size!==size)return true;
  return (now-(entry.at||0))>=SILENT_MIN_MS;
}
function readMap(store){
  try{const m=JSON.parse((store||root.localStorage).getItem(MAP_KEY)||'{}');return m&&typeof m==='object'?m:{};}catch{return {};}
}
function writeMap(store,map){
  try{(store||root.localStorage).setItem(MAP_KEY,JSON.stringify(map||{}));}catch{}
}
// Como montar o painel, a partir do que a página tem (decisão pura, testável):
// - 'anchor': a seção "Seu projeto" (#projectName) existe → painel logo depois dela.
// - 'watch' : é a DAW (.layout) mas a âncora ainda não apareceu → observar o DOM;
//             se ela não surgir, montar no fim de .layout > main (fallback).
// - 'page'  : página sem a DAW (ex.: projetos.html) → montar já, ao lado da lista local.
function mountPlan(snap){
  if(snap&&snap.anchor)return 'anchor';
  if(snap&&snap.layout)return 'watch';
  if(snap&&snap.projectsPage)return 'page';
  return 'watch';
}
const pure={bytesToB64,b64ToBytes,buildPayload,buildManifest,buildPartPayload,parsePayload,
  planUpload,splitChunks,joinChunks,shouldSyncSilent,readMap,writeMap,mountPlan,
  TABLE,MAP_KEY,MAX_BYTES,PART_BYTES,MAX_TOTAL_BYTES,SILENT_MIN_MS,FALLBACK_MS};
if(typeof module!=='undefined'&&module.exports){module.exports=pure;return;}

// ---------------- Parte do navegador ----------------
const $=id=>document.getElementById(id);
let sessionCache=null,sessionAt=0,lastNote='';

function note(msg){lastNote=msg;const el=$('apsCloudStatus');if(el)el.textContent=msg;}

async function session(){
  if(sessionCache&&Date.now()-sessionAt<60000)return sessionCache;
  let out=null;
  try{
    if(root.APSAccount){
      const {sb,user}=await root.APSAccount.current();
      if(sb&&user)out={sb,user};
    }
  }catch{out=null;}
  sessionCache=out;sessionAt=Date.now();
  return out;
}

async function blobToB64(blob){return bytesToB64(new Uint8Array(await blob.arrayBuffer()));}

// Envia as partes de um projeto grande, uma linha por pedaço. Se alguma
// parte falhar, apaga as que já subiram (melhor esforço) e propaga o erro.
async function uploadParts(s,bytes){
  const chunks=splitChunks(bytes),ids=[];
  try{
    for(let i=0;i<chunks.length;i++){
      const {data,error}=await s.sb.from(TABLE)
        .insert({user_id:s.user.id,name:'',data:buildPartPayload({b64:bytesToB64(chunks[i]),index:i,of:chunks.length})})
        .select('id').single();
      if(error)throw error;
      ids.push(data.id);
    }
  }catch(e){
    if(ids.length){try{await s.sb.from(TABLE).delete().in('id',ids);}catch{}}
    throw e;
  }
  return ids;
}

// Chamado pela DAW logo depois do salvamento local em "Meus Projetos".
// Nunca lança: qualquer problema vira apenas uma nota no painel da nuvem.
async function save(rec,blob,{silent=false}={}){
  try{
    if(!rec||!blob)return null;
    const plan=planUpload(blob.size);
    if(plan.mode==='too-big'){
      note('Projeto grande demais para a nuvem ('+(blob.size/1048576).toFixed(1)+' MB; limite de '+(MAX_TOTAL_BYTES/1048576)+' MB). Ele está salvo neste aparelho.');
      return null;
    }
    const s=await session();
    if(!s){ // sem sessão (offline ou deslogado): entra na fila e sobe quando der
      if(root.APSOffline&&root.navigator&&root.navigator.onLine===false){APSOffline.queueAdd(rec);note('Sem internet: “'+rec.name+'” está salvo neste aparelho e sobe para a sua conta quando a internet voltar.');}
      return null;
    }
    const store=root.localStorage,map=readMap(store),entry=map[rec.id];
    if(silent&&!shouldSyncSilent(entry,Date.now(),blob.size))return entry?{cloudId:entry.cloudId}:null;
    let cloudId=entry&&entry.cloudId||null,oldPartIds=[];
    if(cloudId){
      // Lê o manifesto anterior para apagar as partes dele ao final (o envio
      // novo pode ter outra quantidade de partes).
      const {data:old}=await s.sb.from(TABLE).select('data').eq('id',cloudId).single();
      if(old&&old.data&&old.data.encoding==='base64-parts'&&Array.isArray(old.data.partIds))oldPartIds=old.data.partIds.map(String);
    }
    const bytes=new Uint8Array(await blob.arrayBuffer());
    const partIds=plan.mode==='parts'?await uploadParts(s,bytes):[];
    const payload=plan.mode==='parts'
      ?buildManifest({size:blob.size,tracks:rec.tracks,partIds})
      :buildPayload({b64:bytesToB64(bytes),size:blob.size,tracks:rec.tracks});
    const dropParts=async()=>{if(partIds.length){try{await s.sb.from(TABLE).delete().in('id',partIds);}catch{}}};
    if(cloudId){
      const {data,error}=await s.sb.from(TABLE)
        .update({name:rec.name,data:payload,updated_at:new Date().toISOString()})
        .eq('id',cloudId).select('id');
      if(error){await dropParts();throw error;}
      if(!data||!data.length)cloudId=null; // linha sumiu (apagada em outro aparelho): cria de novo
    }
    if(!cloudId){
      const {data,error}=await s.sb.from(TABLE)
        .insert({user_id:s.user.id,name:rec.name,data:payload}).select('id').single();
      if(error){await dropParts();throw error;}
      cloudId=data.id;
    }
    // Apaga as partes do envio anterior que o manifesto novo não usa mais.
    const stale=oldPartIds.filter(id=>!partIds.includes(id));
    if(stale.length){try{await s.sb.from(TABLE).delete().in('id',stale);}catch{}}
    map[rec.id]={cloudId,at:Date.now(),size:blob.size};
    writeMap(store,map);
    note('Nuvem: “'+rec.name+'” guardado na sua conta às '+new Date().toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'})+'.');
    renderList().catch(()=>{});
    return {cloudId};
  }catch(e){
    if(root.APSOffline&&rec&&!flushing)APSOffline.queueAdd(rec);
    note('Não foi possível guardar na nuvem agora ('+(e&&e.message||'erro')+'). O projeto está salvo neste aparelho e entra na fila para subir quando a internet voltar.');
    return null;
  }
}

let flushing=false;
async function flushQueue(){
  if(flushing||!root.APSOffline||!root.APSProjects)return {done:[],pending:[]};
  if(root.navigator&&root.navigator.onLine===false)return {done:[],pending:APSOffline.queueList().map(x=>x.id)};
  flushing=true;
  try{
    const out=await APSOffline.queueFlush(
      async id=>{const r=await APSProjects.get(id);return r?{rec:r,blob:r.blob}:null;},
      async (rec,blob)=>{const r=await save(rec,blob);return !!r;}
    );
    if(out.done.length)note('Internet de volta: '+out.done.length+' projeto(s) da fila guardado(s) na sua conta.');
    return out;
  }finally{flushing=false;}
}
async function list(){
  const s=await session();
  if(!s)return null;
  // Só projetos: as linhas-parte (kind 'aps-project-part') nunca são listadas.
  let r=await s.sb.from(TABLE)
    .select('id,name,created_at,updated_at,size:data->>size,tracks:data->>tracks,kind:data->>kind')
    .eq('data->>kind','aps-project')
    .order('updated_at',{ascending:false}).limit(100);
  if(r.error){ // versões/formatos diferentes do PostgREST: tenta sem os campos do jsonb
    r=await s.sb.from(TABLE).select('id,name,created_at,updated_at')
      .order('updated_at',{ascending:false}).limit(100);
  }
  if(r.error)throw r.error;
  return (r.data||[]).filter(row=>row.kind!=='aps-project-part');
}

// Baixa um projeto da nuvem, guarda na biblioteca local deste aparelho e abre na DAW.
async function open(cloudId){
  const s=await session();
  if(!s)throw Error('Entre na sua conta para abrir projetos da nuvem.');
  if(!root.APSProjects)throw Error('Módulo de projetos indisponível.');
  const {data,error}=await s.sb.from(TABLE).select('id,name,data').eq('id',cloudId).single();
  if(error)throw error;
  const payload=parsePayload(data.data);
  if(payload.kind==='aps-project-part')throw Error('Isto é uma parte de um projeto, não um projeto.');
  let bytes;
  if(payload.encoding==='base64-parts'){
    // Projeto grande: baixa as partes na ordem do manifesto e remonta o .aps,
    // conferindo o tamanho total antes de abrir.
    const chunks=[];
    for(const pid of payload.partIds){
      const {data:part,error:perr}=await s.sb.from(TABLE).select('data').eq('id',pid).single();
      if(perr)throw perr;
      const pp=parsePayload(part&&part.data);
      if(pp.kind!=='aps-project-part')throw Error('Parte do projeto em formato desconhecido.');
      chunks.push(b64ToBytes(pp.content));
    }
    bytes=joinChunks(chunks,payload.size);
  }else{
    bytes=b64ToBytes(payload.content);
  }
  const blob=new Blob([bytes],{type:'application/zip'});
  // Se este aparelho já tem o projeto correspondente, atualiza a mesma cópia local.
  const store=root.localStorage,map=readMap(store);
  const localId=Object.keys(map).find(k=>map[k]&&map[k].cloudId===cloudId)||null;
  const rec=await root.APSProjects.put({id:localId||undefined,name:data.name,blob,tracks:payload.tracks||0});
  map[rec.id]={cloudId,at:Date.now(),size:blob.size};
  writeMap(store,map);
  note('Nuvem: “'+data.name+'” aberto neste aparelho.');
  if(root.APSProject&&root.APSProject.open){
    await root.APSProject.open(rec.id); // dentro da DAW: abre na sessão atual
  }else{
    // Fora da DAW (ex.: projetos.html): o projeto já está neste aparelho;
    // abre o estúdio já apontando para ele, como o botão "Abrir" da lista local.
    root.location.href='./daw.html?modulo=mixagem&projeto='+encodeURIComponent(rec.id);
  }
  return rec;
}

async function remove(cloudId){
  const s=await session();
  if(!s)throw Error('Entre na sua conta para apagar projetos da nuvem.');
  const {data:row}=await s.sb.from(TABLE).select('data').eq('id',cloudId).single();
  const {error}=await s.sb.from(TABLE).delete().eq('id',cloudId);
  if(error)throw error;
  // Projeto em partes: apaga também as linhas-parte do manifesto.
  if(row&&row.data&&row.data.encoding==='base64-parts'&&Array.isArray(row.data.partIds)&&row.data.partIds.length){
    await s.sb.from(TABLE).delete().in('id',row.data.partIds.map(String));
  }
  const store=root.localStorage,map=readMap(store);
  for(const k of Object.keys(map))if(map[k]&&map[k].cloudId===cloudId)delete map[k];
  writeMap(store,map);
}

// ---------------- Painel dentro da DAW ----------------
function fmtSize(v){const n=Number(v);if(!Number.isFinite(n)||n<=0)return '';return ' · '+(n/1048576).toFixed(1)+' MB';}
function fmtDate(v){const d=new Date(v);return isNaN(d)?'':' · '+d.toLocaleDateString('pt-BR')+' '+d.toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'});}

async function renderList(){
  const box=$('apsCloudList');if(!box)return;
  const s=await session();
  if(!s){
    box.innerHTML='';
    note('Entre na sua conta para guardar seus projetos na nuvem e abrir em qualquer aparelho, com o mesmo login.');
    const link=$('apsCloudLogin');if(link)link.hidden=false;
    const btn=$('apsCloudRefresh');if(btn)btn.hidden=true;
    return;
  }
  const link=$('apsCloudLogin');if(link)link.hidden=true;
  const btn=$('apsCloudRefresh');if(btn)btn.hidden=false;
  if(!lastNote.startsWith('Nuvem:'))note('Logado como '+s.user.email+'. Salvando em “Meus Projetos”, o projeto também fica guardado aqui.');
  box.innerHTML='<p class="mut">Carregando seus projetos da nuvem…</p>';
  try{
    const rows=await list();
    box.innerHTML='';
    if(!rows||!rows.length){box.innerHTML='<p class="mut">Nenhum projeto na nuvem ainda. Salve em “Meus Projetos” que ele aparece aqui e em qualquer aparelho.</p>';return;}
    for(const row of rows){
      const item=document.createElement('div');item.className='aps-cloud-item';
      const info=document.createElement('span');info.className='aps-cloud-name';
      info.textContent=row.name+(row.tracks?' · '+row.tracks+' pista(s)':'')+fmtSize(row.size)+fmtDate(row.updated_at);
      const openBtn=document.createElement('button');openBtn.type='button';openBtn.className='mini';openBtn.textContent='Abrir neste aparelho';
      openBtn.onclick=()=>{openBtn.disabled=true;open(row.id).catch(e=>{note('Não foi possível abrir: '+e.message);}).finally(()=>{openBtn.disabled=false;});};
      const delBtn=document.createElement('button');delBtn.type='button';delBtn.className='mini warn';delBtn.textContent='Apagar da nuvem';
      delBtn.onclick=()=>{if(!root.confirm('Apagar “'+row.name+'” da nuvem? A cópia deste aparelho não é apagada.'))return;
        delBtn.disabled=true;remove(row.id).then(()=>{note('Nuvem: “'+row.name+'” apagado da nuvem.');renderList().catch(()=>{});})
        .catch(e=>{note('Não foi possível apagar: '+e.message);delBtn.disabled=false;});};
      item.append(info,openBtn,delBtn);
      box.appendChild(item);
    }
  }catch(e){
    box.innerHTML='';
    note('Não foi possível carregar a lista da nuvem ('+(e&&e.message||'erro')+'). Confira se a tabela aps_projects já foi criada no Supabase do APS.');
  }
}

// ---------------- Montagem robusta do painel ----------------
// A montagem antiga desistia em silêncio quando a seção "Seu projeto"
// (#projectName) não estava no DOM na hora do mount() — e, mesmo com a âncora
// presente, o Estúdio Pro (aps-daw-pro.js, modo padrão) MOVE a âncora para
// dentro de #proPanel-projeto no "load" e esconde todo o layout clássico,
// deixando um painel parado no lugar antigo invisível para sempre.
// Agora: (1) com âncora, o painel fica logo depois dela e a SEGUE se ela for
// movida de lugar; (2) sem âncora na DAW, observa o DOM até ela aparecer e,
// se não aparecer, monta no fim de .layout > main seguindo a aba ativa;
// (3) fora da DAW (projetos.html), monta ao lado da lista local de projetos.
let panelSec=null,panelMode=null,anchorClassObs=null,followObs=null,tabObs=null,anchorWatch=null,fallbackTimer=null,placing=false;

function anchorSection(){const inp=document.querySelector('#projectName');return inp?inp.closest('section'):null;}

function buildPanel(){
  if(panelSec)return panelSec;
  const st=document.createElement('style');
  st.textContent='.aps-cloud-item{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:7px 0;border-bottom:1px solid #333}'+
    '.aps-cloud-name{flex:1 1 220px;color:#e9e9ed;font-size:.92em}'+
    '#apsCloudPanel.card h2{margin:0 0 6px;font-size:17px;color:#f4d89d}'+
    '#apsCloudPanel.card .sub{color:#b9c5d5;font-size:13px}'+
    '#apsCloudPanel.card .mut{color:#a8b2c0}';
  document.head.appendChild(st);
  const sec=document.createElement('section');
  sec.className=document.querySelector('.layout')?'panel spacing':'card';
  sec.id='apsCloudPanel';
  sec.innerHTML='<div class="ph"><h2>☁ Projetos na nuvem da sua conta</h2></div><div class="padded">'+
    '<p class="sub" id="apsCloudStatus" aria-live="polite">Conferindo sua conta…</p>'+
    '<div class="exportrow"><a class="button" id="apsCloudLogin" href="./conta.html" style="display:inline-flex;align-items:center;padding:0 12px;border:1px solid #74694c;border-radius:10px;color:#f4d89d;text-decoration:none">Entrar na conta</a>'+
    '<button type="button" id="apsCloudRefresh" hidden>Atualizar lista</button></div>'+
    '<div id="apsCloudList"></div>'+
    '<p class="sub">O que você salva em “Meus Projetos” estando logado fica guardado também na nuvem, com as pistas e os ajustes. Abra esta mesma conta em outro aparelho e o projeto está aqui para continuar.</p>'+
    '</div>';
  panelSec=sec;
  return sec;
}

function wirePanel(){
  const btn=$('apsCloudRefresh');
  if(btn)btn.onclick=()=>{lastNote='';renderList().catch(()=>{});};
  renderList().catch(()=>{});
}

function stopAnchorWatch(){if(anchorWatch){anchorWatch.disconnect();anchorWatch=null;}}
function clearFallbackTimer(){if(fallbackTimer){clearTimeout(fallbackTimer);fallbackTimer=null;}}

// Mantém o painel colado na âncora: se ela mudar de pai (o Estúdio Pro a adota
// para #proPanel-projeto; o modo clássico a devolve), o painel vai junto.
function startFollow(anchor,sec){
  if(followObs||!root.MutationObserver||!document.body)return;
  followObs=new MutationObserver(()=>{
    if(placing||!document.contains(anchor))return;
    if(anchor.nextElementSibling!==sec){
      placing=true;
      anchor.insertAdjacentElement('afterend',sec);
      placing=false;
    }
  });
  followObs.observe(document.body,{childList:true,subtree:true});
}

function placeAfterAnchor(anchor){
  const sec=buildPanel();
  stopAnchorWatch();clearFallbackTimer();
  if(tabObs){tabObs.disconnect();tabObs=null;}
  if(anchor.nextElementSibling!==sec)anchor.insertAdjacentElement('afterend',sec);
  panelMode='anchor';
  // A DAW (apsStudio09JS) esconde todo section.panel de .layout e só mostra o que
  // tem a classe aps-visible, alternada nas abas apenas entre os painéis que já
  // existiam no parse inicial. Este painel nasce depois (script deferred), então
  // ele espelha a visibilidade da âncora "Seu projeto": aparece junto dela, na
  // aba Projetos, que é onde ele foi desenhado para ficar. (Dentro do Estúdio
  // Pro a regra de .layout não se aplica; quem manda é o dock, como na âncora.)
  const syncVis=()=>{sec.classList.toggle('aps-visible',anchor.classList.contains('aps-visible'));};
  syncVis();
  if(anchorClassObs)anchorClassObs.disconnect();
  if(root.MutationObserver){anchorClassObs=new MutationObserver(syncVis);anchorClassObs.observe(anchor,{attributes:true,attributeFilter:['class']});}
  startFollow(anchor,sec);
  wirePanel();
}

// Sem âncora: último painel de .layout > main, visível só na aba "projeto"
// (a mesma regra das abas: openTab marca aria-current="page" no botão da aba).
// Fora da DAW: cartão ao lado da lista local (projetos.html), sempre visível.
function fallbackMount(){
  if(panelSec&&panelMode)return true;
  const sec=buildPanel();
  const main=document.querySelector('.layout > main');
  if(main){
    panelMode='daw-fallback';
    main.appendChild(sec);
    const syncTab=()=>{
      const btn=document.querySelector('[data-aps-tab="projeto"]');
      sec.classList.toggle('aps-visible',!!btn&&btn.getAttribute('aria-current')==='page');
    };
    syncTab();
    if(tabObs)tabObs.disconnect();
    if(root.MutationObserver){
      tabObs=new MutationObserver(syncTab);
      document.querySelectorAll('[data-aps-tab]').forEach(b=>tabObs.observe(b,{attributes:true,attributeFilter:['aria-current']}));
    }
    wirePanel();
    return true;
  }
  const driveCard=document.querySelector('.card.drive'),listBox=document.getElementById('list');
  if(driveCard||listBox){
    panelMode='page';
    if(driveCard)driveCard.insertAdjacentElement('afterend',sec);
    else listBox.before(sec);
    wirePanel();
    return true;
  }
  return false;
}

function watchAnchor(){
  if(anchorWatch||!root.MutationObserver)return;
  anchorWatch=new MutationObserver(()=>{
    const a=anchorSection();
    if(a)placeAfterAnchor(a);
  });
  anchorWatch.observe(document.documentElement,{childList:true,subtree:true});
}

function mount(){
  if($('apsCloudPanel'))return;
  const plan=mountPlan({
    anchor:!!anchorSection(),
    layout:!!document.querySelector('.layout'),
    projectsPage:!!(document.querySelector('.card.drive')||document.getElementById('list'))
  });
  if(plan==='anchor'){placeAfterAnchor(anchorSection());return;}
  if(plan==='page'){fallbackMount();return;}
  // 'watch': a âncora pode surgir com a renderização da página; observa o DOM
  // e, se ela não vier, monta no local alternativo ao fim da espera.
  watchAnchor();
  clearFallbackTimer();
  fallbackTimer=setTimeout(()=>{fallbackTimer=null;fallbackMount();},FALLBACK_MS);
}

root.APSCloudProjects={save,list,open,remove,session,mount,note,flushQueue};
if(root.addEventListener){root.addEventListener('online',()=>{flushQueue().catch(()=>{});});setTimeout(()=>{flushQueue().catch(()=>{});},4000);}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount);else mount();
})(typeof window!=='undefined'?window:globalThis);
