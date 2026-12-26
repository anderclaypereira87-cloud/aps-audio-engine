/* APS Audio Engine · Timbre por peça da bateria v1.0 (sem DOM; navegador e node).
 * Ajustes SIMPLES por peça para chegar no timbre desejado:
 *   pitch   — afinação: semitons (-6..+6); positivo sobe o tom (e encurta), negativo desce.
 *   bass    — graves:  lowshelf 150 Hz, em dB (-12..+12).
 *   mid     — médios:  peaking 800 Hz Q 0,8, em dB (-12..+12).
 *   treble  — agudos:  highshelf 3800 Hz, em dB (-12..+12).
 *   volume  — volume da peça em % (0..150; 100 = original).
 * O EQ usa os coeficientes RBJ do núcleo já existente do APS (aps-eq-grafico-core.js,
 * classicBands sem o HPF); se o núcleo não estiver carregado, usa as mesmas fórmulas
 * RBJ locais como reserva. O pitch é reamostragem linear (leve, local, sem servidor).
 * Nada aqui sintetiza timbre: só processa as gravações acústicas dos kits do APS.
 *
 * PRESETS DE ESTILO: nomes do próprio Anderclay (Bateria APS, DMap, Muse, da Vera,
 * da Sarah e do Hito Pereira), aplicados apenas aos
 * kits do APS: cada preset aproxima um caráter (afinação/EQ/volume por peça) estudado
 * de kits de referência a partir de especificação pública. NÃO são kits de marca e
 * NÃO usam gravações de terceiros — renomear sample de terceiro não resolveria o
 * direito sobre a gravação, por isso kit de marca não entra por este caminho.
 */
