/* APS Audio Engine · Mapa de kit acústico para a bateria por peça v1.1 (sem DOM; navegador e node).
 * v1.1 (bumbo): curva de ganho do render mais cheia no bumbo (expoente 1,15 ×
 * 1,6 das demais peças — golpe médio de bumbo rendia só ~0,22 de ganho e o som
 * saía fraco) e teto de 0,99 por pista: se a soma dos golpes passa disso, a
 * pista inteira desce proporcionalmente (dinâmica interna intacta, sem o clip
 * que o WAV fazia em ±1; medido antes: pico 1,001–1,006 no bumbo).
 * Liga cada peça detectada por aps-drum-pieces.js às amostras REAIS (gravações de bateria
 * acústica) dos kits do próprio APS: kits/aps-acustico (principal) e kits/aps-studio
 * (complemento das peças que faltam no acústico). NENHUM timbre é sintetizado aqui:
 * só escolhemos qual gravação toca, com camada de velocity e round-robin.
 *
 * Regras:
 * - Peça com série de camadas (ex.: caixa "cx-dyn" Med/Hard_Med/Hard, bumbo "kick-in"
 *   ladder 1..5, caixa "blend" ladder 1..5): a velocity do golpe escolhe a camada;
 *   dentro da camada, round-robin entre as gravações da mesma camada.
 * - Peça sem camadas: round-robin entre todas as gravações; a velocity vira ganho
 *   (mesma curva do render de aps-drum-pieces.js: (vel/127)^1.6; no bumbo, ^1.15).
 * - Peça que só existe no kit complementar é marcada como fallback no relatório de lacunas.
 */
