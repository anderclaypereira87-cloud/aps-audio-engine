// Teste da correção do travamento de 26/12/2026 em separador-bateria.html:
// a tela parava em "Lendo a pista de bateria…" (10%) para sempre no
// navegador em nuvem, porque a decodificação rodava num AudioContext de
// tempo real (decodeAudioData pode nunca resolver sem saída de áudio ou
// com o contexto suspenso). A página passou a decodificar com
// OfflineAudioContext — mesmo padrão do separador (createDecodeContext em
// separador.js) — e a leitura da pista ganhou um limite de espera que vira
// mensagem clara em vez de barra parada. O detector não muda: os eventos
// da mesma bateria são os mesmos (ver drum-pieces-kit).
// Rodar com: node tests/drum-decode-context.test.cjs
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'..');
const src=fs.readFileSync(path.join(root,'separador-bateria.js'),'utf8');

// Recorta só o trecho da correção (fábrica de contexto + withTimeout).
const trecho=src.slice(src.indexOf('function createDecodeContext'),src.indexOf('async function loadKitSamples'));
assert.ok(trecho.includes('function createDecodeContext')&&trecho.includes('function withTimeout'),'trecho da correção encontrado');

function avaliar(window){
 const contexto={window,console,setTimeout,clearTimeout};
 vm.createContext(contexto);
 vm.runInContext(trecho+';this.__api={createDecodeContext,withTimeout,DECODE_TIMEOUT_MS};',contexto);
 return contexto.__api;
}

test('com OfflineAudioContext, decodifica nele (2, 44100, 44100)',()=>{
 class FakeOffline{constructor(ch,len,sr){this.args=[ch,len,sr];}}
 const api=avaliar({OfflineAudioContext:FakeOffline});
 const ctx=api.createDecodeContext();
 assert.ok(ctx instanceof FakeOffline);
 assert.equal(ctx.args.join(','),'2,44100,44100');
});

test('sem OfflineAudioContext, cai para o AudioContext e tenta retomar se suspenso',()=>{
 let retomou=false;
 class FakeAC{constructor(opts){this.opts=opts;this.state='suspended';}resume(){retomou=true;return Promise.resolve();}}
 const api=avaliar({AudioContext:FakeAC});
 const ctx=api.createDecodeContext();
 assert.ok(ctx instanceof FakeAC);
 assert.equal(ctx.opts.sampleRate,44100);
 assert.equal(retomou,true);
});

test('sem nenhum contexto de áudio, retorna null (a página mostra erro claro)',()=>{
 const api=avaliar({});
 assert.equal(api.createDecodeContext(),null);
});

test('withTimeout resolve com a promessa e rejeita com o erro fabricado ao estourar',async()=>{
 const api=avaliar({});
 assert.equal(await api.withTimeout(Promise.resolve(42),1000,()=>Error('x')),42);
 await assert.rejects(api.withTimeout(new Promise(()=>{}),20,()=>Error('estourou')),/estourou/);
 assert.ok(api.DECODE_TIMEOUT_MS>=60000,'limite de espera generoso para aparelhos lentos');
});

test('main() usa a fábrica nova e não cria mais AudioContext de tempo real para ler a pista',()=>{
 assert.match(src,/const \{mono,sr\}=await withTimeout\(decodeFile\(ctx,file\),DECODE_TIMEOUT_MS/);
 assert.ok(!src.includes('new (window.AudioContext||window.webkitAudioContext)({sampleRate:44100})'),'criação antiga removida');
});
