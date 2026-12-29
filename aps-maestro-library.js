/* APS Maestro — Biblioteca "Minhas músicas".
 *
 * Como funciona:
 * - O áudio gerado pelo Lyria continua no bucket R2 do Worker aps-lyria,
 *   endereçado por um UUID. Antes desta biblioteca, nada ligava esse UUID ao
 *   usuário: quem fechava a página perdia a música para sempre.
 * - Agora, logado, cada geração é registrada na tabela public.aps_maestro_songs
 *   do Supabase do APS (RLS: cada usuário só vê as próprias), com dono, título,
 *   pedido/letra, data, modelo e a chave do R2.
 * - A seção "Minhas músicas" em musica-ia.html lista as gerações do usuário
 *   logado: ouvir, baixar, abrir na DAW, abrir no separador e excluir.
 *   Excluir apaga a linha E o objeto no R2 (a exclusão do R2 passa pela rota
 *   autenticada POST /biblioteca/excluir do Worker aps-lyria).
 * - Deslogado: nada muda no Maestro. A seção só pede para entrar, e a geração
 *   continua funcionando como sempre (só não entra na biblioteca).
 * - Gerações antigas, sem registro, não têm dono conhecido e NÃO são
 *   atribuídas a ninguém.
 *
 * O cliente Supabase é o MESMO do site (auth-config.js + APSPay.sb(), via
 * APSAccount) — nenhuma configuração paralela, como em aps-cloud-projects.js.
 */
