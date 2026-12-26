// Teste do pipeline "bateria por peça com kit acústico":
// fixture montada com os PRÓPRIOS samples acústicos dos kits -> analyze() ->
// mapa de kit (aps-drum-kit-map.js) -> renderPieces() -> WAV por peça + MIDI + ZIP.
// Uso: node tests/drum-pieces-kit.test.mjs   (saídas em ~/workspace/aps/separador-stems/teste-saida/)
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const D=require('../aps-drum-pieces.js');
const K=require('../aps-drum-kit-map.js');
const {pcmToWav,zipBlobs}=await import('../aps-sep-core.js');
const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const OUT=path.resolve(ROOT,'../separador-stems/teste-saida');
fs.mkdirSync(OUT,{recursive:true});
const SR=44100;

function readWav(file){
 const b=fs.readFileSync(file);
 assert.equal(b.toString('ascii',0,4),'RIFF',file);
 let pos=12,fmt=null,data=null;
 while(pos<b.length-8){
  const id=b.toString('ascii',pos,pos+4),sz=b.readUInt32LE(pos+4);
  if(id==='fmt '){fmt={audio:b.readUInt16LE(pos+8),ch:b.readUInt16LE(pos+10),rate:b.readUInt32LE(pos+12),bits:b.readUInt16LE(pos+22)};}
  if(id==='data'){data=b.subarray(pos+8,pos+8+sz);}
  pos+=8+sz+(sz%2);
 }
 assert(fmt&&fmt.audio===1&&fmt.bits===16&&data,'WAV PCM16 esperado: '+file);
 const n=Math.floor(data.length/(2*fmt.ch)),out=new Float32Array(n);
 for(let i=0;i<n;i++){let s=0;for(let c=0;c<fmt.ch;c++)s+=data.readInt16LE((i*fmt.ch+c)*2)/32768;out[i]=s/fmt.ch;}
 return out;
}

const kits=JSON.parse(fs.readFileSync(path.join(ROOT,'kits/kits.json'),'utf8'));
const map=K.buildMap(kits);
const gaps=K.gaps(map);

/* 1) Inventário: as 11 peças têm amostra acústica mapeada. */
for(const p of D.PIECES)assert(map[p]&&map[p].files.length>0,'peça sem sample: '+p);
console.log('ok inventario: 11 peças mapeadas; lacunas:',JSON.stringify(gaps));

/* Decodifica todos os samples dos dois kits. */
const decoded={};
for(const m of Object.values(map))for(const f of m.files)decoded[f]=readWav(path.join(ROOT,f));
console.log('ok samples decodificados:',Object.keys(decoded).length);

/* 2) Fixture: performance conhecida, montada com um sample real por peça. */
const truth=[
 {time:0.30,piece:'kick',gain:0.9},{time:0.80,piece:'snare',gain:0.9},
 {time:0.55,piece:'hat',gain:0.6},{time:1.05,piece:'hat',gain:0.6},
 {time:1.30,piece:'kick',gain:0.85},{time:1.80,piece:'snare',gain:0.5},
 {time:2.30,piece:'floor',gain:0.9},{time:2.80,piece:'tom1',gain:0.8},
 {time:3.30,piece:'open',gain:0.7},{time:3.80,piece:'crash',gain:0.9},
 {time:4.40,piece:'ride',gain:0.7},{time:5.00,piece:'rim',gain:0.8},
 {time:5.50,piece:'tom2',gain:0.8},{time:6.10,piece:'splash',gain:0.8},
];
const LEN=Math.floor(SR*7.5),mix=new Float32Array(LEN);
const state={};
for(const t of truth){
 const pick=K.choose(map[t.piece],Math.round(t.gain*127),state);
 const s=decoded[pick.file],at=Math.round(t.time*SR);
 for(let i=0;i<s.length&&at+i<LEN;i++)mix[at+i]+=s[i]*t.gain;
}
fs.writeFileSync(path.join(OUT,'fixture-bateria.wav'),Buffer.concat([Buffer.from(await pcmToWav(mix,mix,SR).arrayBuffer())]));

/* 3) Detecção. */
const events=D.analyze(mix,SR,{sensitivity:60});
let matched=0,pieceOk=0;
for(const t of truth){
 const e=events.find(e=>Math.abs(e.time-t.time)<=0.03);
 if(e){matched++;if(e.piece===t.piece)pieceOk++;}
}
console.log('ok deteccao:',JSON.stringify({truth:truth.length,detected:events.length,matched,pieceOk,ghosts:events.filter(e=>e.ghost).length}));

