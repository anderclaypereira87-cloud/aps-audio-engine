// Teste da prévia "Ouvir" da bateria por peça (correção de 28/12/2026):
// no celular do dono, o processo terminava e as peças apareciam, mas o
// "Ouvir" não tocava nada. Causa: a prévia montava um elemento <audio> com
// o WAV INTEIRO da peça (Blob) — numa música de 7 min, cada WAV tem ~71 MB
// (estéreo 16 bits a 44,1 kHz, medido com o pcmToWav real), e o elemento de
// mídia de um celular simples trava/falha ao carregar um blob desse tamanho,
// sem som e sem erro visível. A correção toca a prévia direto do PCM que já
// está em memória (outputPcm), via WebAudio (AudioBuffer +
// AudioBufferSourceNode, com resume() no gesto do toque); o WAV continua
// existindo só para Baixar/Compartilhar. Erro de reprodução vira mensagem
// clara na tela, nunca silêncio.
// Rodar com: node tests/drum-preview-webaudio.test.cjs
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'..');
const bateriaHtml=fs.readFileSync(path.join(root,'separador-bateria.html'),'utf8');
const bateria=fs.readFileSync(path.join(root,'separador-bateria.js'),'utf8')
 .replace(/^import \{pcmToWav,zipBlobs\} from .*$/m,'const {pcmToWav,zipBlobs}=window.__sepCore;');

class FakeBuffer{
 constructor(channels,length,sampleRate){this.numberOfChannels=channels;this.length=length;this.sampleRate=sampleRate;this._data=new Float32Array(length);}
 getChannelData(){return this._data;}
}
class FakeSource{
 constructor(){this.buffer=null;this.onended=null;this.started=false;this.stopped=false;this.connectedTo=null;}
 connect(dest){this.connectedTo=dest;}
 start(){this.started=true;}
 stop(){this.stopped=true;}
}
class FakeAudioContext{
 constructor(){this.state='suspended';this.destination={destino:true};this.buffers=[];this.sources=[];this.resumes=0;FakeAudioContext.last=this;}
 async resume(){this.resumes++;this.state='running';}
 createBuffer(ch,len,sr){const b=new FakeBuffer(ch,len,sr);this.buffers.push(b);return b;}
 createBufferSource(){const s=new FakeSource();this.sources.push(s);return s;}
}
class FakeAudio{
 constructor(){FakeAudio.count++;}
 async play(){}
 pause(){}
}
FakeAudio.count=0;

function makeEl(){
 return {style:{},files:[],value:'60',textContent:'',innerHTML:'',hidden:true,disabled:false,checked:false,
  classList:{toggle(){},add(){},remove(){},contains:()=>false},
  addEventListener(){},dispatchEvent(){return true;},remove(){},
  querySelector:()=>null,querySelectorAll:()=>[],append(){},replaceChildren(){},scrollIntoView(){},closest:()=>null};
}
function loadPage({audioContextImpl}={}){
 FakeAudio.count=0;FakeAudioContext.last=null;
 const elements=new Map();
 const el=id=>{if(!elements.has(id))elements.set(id,makeEl());return elements.get(id);};
 const window={indexedDB:undefined,addEventListener(){},
  APSDrumPieces:{NAMES:{bumbo:'Bumbo',caixa:'Caixa'},analyze:()=>[],toMidi:()=>new Uint8Array(0)},
  APSDrumKitMap:{buildMap:()=>({}),renderPieces:()=>({tracks:{}})},
  APSDrumTimbre:{sanitizeTimbre:t=>({...t}),DEFAULT_TIMBRE:{},STYLE_PRESETS:[],presetById:()=>({desc:''}),timbreForPreset:()=>({})},
  __sepCore:{pcmToWav:()=>new Blob([]),zipBlobs:async()=>new Blob([])}};
 if(audioContextImpl!==null)window.AudioContext=audioContextImpl||FakeAudioContext;
 const context=vm.createContext({console,Blob,File,URL,URLSearchParams,setTimeout,clearTimeout,
  Audio:FakeAudio,
  document:{getElementById:el,querySelectorAll:()=>[],querySelector:()=>null,createElement:()=>makeEl(),body:{append(){}}},
  window,location:{search:'',pathname:'/separador-bateria.html',hash:''},history:{replaceState(){}},
  fetch:async()=>{throw Error('fetch não esperado neste teste');}});
 vm.runInContext(bateria,context);
 return {context,el};
}
function seedPieces(context){
 vm.runInContext(`lastSr=22050;
  outputPcm={bumbo:new Float32Array([0.1,-0.2,0.3,0]),caixa:new Float32Array([0.5,0.25])};
  outputs={bumbo:new Blob(['wav-bumbo']),caixa:new Blob(['wav-caixa'])};`,context);
}