(function(root){
'use strict';
const PITCH_MIN=-6,PITCH_MAX=6,EQ_MIN=-12,EQ_MAX=12,VOL_MIN=0,VOL_MAX=150;
const DEFAULT_TIMBRE=Object.freeze({pitch:0,bass:0,mid:0,treble:0,volume:100});
function clamp(v,lo,hi){const n=Number(v);if(!Number.isFinite(n))return lo;return Math.min(hi,Math.max(lo,n));}
function sanitizeTimbre(t){
 const s=t&&typeof t==='object'?t:{};
 return {
  pitch:clamp(s.pitch??0,PITCH_MIN,PITCH_MAX),
  bass:clamp(s.bass??0,EQ_MIN,EQ_MAX),
  mid:clamp(s.mid??0,EQ_MIN,EQ_MAX),
  treble:clamp(s.treble??0,EQ_MIN,EQ_MAX),
  volume:clamp(s.volume??100,VOL_MIN,VOL_MAX)
 };
}
function isDefault(t){const s=sanitizeTimbre(t);return s.pitch===0&&s.bass===0&&s.mid===0&&s.treble===0&&s.volume===100;}

/* ---------- EQ: biquads RBJ (lowshelf / peaking / highshelf) ---------- */
function coreEq(){
 if(root&&root.APSEqGraficoCore&&root.APSEqGraficoCore.biquadCoeffs)return root.APSEqGraficoCore;
 if(typeof require==='function'){try{const c=require('./aps-eq-grafico-core.js');if(c&&c.biquadCoeffs)return c;}catch{}}
 return null;
}
/* Reserva local: mesmas fórmulas do Audio EQ Cookbook usadas pelo núcleo do APS. */
function localCoeffs(type,f,g,q,fs){
 const w0=2*Math.PI*(f/fs),cos=Math.cos(w0),sin=Math.sin(w0);
 const alpha=sin/(2*Math.max(0.1,q||1)),A=Math.pow(10,(g||0)/40);let b0,b1,b2,a0,a1,a2;
 if(type==='lowshelf'){const t=2*Math.sqrt(A)*alpha;
  b0=A*((A+1)-(A-1)*cos+t);b1=2*A*((A-1)-(A+1)*cos);b2=A*((A+1)-(A-1)*cos-t);
  a0=(A+1)+(A-1)*cos+t;a1=-2*((A-1)+(A+1)*cos);a2=(A+1)-(A-1)*cos-t;
 }else if(type==='highshelf'){const t=2*Math.sqrt(A)*alpha;
  b0=A*((A+1)+(A-1)*cos+t);b1=-2*A*((A-1)+(A+1)*cos);b2=A*((A+1)-(A-1)*cos-t);
  a0=(A+1)-(A-1)*cos+t;a1=2*((A-1)-(A+1)*cos);a2=(A+1)-(A-1)*cos-t;
 }else{ /* peaking */
  b0=1+alpha*A;b1=-2*cos;b2=1-alpha*A;a0=1+alpha/A;a1=-2*cos;a2=1-alpha/A;
 }
 return {b0:b0/a0,b1:b1/a0,b2:b2/a0,a1:a1/a0,a2:a2/a0};
}
function coeffs(type,f,g,q,fs){const c=coreEq();return c?c.biquadCoeffs(type,f,g,q,fs):localCoeffs(type,f,g,q,fs);}
function biquad(x,c){
 const out=new Float32Array(x.length);let x1=0,x2=0,y1=0,y2=0;
 for(let i=0;i<x.length;i++){const v=x[i],y=c.b0*v+c.b1*x1+c.b2*x2-c.a1*y1-c.a2*y2;x2=x1;x1=v;y2=y1;y1=y;out[i]=y;}
 return out;
}
/* As 3 bandas simples da tela, nas mesmas frequências do classicBands do APS (sem HPF). */
function eqBands(t){
 return [
  {type:'lowshelf',f:150,g:t.bass,q:0.7},
  {type:'peaking',f:800,g:t.mid,q:0.8},
  {type:'highshelf',f:3800,g:t.treble,q:0.7}
 ];
}

/* ---------- Afinação: reamostragem linear por razão 2^(semitons/12) ---------- */
function resamplePitch(x,ratio){
 if(ratio===1)return x;
 const n=Math.max(1,Math.floor(x.length/ratio)),out=new Float32Array(n);
 for(let i=0;i<n;i++){
  const pos=i*ratio,i0=Math.floor(pos),frac=pos-i0;
  const a=x[i0]||0,b=i0+1<x.length?x[i0+1]:a;
  out[i]=a+(b-a)*frac;
 }
 return out;
}

/* Aplica afinação → EQ → volume numa gravação (mono). Devolve Float32Array novo
 * (ou o próprio buffer, sem cópia, quando o timbre é o padrão). */
function applyTimbre(samples,sr,timbre){
 const t=sanitizeTimbre(timbre);
 if(isDefault(t))return samples;
 let out=resamplePitch(samples,Math.pow(2,t.pitch/12));
 if(t.bass!==0||t.mid!==0||t.treble!==0){
  for(const b of eqBands(t))if(b.g!==0)out=biquad(out,coeffs(b.type,b.f,b.g,b.q,sr||44100));
 }
 const g=t.volume/100;
 if(g!==1){const v=new Float32Array(out.length);for(let i=0;i<out.length;i++)v[i]=out[i]*g;out=v;}
 return out;
}

/* ---------- Presets de estilo (nomes do próprio Anderclay, só sobre os kits do APS) ---------- */
/* Os nomes são marcas dele: Bateria APS, Bateria DMap, Bateria Muse, Bateria da Vera,
 * Bateria da Sarah e Bateria do Hito Pereira (grafia confirmada pelo e-mail dele: Hito, com H),
 * Cada preset APROXIMA um caráter de timbre estudado de kits de
 * referência (afinações típicas graves/agudas, ataque, sustain — informação pública de
 * especificação) usando só afinação/EQ/volume sobre as NOSSAS gravações. Não usa sample
 * de terceiro nenhum e não é kit da marca de referência. "Natural" = sem preset.
 * Cada preset: ajustes por peça; "all" vale para as peças não listadas. */
const STYLE_PRESETS=[
 {id:'natural',name:'Natural',desc:'Os kits do APS como foram gravados, sem mexer em nada.',
  basis:'Sem ajuste: é a gravação original dos kits do APS.',all:{},pieces:{}},
 {id:'aps',name:'Bateria APS',desc:'Grave e encorpado: o carro-chefe, peso e corpo.',
  basis:'Aproxima kits de cascos grandes com afinação baixa: pitch −1/−2 nas peças de casco, graves +2..+4 e agudos levemente contidos; pratos um fio mais baixos para não brigar com o peso.',
  all:{pitch:-1,bass:2},
  pieces:{kick:{pitch:-2,bass:4,mid:0,treble:-1},floor:{pitch:-2,bass:3},tom1:{pitch:-1,bass:2},tom2:{pitch:-1,bass:2},snare:{pitch:-1,bass:2,mid:1},hat:{treble:-2,volume:95},open:{treble:-2},crash:{treble:-2,volume:95},ride:{treble:-2},splash:{treble:-2}}},
 {id:'dmap',name:'Bateria DMap',desc:'Agudo e aberto: brilho, presença e sustain livre.',
  basis:'Aproxima kits de afinação alta e cascos menores, que cantam abertos: pitch +1 nos cascos, agudos +2..+4 (pratos +4) e médios presentes na caixa; graves sem exagero para não embolar.',
  all:{pitch:1,treble:2},
  pieces:{hat:{treble:4,mid:1},open:{treble:4},crash:{treble:4},ride:{treble:4},splash:{treble:4},snare:{pitch:1,mid:2,treble:2},rim:{mid:2,treble:3},kick:{pitch:0,mid:1,bass:1},tom1:{pitch:1},tom2:{pitch:1},floor:{pitch:1,bass:1}}},
 {id:'muse',name:'Bateria Muse',desc:'Seco e curto: definido, sem sobra, cada golpe no lugar.',
  basis:'Aproxima kit abafado de estúdio (afinação média-alta e sustain curto): pitch +1/+2 encurta a gravação e seca o som, graves −1..−2 tiram o “boom”, médios/agudos + dão definição e os pratos descem de volume para não vazar. Limite honesto: sem controle de envelope, o “curto” vem do pitch, não de abafamento real.',
  all:{pitch:1,bass:-1,treble:1},
  pieces:{kick:{pitch:1,bass:-1,mid:3,volume:105},snare:{pitch:2,mid:2,treble:2},rim:{pitch:1,mid:2,volume:105},tom1:{pitch:1,bass:-2},tom2:{pitch:1,bass:-2},floor:{pitch:1,bass:-2},hat:{pitch:1,treble:2,volume:95},open:{volume:90},crash:{volume:85,treble:1},ride:{volume:90},splash:{volume:90}}},
 {id:'vera',name:'Bateria da Vera',desc:'Quente e redondo: suave, cheio, sem aspereza.',
  basis:'Aproxima kits vintage de madeira com afinação média-baixa: caixa e cascos com pitch −1, médios +1/+2 para o corpo, agudos −2/−3 para tirar a aspereza e graves +1..+3 de calor.',
  all:{pitch:0,bass:1,treble:-2},
  pieces:{snare:{pitch:-1,mid:2,bass:1,treble:-2},kick:{bass:3,treble:-2},tom1:{pitch:-1,bass:2},tom2:{pitch:-1,bass:2},floor:{pitch:-1,bass:3},hat:{treble:-3},crash:{treble:-3},ride:{treble:-2,mid:1},splash:{treble:-3}}},
 {id:'sarah',name:'Bateria da Sarah',desc:'Presente e cortante: ataque na frente, pronta para a mix.',
  basis:'Aproxima kit moderno de palco/estúdio pop: clique do bumbo com médios +3, caixa com médios/agudos +2 para cortar a mix, pratos com volume e brilho para cima; cascos neutros para não embolar.',
  all:{treble:1},
  pieces:{kick:{mid:3,bass:1,volume:105},snare:{mid:2,treble:2,volume:105},rim:{mid:3,treble:2,volume:105},hat:{treble:3,volume:105},open:{treble:3,volume:105},crash:{treble:3,volume:110},ride:{treble:3,mid:1},splash:{treble:3,volume:105},tom1:{mid:1},tom2:{mid:1},floor:{bass:2}}},
 {id:'hito',name:'Bateria do Hito Pereira',desc:'A assinatura do Hito, medida nas músicas dele: bumbo fundo, caixa aberta e brilhante, pratos controlados.',
  basis:'CALIBRADO por medição (25/12/2026) nas 4 faixas que o Hito Pereira mandou ao Anderclay — Caravelas, Furuvudê, Jú e Mari e Pitaco: bateria separada com o motor local do APS (HTDemucs-6s) e golpes medidos um a um (10.881 golpes; método e números completos em ~/workspace/aps/separador-stems/analise-hito/ e no RELATORIO.md). Assinatura comum às 4: bumbo fundo (fundamental mediana 45–52 Hz) e redondo → pitch −1, graves +2, médios +2 pelo clique do ataque (centroide de ataque 3,7–4,3 kHz) e volume 105 (é a referência de nível: todas as peças de casco ficam a ~1 dB dele). Caixa com fundamental ~206–228 Hz, IGUAL à camada Med do nosso acústico (217 Hz) → pitch 0; ataque mais brilhante que o sample (centroide 5,4–7,3 kHz contra 4,9 kHz) → agudos +2 e médios +1. Surdo com fundamental 94–103 Hz, igual à dos samples (94 Hz) → pitch 0, só presença (médios/agudos +1). Tons acima dos samples do acústico (golpes tonais ~200–220 Hz) → tom1 pitch +2, tom2 +1, médios/agudos +1. Chimbal e pratos MAIS controlados que os nossos samples (centroide do chimbal 7,9–9,3 kHz contra 13,9 kHz do sample; pratos 6,5–7,8 kHz contra 7,9–12,3 kHz) e pratos abaixo dos cascos no nível (−0,4 a −7,3 dB) → agudos −1/−2 e volume 95 nos pratos grandes. Limites honestos: o sustain dele é mais aberto que o dos samples (caixa ~0,11–0,16 s contra ~0,06 s; chimbal ~0,09–0,10 s contra ~0,05 s) e o nosso timbre não tem controle de envelope — isso não dá para aproximar com afinação/EQ/volume. Nada do áudio das faixas foi copiado: só medidas (frequências, brilho, decaimento, níveis) aplicadas aos samples do APS.',
  all:{},
  pieces:{kick:{pitch:-1,bass:2,mid:2,volume:105},snare:{pitch:0,mid:1,treble:2},rim:{mid:2,treble:1},tom1:{pitch:2,mid:1,treble:1},tom2:{pitch:1,mid:1,treble:1},floor:{pitch:0,bass:1,mid:1,treble:1},hat:{treble:-1},open:{treble:-2,volume:95},crash:{treble:-2,volume:95},ride:{treble:-1,mid:1},splash:{treble:-2,volume:95}}}
];
function presetById(id){return STYLE_PRESETS.find(p=>p.id===id)||STYLE_PRESETS[0];}
/* Timbre efetivo de uma peça num preset (base padrão + "all" + específico da peça). */
function timbreForPreset(id,piece){
 const p=presetById(id);
 return sanitizeTimbre({...DEFAULT_TIMBRE,...(p.all||{}),...((p.pieces||{})[piece]||{})});
}

const api={PITCH_MIN,PITCH_MAX,EQ_MIN,EQ_MAX,VOL_MIN,VOL_MAX,DEFAULT_TIMBRE,
 sanitizeTimbre,isDefault,applyTimbre,resamplePitch,eqBands,STYLE_PRESETS,presetById,timbreForPreset};
if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.APSDrumTimbre=api;
})(typeof self!=='undefined'?self:this);
