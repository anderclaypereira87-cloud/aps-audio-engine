// Teste de FIDELIDADE RÍTMICA da bateria por peça (exigência do dono,
// 28/12/2026): "quando separar, separe a bateria original, com ritmo e tudo
// no lugar certo". A cadeia detecção → renderização → WAV → DAW não pode
// deslocar NENHUM golpe: nada de quantizar para grade, arredondar tempo,
// trim ou offset de primeira amostra.
// Medido aqui, com os módulos reais:
// - o render coloca o sample de cada golpe EXATAMENTE no quadro do tempo
//   detectado (erro 0 amostras, inclusive em tempos "quebrados");
// - detecção→render não acrescenta deriva nenhuma além do tempo detectado;
// - o refinamento de onset do detector (primeira amostra ≥ 30% do pico
//   local) cai a no máximo ~0,5 ms do ataque real no sinal sintético — é a
//   precisão intrínseca da detecção, não um deslocamento da entrega;
// - o arquivo MIDI sai com grid=0 (tempos originais exatos) — conferido no
//   código-fonte, porque toMidi com grid=0 usa e.time sem arredondar.
// Rodar com: node tests/drum-timing.test.cjs
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'..');
const D=require(path.join(root,'aps-drum-pieces.js'));
const K=require(path.join(root,'aps-drum-kit-map.js'));
const sr=44100;
const ALL_PIECES=['kick','snare','rim','hat','open','tom1','tom2','floor','ride','crash','splash'];
function clickMap(){
 const pieces={};for(const p of ALL_PIECES)pieces[p]=[{file:'c.wav'}];
 return K.buildMap({'aps-studio':{pieces}},['aps-studio']);
}

test('o render coloca cada golpe exatamente no quadro do tempo detectado (erro 0)',()=>{
 const map=K.buildMap({'aps-studio':{pieces:{kick:[{file:'click.wav'}]}}},['aps-studio']);
 const decoded={'click.wav':new Float32Array([1])};
 const times=[0.5,1.234567,3.7,7.0003,12.345678];
 const events=times.map(t=>({time:t,piece:'kick',velocity:100}));
 const {tracks}=K.renderPieces(events,map,decoded,sr,Math.ceil(13*sr),null);
 const found=[];const tr=tracks.kick;
 for(let i=0;i<tr.length;i++)if(tr[i]>0.5)found.push(i);
 assert.deepEqual(found,times.map(t=>Math.round(t*sr)),'cada clique cai no quadro exato do golpe, sem deriva nem arredondamento para grade');
});

test('detecção → render não acrescenta deslocamento além do tempo detectado',()=>{
 const len=Math.floor(6*sr),x=new Float32Array(len);
 const place=(frame,kind)=>{
  if(kind==='kick'){for(let i=0;i<6000&&frame+i<len;i++)x[frame+i]+=Math.sin(2*Math.PI*110*i/sr)*Math.exp(-i/900)*0.9;}
  else{let seed=42;for(let i=0;i<3000&&frame+i<len;i++){seed=(seed*1103515245+12345)&0x7fffffff;x[frame+i]+=((seed/0x40000000)-1)*Math.exp(-i/500)*0.8;}}
 };
 const frames=[0.5,1.25,2.0,2.75,3.5,4.25,5.0].map(s=>Math.round(s*sr));
 frames.forEach((f,i)=>place(f,i%2?'noise':'kick'));
 const events=D.analyze(x,sr,{sensitivity:60});
 assert.equal(events.length,frames.length,'todos os golpes do sinal sintético são detectados');
 // precisão intrínseca do detector: o onset refinado fica a ≤ 24 amostras
 // (~0,55 ms) do ataque real — é a regra de detecção (30% do pico), igual
 // para todos os golpes, não um deslocamento introduzido pela entrega.
 for(const f of frames){
  let bd=Infinity;for(const e of events)bd=Math.min(bd,Math.abs(e.time*sr-f));
  assert.ok(bd<=24,`golpe em ${f}: onset detectado a ${bd} amostras do ataque real (limite 24)`);
 }
 // e do tempo DETECTADO até o sample renderizado: erro 0, golpe a golpe.
 const {tracks}=K.renderPieces(events,clickMap(),{'c.wav':new Float32Array([1])},sr,len,null);
 for(const e of events){
  const tr=tracks[e.piece];assert.ok(tr,'a peça '+e.piece+' foi renderizada');
  const want=Math.round(e.time*sr);
  assert.ok(tr[want]>0.01,'golpe de '+e.piece+' renderizado exatamente no quadro '+want);
 }
});

test('o MIDI da entrega sai sem quantização (grid=0) e o WAV nasce do quadro zero',()=>{
 const src=fs.readFileSync(path.join(root,'aps-drum-pieces.js'),'utf8');
 assert.match(src,/grid=0 mantém o tempo original exato/);
 const bateria=fs.readFileSync(path.join(root,'separador-bateria.js'),'utf8');
 assert.match(bateria,/D\.toMidi\(events,bpm,0\)/,'o separador gera o MIDI com grid=0: tempos originais');
 const daw=fs.readFileSync(path.join(root,'daw.html'),'utf8');
 assert.match(daw,/track\.trimIn=0;track\.trimOut=piece\.info\.duration/,'na DAW a peça abre com trimIn=0 e a duração inteira: nenhum quadro é cortado na abertura');
});