test('a versão de cache do separador-bateria.js subiu no HTML',()=>{
 assert.match(bateriaHtml,/separador-bateria\.js\?v=117/);
});

test('a prévia NÃO usa elemento <audio> com Blob (a causa do "não toca")',()=>{
 assert.ok(!/new Audio\(/.test(bateria),'preview via new Audio(URL.createObjectURL(blob)) era a causa: WAV de ~71 MB por peça não carrega no celular simples');
 assert.match(bateria,/createBufferSource/);
 assert.match(bateria,/outputPcm/);
});

test('Ouvir toca o PCM da memória via WebAudio, com resume() no gesto',async()=>{
 const {context}=loadPage();seedPieces(context);
 await vm.runInContext('previewPiece("bumbo")',context);
 const ctx=FakeAudioContext.last;
 assert.ok(ctx,'um AudioContext precisa ser criado no toque');
 assert.equal(ctx.resumes,1,'o contexto suspenso precisa de resume() dentro do gesto');
 assert.equal(ctx.state,'running');
 assert.equal(ctx.buffers.length,1);
 assert.equal(ctx.buffers[0].length,4);
 assert.equal(ctx.buffers[0].sampleRate,22050);
 assert.deepEqual([...ctx.buffers[0].getChannelData(0)],[0.10000000149011612,-0.20000000298023224,0.30000001192092896,0]);
 assert.equal(ctx.sources.length,1);
 assert.equal(ctx.sources[0].started,true);
 assert.equal(ctx.sources[0].connectedTo,ctx.destination);
 assert.equal(FakeAudio.count,0,'nenhum elemento <audio> pode ser criado para a prévia');
});

test('trocar de peça para a anterior; tocar na mesma peça de novo para',async()=>{
 const {context}=loadPage();seedPieces(context);
 await vm.runInContext('previewPiece("bumbo")',context);
 await vm.runInContext('previewPiece("caixa")',context);
 const ctx=FakeAudioContext.last;
 assert.equal(ctx.sources.length,2);
 assert.equal(ctx.sources[0].stopped,true,'a peça anterior precisa parar');
 assert.equal(ctx.sources[1].started,true);
 await vm.runInContext('previewPiece("caixa")',context);
 assert.equal(ctx.sources.length,2,'tocar de novo na mesma peça não cria fonte nova');
 assert.equal(ctx.sources[1].stopped,true,'tocar de novo na mesma peça funciona como parar');
});

test('sem WebAudio, o erro aparece como mensagem clara (nunca silêncio)',async()=>{
 const {context,el}=loadPage({audioContextImpl:null});
 seedPieces(context);
 await vm.runInContext(`previewPiece('bumbo').catch(e=>phase('Erro ao tocar: '+e.message,undefined,true))`,context);
 assert.match(el('phase').textContent,/Erro ao tocar: /);
 assert.match(el('phase').textContent,/Baixar/,'a mensagem precisa apontar a saída (baixar a peça)');
});

test('peça sem PCM em memória também avisa, sem tentar tocar',async()=>{
 const {context,el}=loadPage();seedPieces(context);
 await vm.runInContext(`previewPiece('ride').catch(e=>phase('Erro ao tocar: '+e.message,undefined,true))`,context);
 assert.match(el('phase').textContent,/Erro ao tocar: /);
 assert.equal(FakeAudioContext.last,null,'nenhum contexto é criado quando não há PCM');
});