/* 4) Render por peça + WAV + MIDI + ZIP (mesmo caminho da página). */
const {tracks,choices}=K.renderPieces(events,map,decoded,SR,LEN);
const files=[];
for(const [piece,track] of Object.entries(tracks)){
 let peak=0;for(const v of track)peak=Math.max(peak,Math.abs(v));
 assert(peak>0.01,'pista silenciosa: '+piece);
 const blob=pcmToWav(track,track,SR);
 files.push({name:'teste_'+piece+'.wav',blob});
 fs.writeFileSync(path.join(OUT,'teste_'+piece+'.wav'),Buffer.from(await blob.arrayBuffer()));
}
const midi=D.toMidi(events,120,0);
assert(midi.length>50&&String.fromCharCode(...midi.slice(0,4))==='MThd','MIDI inválido');
fs.writeFileSync(path.join(OUT,'teste_bateria.mid'),Buffer.from(midi));
files.push({name:'teste_bateria.mid',blob:new Blob([midi],{type:'audio/midi'})});
const zip=await zipBlobs(files);
fs.writeFileSync(path.join(OUT,'teste_pecas.zip'),Buffer.from(await zip.arrayBuffer()));
console.log('ok render:',JSON.stringify({pieces:Object.keys(tracks),choices:choices.length,midiBytes:midi.length,zipBytes:zip.size}));

/* 5) Timbre por peça: afinação (pitch), EQ simples e volume (aps-drum-timbre.js). */
const T=require('../aps-drum-timbre.js');
const sine=(freq,sec=0.5,amp=0.3)=>{const x=new Float32Array(Math.floor(SR*sec));for(let i=0;i<x.length;i++)x[i]=amp*Math.sin(2*Math.PI*freq*i/SR);return x;};
const rms=x=>{let s=0;for(const v of x)s+=v*v;return Math.sqrt(s/Math.max(1,x.length));};
const peak=x=>{let p=0;for(const v of x)p=Math.max(p,Math.abs(v));return p;};
/* 5a) Timbre padrão = identidade (mesmo buffer, sem cópia). */
const tone=sine(440);
assert.equal(T.applyTimbre(tone,SR,{}),tone,'timbre padrão deveria devolver o buffer intacto');
assert.equal(T.applyTimbre(tone,SR,T.DEFAULT_TIMBRE),tone);
/* 5b) Afinação: +12 semitons encurta ~metade; −12 dobra ~o tamanho; RMS se mantém. */
const up6=T.applyTimbre(tone,SR,{pitch:6}),down6=T.applyTimbre(tone,SR,{pitch:-6});
assert(Math.abs(up6.length-tone.length/Math.pow(2,0.5))<=2,'pitch +6: tamanho inesperado '+up6.length);
assert(Math.abs(down6.length-tone.length*Math.pow(2,0.5))<=2,'pitch −6: tamanho inesperado '+down6.length);
assert(Math.abs(rms(up6)/rms(tone)-1)<0.05,'pitch não deveria mudar o RMS');
/* 5c) EQ: graves +12 sobem um seno de 100 Hz; agudos +12 quase não mexem nele,
 *     mas sobem um seno de 8 kHz; médios +12 sobem um seno de 800 Hz. */
const low=sine(100),high=sine(8000),midS=sine(800);
assert(rms(T.applyTimbre(low,SR,{bass:12}))>rms(low)*1.5,'graves +12 deveria reforçar 100 Hz');
assert(rms(T.applyTimbre(low,SR,{treble:12}))<rms(low)*1.25,'agudos +12 não deveria reforçar 100 Hz');
assert(rms(T.applyTimbre(high,SR,{treble:12}))>rms(high)*1.4,'agudos +12 deveria reforçar 8 kHz');
assert(rms(T.applyTimbre(midS,SR,{mid:12}))>rms(midS)*1.4,'médios +12 deveria reforçar 800 Hz');
/* 5d) Volume: 50% metade do RMS; 150% uma vez e meia (sem clip, seno a 0,3). */
assert(Math.abs(rms(T.applyTimbre(tone,SR,{volume:50}))/rms(tone)-0.5)<0.02,'volume 50%');
assert(Math.abs(rms(T.applyTimbre(tone,SR,{volume:150}))/rms(tone)-1.5)<0.02,'volume 150%');
/* 5e) Sanidade dos limites. */
assert.deepEqual(T.sanitizeTimbre({pitch:99,bass:-99,mid:0,treble:0,volume:999}),{pitch:6,bass:-12,mid:0,treble:0,volume:150});
/* 5f) Render com timbre: volume 0 silencia a peça; volume 150 escala o pico ~1,5×;
 *     pitch muda a duração efetiva do golpe na pista. */
const oneHit=[{time:0.10,piece:'kick',velocity:127}];
const base=K.renderPieces(oneHit,map,decoded,SR,LEN).tracks.kick;
const sil=K.renderPieces(oneHit,map,decoded,SR,LEN,{kick:{volume:0}}).tracks.kick;
assert.equal(peak(sil),0,'volume 0 deveria silenciar a peça');
const loud=K.renderPieces(oneHit,map,decoded,SR,LEN,{kick:{volume:150}}).tracks.kick;
/* v1.1: volume 150 levaria o pico a 1,5× o do sample (0,85 -> 1,275); o teto
 * por pista do render segura em 0,99 (sem clip) — e abaixo do teto a escala
 * segue proporcional (volume 110 = pico 1,1×). */
