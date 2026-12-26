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
 * Limite prático: projetos acima de MAX_BYTES não sobem (ficam salvos no aparelho e o
 * painel avisa). Base64 infla ~33% e linhas gigantes no PostgREST ficam lentas.
 */
(function(root){
'use strict';
const TABLE='aps_projects';
const MAP_KEY='aps-cloud-projects-map-v1'; // localId -> {cloudId, at, size}
const MAX_BYTES=40*1024*1024;              // teto do arquivo .aps para subir à nuvem
const SILENT_MIN_MS=5*60*1000;             // autosave: no mínimo 5 min entre envios do mesmo projeto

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
// Valida o que veio da nuvem antes de tentar abrir.
function parsePayload(data){
  if(!data||typeof data!=='object')throw Error('Projeto da nuvem em formato desconhecido.');
  if(data.format!=='APS'||data.encoding!=='base64'||typeof data.content!=='string'||!data.content)
    throw Error('Projeto da nuvem em formato desconhecido.');
  return data;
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
const pure={bytesToB64,b64ToBytes,buildPayload,parsePayload,shouldSyncSilent,readMap,writeMap,
  TABLE,MAP_KEY,MAX_BYTES,SILENT_MIN_MS};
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

// Chamado pela DAW logo depois do salvamento local em "Meus Projetos".
// Nunca lança: qualquer problema vira apenas uma nota no painel da nuvem.
async function save(rec,blob,{silent=false}={}){
  try{
    if(!rec||!blob)return null;
    if(blob.size>MAX_BYTES){
      note('Projeto grande demais para a nuvem ('+(blob.size/1048576).toFixed(1)+' MB; limite de '+(MAX_BYTES/1048576)+' MB). Ele está salvo neste aparelho.');
      return null;
    }
    const s=await session();
    if(!s)return null; // deslogado: fica só no aparelho, como sempre foi
    const store=root.localStorage,map=readMap(store),entry=map[rec.id];
    if(silent&&!shouldSyncSilent(entry,Date.now(),blob.size))return entry?{cloudId:entry.cloudId}:null;
    const payload=buildPayload({b64:await blobToB64(blob),size:blob.size,tracks:rec.tracks});
    let cloudId=entry&&entry.cloudId||null;
    if(cloudId){
      const {data,error}=await s.sb.from(TABLE)
        .update({name:rec.name,data:payload,updated_at:new Date().toISOString()})
        .eq('id',cloudId).select('id');
      if(error)throw error;
      if(!data||!data.length)cloudId=null; // linha sumiu (apagada em outro aparelho): cria de novo
    }
    if(!cloudId){
      const {data,error}=await s.sb.from(TABLE)
        .insert({user_id:s.user.id,name:rec.name,data:payload}).select('id').single();
      if(error)throw error;
      cloudId=data.id;
    }
    map[rec.id]={cloudId,at:Date.now(),size:blob.size};
    writeMap(store,map);
    note('Nuvem: “'+rec.name+'” guardado na sua conta às '+new Date().toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'})+'.');
    renderList().catch(()=>{});
    return {cloudId};
  }catch(e){
    note('Não foi possível guardar na nuvem agora ('+(e&&e.message||'erro')+'). O projeto está salvo neste aparelho.');
    return null;
  }
}

async function list(){
  const s=await session();
  if(!s)return null;
  let r=await s.sb.from(TABLE)
    .select('id,name,created_at,updated_at,size:data->>size,tracks:data->>tracks')
    .order('updated_at',{ascending:false}).limit(100);
  if(r.error){ // versões/formatos diferentes do PostgREST: tenta sem os campos do jsonb
    r=await s.sb.from(TABLE).select('id,name,created_at,updated_at')
      .order('updated_at',{ascending:false}).limit(100);
  }
  if(r.error)throw r.error;
  return r.data||[];
}

// Baixa um projeto da nuvem, guarda na biblioteca local deste aparelho e abre na DAW.
async function open(cloudId){
  const s=await session();
  if(!s)throw Error('Entre na sua conta para abrir projetos da nuvem.');
  if(!root.APSProjects||!root.APSProject)throw Error('Módulo de projetos indisponível.');
  const {data,error}=await s.sb.from(TABLE).select('id,name,data').eq('id',cloudId).single();
  if(error)throw error;
  const payload=parsePayload(data.data);
  const bytes=b64ToBytes(payload.content);
  const blob=new Blob([bytes],{type:'application/zip'});
  // Se este aparelho já tem o projeto correspondente, atualiza a mesma cópia local.
  const store=root.localStorage,map=readMap(store);
  const localId=Object.keys(map).find(k=>map[k]&&map[k].cloudId===cloudId)||null;
  const rec=await root.APSProjects.put({id:localId||undefined,name:data.name,blob,tracks:payload.tracks||0});
  map[rec.id]={cloudId,at:Date.now(),size:blob.size};
  writeMap(store,map);
  await root.APSProject.open(rec.id);
  note('Nuvem: “'+data.name+'” aberto neste aparelho.');
  return rec;
}

async function remove(cloudId){
  const s=await session();
  if(!s)throw Error('Entre na sua conta para apagar projetos da nuvem.');
  const {error}=await s.sb.from(TABLE).delete().eq('id',cloudId);
  if(error)throw error;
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

function mount(){
  if($('apsCloudPanel'))return;
  const anchor=document.querySelector('#projectName')?.closest('section');
  if(!anchor||!anchor.parentElement)return;
  const st=document.createElement('style');
  st.textContent='.aps-cloud-item{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:7px 0;border-bottom:1px solid #333}'+
    '.aps-cloud-name{flex:1 1 220px;color:#e9e9ed;font-size:.92em}';
  document.head.appendChild(st);
  const sec=document.createElement('section');
  sec.className='panel spacing';sec.id='apsCloudPanel';
  sec.innerHTML='<div class="ph"><h2>☁ Projetos na nuvem da sua conta</h2></div><div class="padded">'+
    '<p class="sub" id="apsCloudStatus" aria-live="polite">Conferindo sua conta…</p>'+
    '<div class="exportrow"><a class="button" id="apsCloudLogin" href="./conta.html" style="display:inline-flex;align-items:center;padding:0 12px;border:1px solid #74694c;border-radius:10px;color:#f4d89d;text-decoration:none">Entrar na conta</a>'+
    '<button type="button" id="apsCloudRefresh" hidden>Atualizar lista</button></div>'+
    '<div id="apsCloudList"></div>'+
    '<p class="sub">O que você salva em “Meus Projetos” estando logado fica guardado também na nuvem, com as pistas e os ajustes. Abra esta mesma conta em outro aparelho e o projeto está aqui para continuar.</p>'+
    '</div>';
  anchor.insertAdjacentElement('afterend',sec);
  // A DAW (apsStudio09JS) esconde todo section.panel de .layout e só mostra o que
  // tem a classe aps-visible, alternada nas abas apenas entre os painéis que já
  // existiam no parse inicial. Este painel nasce depois (script deferred), então
  // ele espelha a visibilidade da âncora "Seu projeto": aparece junto dela, na
  // aba Projetos, que é onde ele foi desenhado para ficar.
  const syncVis=()=>{sec.classList.toggle('aps-visible',anchor.classList.contains('aps-visible'));};
  syncVis();
  if(root.MutationObserver)new MutationObserver(syncVis).observe(anchor,{attributes:true,attributeFilter:['class']});
  $('apsCloudRefresh').onclick=()=>{lastNote='';renderList().catch(()=>{});};
  renderList().catch(()=>{});
}

root.APSCloudProjects={save,list,open,remove,session,mount,note};
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount);else mount();
})(typeof window!=='undefined'?window:globalThis);