(function(root){
'use strict';
const TABLE='aps_maestro_songs';
const WORKER_PROD='https://aps-lyria.aps-audio.workers.dev';
const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---------------- Funções puras (testadas em tests/aps-maestro-library.test.mjs) ----------------
function cleanTitle(value){
  const t=String(value||'').replace(/\s+/g,' ').trim();
  return t.slice(0,80);
}
// Título da música a partir do pedido do usuário (ou da descrição da referência).
function titleFrom({prompt,fallback}={}){
  const fromPrompt=cleanTitle(prompt);
  if(fromPrompt)return fromPrompt.length>48?fromPrompt.slice(0,47).trimEnd()+'…':fromPrompt;
  const fromFallback=cleanTitle(fallback);
  if(fromFallback)return fromFallback.slice(0,48);
  return 'Música sem título';
}
// Linha que vai para a aps_maestro_songs. O id é o UUID da geração (chave do R2).
function buildRow(song,userId){
  if(!song||typeof song!=='object')throw Error('Geração inválida.');
  const id=String(song.id||'');
  if(!UUID_RE.test(id))throw Error('Geração sem identificador válido.');
  if(!userId)throw Error('Usuário não identificado.');
  const size=Number(song.size);
  const dur=Number(song.durationSec);
  return {
    id,
    user_id:userId,
    title:titleFrom({prompt:song.titleSource||song.prompt,fallback:song.fallbackTitle}),
    prompt:String(song.prompt||'').slice(0,2000)||null,
    lyrics:String(song.lyrics||'').slice(0,4000)||null,
    estilo:String(song.estilo||'').slice(0,80)||null,
    modo:song.modo==='completa'?'completa':'clip',
    modelo:String(song.modelo||song.model||'').slice(0,80)||null,
    r2_key:id,
    audio_url:String(song.url||'').slice(0,500)||null,
    mime:String(song.mime||'').slice(0,60)||null,
    size_bytes:Number.isFinite(size)&&size>0?Math.round(size):null,
    duration_sec:Number.isFinite(dur)&&dur>0?Math.round(dur*10)/10:null,
    from_ref:!!song.fromRef
  };
}
// Valida/normaliza uma linha vinda do Supabase antes de mostrar.
function parseRow(row){
  if(!row||typeof row!=='object')throw Error('Registro em formato desconhecido.');
  if(!UUID_RE.test(String(row.id||'')))throw Error('Registro em formato desconhecido.');
  if(!UUID_RE.test(String(row.r2_key||'')))throw Error('Registro em formato desconhecido.');
  return {
    id:String(row.id),
    title:cleanTitle(row.title)||'Música sem título',
    prompt:String(row.prompt||''),
    lyrics:String(row.lyrics||''),
    estilo:String(row.estilo||''),
    modo:row.modo==='completa'?'completa':'clip',
    modelo:String(row.modelo||''),
    r2Key:String(row.r2_key),
    audioUrl:String(row.audio_url||''),
    mime:String(row.mime||'audio/mpeg'),
    sizeBytes:Number(row.size_bytes)||null,
    durationSec:Number(row.duration_sec)||null,
    fromRef:!!row.from_ref,
    createdAt:String(row.created_at||'')
  };
}
// URL tocável de uma música da biblioteca: a gravada na linha ou a rota do Worker.
function audioUrlFor(song,apiBase){
  if(song&&(song.audioUrl||song.audio_url))return song.audioUrl||song.audio_url;
  const key=song&&(song.r2Key||song.r2_key);
  if(!key)return '';
  return String(apiBase||WORKER_PROD).replace(/\/+$/,'')+'/audio/'+key;
}
function fmtDuration(sec){
  const n=Number(sec);
  if(!Number.isFinite(n)||n<=0)return '';
  const total=Math.round(n),m=Math.floor(total/60),s=String(total%60).padStart(2,'0');
  return m+':'+s;
}
function fmtDate(iso){
  const d=new Date(iso);
  if(isNaN(d))return '';
  return d.toLocaleDateString('pt-BR')+' '+d.toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'});
}
const pure={TABLE,WORKER_PROD,UUID_RE,cleanTitle,titleFrom,buildRow,parseRow,audioUrlFor,fmtDuration,fmtDate};
if(typeof module!=='undefined'&&module.exports){module.exports=pure;return;}

// ---------------- Parte do navegador ----------------
const $=id=>document.getElementById(id);
let sessionCache=null,sessionAt=0,lastNote='';

function apiBase(){
  return (location.hostname==='localhost'||location.hostname==='127.0.0.1')
    ? location.protocol+'//'+location.hostname+':8787'
    : WORKER_PROD;
}
function note(msg){lastNote=msg;const el=$('apsLibStatus');if(el)el.textContent=msg;}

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
async function accessToken(sb){
  try{
    const {data}=await sb.auth.getSession();
    return data&&data.session?data.session.access_token:null;
  }catch{return null;}
}

// Registra uma geração recém-criada na biblioteca do usuário logado.
// Nunca lança: problema aqui não pode atrapalhar a geração, que já deu certo.
async function register(song){
  try{
    const s=await session();
    if(!s)return {saved:false,reason:'logged-out'};
    const row=buildRow(song,s.user.id);
    const {error}=await s.sb.from(TABLE).upsert(row,{onConflict:'id'});
    if(error)throw error;
    note('“'+row.title+'” guardada em Minhas músicas.');
    renderList().catch(()=>{});
    return {saved:true,row};
  }catch(e){
    note('Não foi possível guardar esta música na biblioteca agora ('+(e&&e.message||'erro')+'). Ela continua aqui para ouvir e baixar.');
    return {saved:false,reason:'error',error:e};
  }
}

async function list(){
  const s=await session();
  if(!s)return null;
  const {data,error}=await s.sb.from(TABLE)
    .select('id,title,prompt,lyrics,estilo,modo,modelo,r2_key,audio_url,mime,size_bytes,duration_sec,from_ref,created_at')
    .order('created_at',{ascending:false}).limit(100);
  if(error)throw error;
  return (data||[]).map(parseRow);
}

async function fetchBlob(song){
  const url=audioUrlFor(song,apiBase());
  if(!url)throw Error('Endereço do áudio não encontrado.');
  const res=await fetch(url);
  if(!res.ok)throw Error('Não foi possível baixar o áudio.');
  const blob=await res.blob();
  if(!blob.size)throw Error('O áudio veio vazio.');
  return blob;
}

// Excluir = apagar o objeto no R2 (rota autenticada do Worker) + apagar a linha.
// Se o servidor não confirmar a exclusão do áudio, a linha NÃO é apagada:
// nada some da lista enquanto o arquivo continuar existindo.
async function remove(song){
  const s=await session();
  if(!s)throw Error('Entre na sua conta para excluir músicas da biblioteca.');
  const token=await accessToken(s.sb);
  if(!token)throw Error('Sessão expirada. Entre de novo na sua conta.');
  const res=await fetch(apiBase()+'/biblioteca/excluir',{
    method:'POST',
    headers:{'Content-Type':'application/json','Authorization':'Bearer '+token},
    body:JSON.stringify({id:song.id})
  });
  const data=await res.json().catch(()=>({}));
  if(!res.ok||!data.ok)throw Error(data.error||'O servidor não confirmou a exclusão do áudio.');
  const {error}=await s.sb.from(TABLE).delete().eq('id',song.id);
  if(error)throw error;
}

// ---------------- Seção "Minhas músicas" em musica-ia.html ----------------
function songActions(song,wrap){
  const actions=document.createElement('div');
  actions.className='actions';
  const mk=(label,fn)=>{
    const b=document.createElement('button');
    b.type='button';b.className='secondary';b.textContent=label;
    b.addEventListener('click',()=>fn(b));
    return b;
  };
  const baixar=mk('Baixar',async(b)=>{
    b.disabled=true;
    try{
      const blob=await fetchBlob(song);
      const a=document.createElement('a');
      const href=URL.createObjectURL(blob);
      a.href=href;
      a.download=song.title.replace(/[^\w À-ÿ.-]+/g,' ').trim()+(blob.type.includes('wav')?'.wav':'.mp3');
      document.body.append(a);a.click();a.remove();
      setTimeout(()=>URL.revokeObjectURL(href),2000);
    }catch(e){note('Não foi possível baixar: '+(e.message||'erro'));b.disabled=false;}
  });
  const daw=mk('Abrir na DAW',async(b)=>{
    if(!root.APSMaestroActions||!root.APSMaestroActions.openInDaw){note('Abra a música recém-criada ou tente de novo em instantes.');return;}
    b.disabled=true;
    try{const blob=await fetchBlob(song);await root.APSMaestroActions.openInDaw({name:song.title,blob,mime:song.mime,fromRef:song.fromRef});}
    catch(e){note('Não foi possível abrir na DAW: '+(e.message||'erro'));b.disabled=false;}
  });
  const sep=mk('Abrir no separador',async(b)=>{
    if(!root.APSMaestroActions||!root.APSMaestroActions.openInSeparator){note('Abra a música recém-criada ou tente de novo em instantes.');return;}
    b.disabled=true;
    try{const blob=await fetchBlob(song);await root.APSMaestroActions.openInSeparator({name:song.title,blob,mime:song.mime,fromRef:song.fromRef,url:audioUrlFor(song,apiBase()),duration:song.durationSec});}
    catch(e){note('Não foi possível abrir no separador: '+(e.message||'erro'));b.disabled=false;}
  });
  const del=mk('Excluir',async(b)=>{
    if(!root.confirm('Excluir “'+song.title+'” da sua biblioteca? O áudio também é apagado do servidor.'))return;
    b.disabled=true;
    try{
      await remove(song);
      note('“'+song.title+'” excluída da biblioteca.');
      wrap.remove();
      const listBox=$('apsLibList');
      if(listBox&&!listBox.children.length)renderList().catch(()=>{});
    }catch(e){note('Não foi possível excluir: '+(e.message||'erro'));b.disabled=false;}
  });
  del.classList.add('danger');
  actions.append(baixar,daw,sep,del);
  return actions;
}

async function renderList(){
  const box=$('apsLibList');if(!box)return;
  const s=await session();
  const login=$('apsLibLogin'),refresh=$('apsLibRefresh');
  if(!s){
    box.innerHTML='';
    note('Entre na sua conta para guardar as músicas que você criar e encontrá-las aqui em qualquer aparelho, com o mesmo login.');
    if(login)login.hidden=false;
    if(refresh)refresh.hidden=true;
    return;
  }
  if(login)login.hidden=true;
  if(refresh)refresh.hidden=false;
  if(!lastNote.startsWith('“'))note('Logado como '+s.user.email+'. As músicas que você criar aparecem aqui.');
  box.innerHTML='<p class="lib-empty">Carregando suas músicas…</p>';
  try{
    const rows=await list();
    box.innerHTML='';
    if(!rows||!rows.length){
      box.innerHTML='<p class="lib-empty">Nenhuma música na biblioteca ainda. Crie uma música aqui em cima que ela fica guardada nesta lista.</p>';
      return;
    }
    for(const song of rows){
      const item=document.createElement('article');
      item.className='lib-item';
      const head=document.createElement('div');
      head.className='lib-head';
      const title=document.createElement('strong');
      title.textContent=song.title;
      const meta=document.createElement('span');
      meta.className='lib-meta';
      meta.textContent=[fmtDate(song.createdAt),fmtDuration(song.durationSec),song.modo==='completa'?'Música completa':'Clipe de 30 s',song.fromRef?'com referência':'']
        .filter(Boolean).join(' · ');
      head.append(title,meta);
      const player=document.createElement('audio');
      player.controls=true;
      player.preload='none';
      player.src=audioUrlFor(song,apiBase());
      item.append(head,player,songActions(song,item));
      box.appendChild(item);
    }
  }catch(e){
    box.innerHTML='';
    note('Não foi possível carregar a biblioteca ('+(e&&e.message||'erro')+'). Confira se a tabela aps_maestro_songs já foi criada no Supabase do APS.');
  }
}

function mount(){
  const refresh=$('apsLibRefresh');
  if(refresh)refresh.addEventListener('click',()=>{lastNote='';renderList().catch(()=>{});});
  renderList().catch(()=>{});
}

root.APSMaestroLibrary={register,list,remove,session,renderList,TABLE};
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount);else mount();
})(typeof window!=='undefined'?window:globalThis);