assert(peak(loud)<=0.991&&peak(loud)>peak(base),'volume 150 deveria bater no teto 0,99: pico '+peak(loud));
const plus10=K.renderPieces(oneHit,map,decoded,SR,LEN,{kick:{volume:110}}).tracks.kick;
assert(Math.abs(peak(plus10)/peak(base)-1.1)<0.03,'volume 110 no render: '+peak(plus10)/peak(base));
const tuned=K.renderPieces(oneHit,map,decoded,SR,LEN,{kick:{pitch:-6,bass:6}}).tracks.kick;
assert(peak(tuned)>0.01&&rms(tuned)>rms(base),'pitch −6 + graves deveriam manter a peça audível e mais encorpada');
console.log('ok timbre:',JSON.stringify({pitchUp6Len:up6.length,pitchDown6Len:down6.length,baseLen:tone.length,
 bassBoost:+(rms(T.applyTimbre(low,SR,{bass:12}))/rms(low)).toFixed(2),
 trebleBoost8k:+(rms(T.applyTimbre(high,SR,{treble:12}))/rms(high)).toFixed(2)}));
/* 5g) Presets de estilo com os nomes do dono: todos válidos, dentro dos limites,
 *     definem as 11 peças e "natural" é tudo zero. */
const NAMES=['Bateria APS','Bateria DMap','Bateria Muse','Bateria da Vera','Bateria da Sarah','Bateria do Hito Pereira'];
for(const p of T.STYLE_PRESETS){
 if(p.id==='natural')continue;
 assert(NAMES.includes(p.name),'preset com nome fora da lista do dono: '+p.name);
 assert(p.basis&&p.basis.length>20,'preset sem base registrada: '+p.name);
 for(const piece of D.PIECES){
  const t=T.timbreForPreset(p.id,piece);
  assert(Math.abs(t.pitch)<=6&&Math.abs(t.bass)<=12&&Math.abs(t.mid)<=12&&Math.abs(t.treble)<=12&&t.volume>=0&&t.volume<=150,
   'preset fora dos limites: '+p.name+'/'+piece);
 }
}
for(const piece of D.PIECES)assert(T.isDefault(T.timbreForPreset('natural',piece)),'natural deveria ser zero: '+piece);
const apsKick=T.timbreForPreset('aps','kick');
assert(apsKick.pitch<0&&apsKick.bass>0,'Bateria APS: bumbo deveria ser mais grave/encorpado');
const museSnare=T.timbreForPreset('muse','snare');
assert(museSnare.pitch>0,'Bateria Muse (seco/curto): caixa deveria subir o pitch');
console.log('ok presets:',JSON.stringify(T.STYLE_PRESETS.map(p=>p.name)));

/* 6) Bumbo v1.3: refratário de 95 ms na detecção e teto no render denso.
 * Dois golpes de bumbo a 60 ms (disparo duplo) viram um só; a 200 ms, que é
 * toque de verdade, continuam dois. Render denso de bumbo não clipa. */
const kickSample=decoded[map.kick.files.find(f=>f.includes('kick-in-5'))];
function kickMix(gap){const m=new Float32Array(LEN);for(const t of [0.5,0.5+gap]){const at=Math.round(t*SR);for(let i=0;i<kickSample.length&&at+i<LEN;i++)m[at+i]+=kickSample[i]*0.9;}return m;}
const kicksPerto=D.analyze(kickMix(0.06),SR,{sensitivity:60}).filter(e=>e.piece==='kick');
assert.equal(kicksPerto.length,1,'bumbos a 60 ms deveriam virar 1, vieram '+kicksPerto.length);
const kicksLonge=D.analyze(kickMix(0.2),SR,{sensitivity:60}).filter(e=>e.piece==='kick');
assert.equal(kicksLonge.length,2,'bumbos a 200 ms deveriam ficar 2, vieram '+kicksLonge.length);
const dense=[];for(let i=0;i<40;i++)dense.push({time:0.1+i*0.03,piece:'kick',velocity:127});
const densePeak=peak(K.renderPieces(dense,map,decoded,SR,LEN).tracks.kick);
assert(densePeak<=0.991&&densePeak>0.5,'render denso de bumbo deveria respeitar o teto: pico '+densePeak);
console.log('ok bumbo v1.3:',JSON.stringify({refratario60ms:kicksPerto.length,longe200ms:kicksLonge.length,densePeak:+densePeak.toFixed(3)}));
console.log('TODOS OS TESTES PASSARAM');