(function(root){
'use strict';
const KIT_ORDER=['aps-acustico','aps-studio'];
/* Ganho do render por velocity e teto por pista (v1.1, ver cabeçalho). */
const GAIN_EXP={kick:1.15},GAIN_EXP_DEFAULT=1.6,TRACK_CEILING=0.99;
/* Faixas de velocity por camada nomeada (kits.json: tier). "ladder" = escada 1..N na ordem. */
const TIER_RANGES={Med:[1,50],Hard_Med:[51,90],Hard:[91,127]};

/* kitOrder: kits escolhidos, em ordem de preferência (o primeiro é o kit principal;
 * os demais completam as peças que faltam). Aceita 1 kit só — peças sem sample
 * nesse kit simplesmente não entram no mapa e a tela avisa. Para aceitar um kit
 * novo (outra marca/estilo), basta ele existir em kits/kits.json com samples
 * acústicos próprios/licenciados e entrar na lista da tela. */
function buildMap(kits,kitOrder=KIT_ORDER){
 const map={};
 const pieces=new Set();
 for(const kid of kitOrder)for(const p of Object.keys(kits?.[kid]?.pieces||{}))pieces.add(p);
 for(const piece of pieces){
  const entries=[];let sourceKit=null;
  for(const kid of kitOrder){
   const list=kits?.[kid]?.pieces?.[piece];
   if(!list||!list.length)continue;
   sourceKit=sourceKit||kid;
   for(const item of list)entries.push({kit:kid,file:item.file,label:item.label||item.file,series:item.series||null,tier:item.tier||null});
  }
  /* Agrupa em camadas: tier nomeado > série ladder > camada única "rr" (round-robin). */
  const layers=[];
  const byTier={};
  for(const e of entries){
   if(e.tier&&TIER_RANGES[e.tier]){(byTier[e.tier]=byTier[e.tier]||[]).push(e);}
  }
  for(const tier of Object.keys(TIER_RANGES))if(byTier[tier])layers.push({id:tier,min:TIER_RANGES[tier][0],max:TIER_RANGES[tier][1],files:byTier[tier]});
  const ladders={};
  for(const e of entries)if(e.series&&e.tier==='ladder'){(ladders[e.series]=ladders[e.series]||[]).push(e);}
  for(const [series,files] of Object.entries(ladders)){
   files.forEach((e,i)=>layers.push({id:series+'-'+(i+1),min:Math.floor(1+(126*i)/files.length),max:Math.floor(126*(i+1)/files.length)||127,files:[e]}));
  }
  /* O que não entrou em camada nomeada nem em ladder (ex.: séries de variação
     cx-var/hh-var e arquivos avulsos) vira round-robin geral da peça. */
  const inLayers=new Set(layers.flatMap(l=>l.files));
  const rr=entries.filter(e=>!inLayers.has(e));
  if(!layers.length&&rr.length)layers.push({id:'unica',min:1,max:127,files:rr});
  else if(rr.length)layers.push({id:'variacoes',min:1,max:127,files:rr,fallbackLayer:true});
  /* Ordem de preferência na escolha: camadas nomeadas, depois ladders, depois variações. */
  map[piece]={piece,sourceKit,fallback:sourceKit!==kitOrder[0],entries,layers,
   files:entries.map(e=>e.file)};
 }
 return map;
}

function gaps(map){
 const out=[];
 for(const [piece,m] of Object.entries(map)){
  if(m.fallback)out.push({piece,kind:'fallback-kit',detail:'Sem amostra no kit aps-acustico; usando gravação acústica do kit aps-studio.'});
  const realLayers=m.layers.filter(l=>!l.fallbackLayer);
  if(realLayers.length<=1&&m.entries.length<=1)out.push({piece,kind:'camada-unica',detail:'Uma única gravação; velocity só muda o ganho, sem camada nem round-robin.'});
  else if(realLayers.length<=1)out.push({piece,kind:'sem-camadas-velocity',detail:'Sem camadas de velocity gravadas; velocity vira ganho e as gravações alternam em round-robin.'});
 }
 return out;
}

/* Escolhe a gravação de um golpe. state: objeto mutável de contadores round-robin. */
function choose(entry,velocity,state){
 const vel=Math.max(1,Math.min(127,Math.round(velocity||96)));
 let layer=entry.layers.find(l=>vel>=l.min&&vel<=l.max&&!l.fallbackLayer)
        ||entry.layers.find(l=>vel>=l.min&&vel<=l.max)
        ||entry.layers[entry.layers.length-1];
 if(!layer||!layer.files.length)return null;
 const key=entry.piece+':'+layer.id;
 state[key]=(state[key]||0)+1;
 const item=layer.files[(state[key]-1)%layer.files.length];
 return {file:item.file,label:item.label,layer:layer.id,kit:item.kit};
}

/* Módulo de timbre por peça (afinação/EQ/volume), carregado sob demanda:
 * no navegador é o global APSDrumTimbre; em node, o arquivo ao lado. */
function timbreApi(){
 if(root&&root.APSDrumTimbre&&root.APSDrumTimbre.applyTimbre)return root.APSDrumTimbre;
 if(typeof require==='function'){try{const t=require('./aps-drum-timbre.js');if(t&&t.applyTimbre)return t;}catch{}}
 return null;
}

/* Renderiza UMA pista por peça. decoded: {caminhoDoArquivo: Float32Array} (mono, na taxa sr).
 * Devolve {piece: Float32Array} só das peças com pelo menos um golpe e amostra disponível,
 * mais o relatório de escolhas por golpe em `choices`.
 * timbres (opcional): {piece: {pitch,bass,mid,treble,volume}} — ajustes de timbre da tela
 * "Bateria por peça", aplicados à gravação de cada golpe ANTES de somar (a mesma gravação
 * processada é reaproveitada entre golpes da mesma peça). Sem timbres, sai idêntico a antes. */
function renderPieces(events,map,decoded,sr,length,timbres){
 const T=timbres?timbreApi():null;
 const state={},tracks={},choices=[],procCache={};
 const processed=(piece,file)=>{
  if(!T)return decoded[file];
  const key=piece+'|'+file;
  if(!(key in procCache))procCache[key]=T.applyTimbre(decoded[file],sr,timbres[piece]);
  return procCache[key];
 };
 for(const e of events){
  const entry=map[e.piece];if(!entry)continue;
  const pick=choose(entry,e.velocity||96,state);if(!pick)continue;
  const raw=decoded[pick.file];if(!raw)continue;
  const s=processed(e.piece,pick.file);if(!s)continue;
  const track=tracks[e.piece]=tracks[e.piece]||new Float32Array(length);
  const g=Math.pow(Math.max(1,Math.min(127,e.velocity||96))/127,GAIN_EXP[e.piece]||GAIN_EXP_DEFAULT),at=Math.round(e.time*sr);
  for(let i=0;i<s.length&&at+i<length;i++)track[at+i]+=s[i]*g;
  choices.push({time:e.time,piece:e.piece,velocity:e.velocity,file:pick.file,layer:pick.layer});
 }
 /* Teto por pista (v1.1): a soma dos golpes não passa de 0,99. */
 for(const track of Object.values(tracks)){
  let p=0;for(let i=0;i<track.length;i++){const a=Math.abs(track[i]);if(a>p)p=a;}
  if(p>TRACK_CEILING){const sc=TRACK_CEILING/p;for(let i=0;i<track.length;i++)track[i]*=sc;}
 }
 return {tracks,choices};
}

const api={KIT_ORDER,TIER_RANGES,buildMap,gaps,choose,renderPieces};
if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.APSDrumKitMap=api;
})(typeof self!=='undefined'?self:this);
