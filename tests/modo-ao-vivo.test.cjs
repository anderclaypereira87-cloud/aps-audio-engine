'use strict';
/* Modo Ao Vivo v1 (29/12/2026, desenho do dono: "bota primeiro dos
 * instrumentos"): baixo/instrumento ao vivo passando pela MESMA cadeia de
 * efeitos do canal da DAW (APSFxCore.buildChain), pads com os kits próprios
 * do APS (APSDrumKitMap: camadas de velocity + round-robin) e cifra na tela
 * para tocar junto (rolagem na conta do Palco + tracker de acorde com a
 * mesma paciência da Cifra ao vivo). Voz/AutoPitch ao vivo NÃO entra aqui.
 * Estes testes cobrem o núcleo puro de aps-ao-vivo.js, a construção da
 * cadeia com um Web Audio simulado e as ligações estáticas. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const read = p => readFileSync(path.join(ROOT, p), 'utf8');
const LV = require(path.join(ROOT, 'aps-ao-vivo.js'));
const Fx = require(path.join(ROOT, 'aps-fx-core.js'));
const KM = require(path.join(ROOT, 'aps-drum-kit-map.js'));
const kitsJson = require(path.join(ROOT, 'kits/kits.json'));

/* ------------------------- mock Web Audio (o mesmo da suíte fx-rack) --- */
function param(v = 0) { return { value: v, setValueAtTime() {}, setTargetAtTime() {}, linearRampToValueAtTime() {}, setValueCurveAtTime() {} }; }
class MockNode {
  constructor(kind) { this.kind = kind; this.connections = []; }
  connect(d) { this.connections.push(d); return d; }
  disconnect() { this.connections = []; }
  start() {} stop() {}
}
function mockAudio() {
  const audio = { sampleRate: 44100, currentTime: 0, destination: new MockNode('dest') };
  audio.createGain = () => { const n = new MockNode('gain'); n.gain = param(1); return n; };
  audio.createBiquadFilter = () => { const n = new MockNode('biquad'); n.type = 'peaking'; n.frequency = param(1000); n.Q = param(1); n.gain = param(0); n.getFrequencyResponse = (f, m) => { for (let i = 0; i < f.length; i++) m[i] = 1; }; return n; };
  audio.createDynamicsCompressor = () => { const n = new MockNode('comp'); n.threshold = param(-24); n.knee = param(30); n.ratio = param(12); n.attack = param(0.003); n.release = param(0.25); n.reduction = 0; return n; };
  audio.createWaveShaper = () => { const n = new MockNode('shaper'); n.curve = null; n.oversample = 'none'; return n; };
  audio.createDelay = () => { const n = new MockNode('delay'); n.delayTime = param(0); return n; };
  audio.createConvolver = () => { const n = new MockNode('convolver'); n.buffer = null; n.normalize = true; return n; };
  audio.createOscillator = () => { const n = new MockNode('osc'); n.type = 'sine'; n.frequency = param(440); n.detune = param(0); return n; };
  audio.createStereoPanner = () => { const n = new MockNode('panner'); n.pan = param(0); return n; };
  audio.createChannelSplitter = () => new MockNode('splitter');
  audio.createChannelMerger = () => new MockNode('merger');
  audio.createBuffer = (ch, len, rate) => ({ numberOfChannels: ch, length: len, sampleRate: rate, duration: len / rate, getChannelData: () => new Float32Array(len) });
  return audio;
}

/* ------------------------------- presets ------------------------------- */
test('presets: todos os efeitos existem no catálogo e o padrão é o Baixo APS', () => {
  assert.deepEqual(LV.PRESETS.map(p => p.id), ['baixo', 'baixo-quente', 'violao', 'direto']);
  for (const p of LV.PRESETS) for (const spec of p.items) assert.ok(Fx.BY_ID[spec.fx], 'efeito do preset ' + p.id + ' fora do catálogo: ' + spec.fx);
  const rack = LV.buildLiveRack('nao-existe', Fx);
  assert.deepEqual(rack.items.map(i => i.fx), LV.PRESETS[0].items.map(i => i.fx), 'preset desconhecido cai no Baixo APS');
});

test('preset Baixo APS: compressor, EQ com grave presente e limitador no fim', () => {
  const rack = LV.buildLiveRack('baixo', Fx);
  assert.deepEqual(rack.items.map(i => i.fx), ['comp-punchy', 'eq3-m', 'clean-limiter']);
  const eq = rack.items[1];
  assert.equal(eq.params.low, 3, 'o EQ do baixo empurra os graves');
  assert.equal(rack.items[2].fx, 'clean-limiter', 'a cadeia ao vivo termina protegida');
});

test('a cadeia ao vivo CONSTRÓI com buildChain para todos os presets', () => {
  for (const p of LV.PRESETS) {
    const rack = LV.buildLiveRack(p.id, Fx);
    const chain = Fx.buildChain(mockAudio(), rack);
    assert.equal(chain.handles.length, rack.items.length, 'preset ' + p.id + ': todos os efeitos construíram');
    assert.ok(chain.input && chain.output, 'preset ' + p.id + ' tem entrada e saída');
    for (const item of rack.items) for (const prm of Fx.BY_ID[item.fx].params) {
      if (prm.type === 'select') continue;
      chain.setParam(item.uid, prm.k, (prm.min + prm.max) / 2); // não pode lançar
    }
    chain.dispose();
  }
  const direto = Fx.buildChain(mockAudio(), LV.buildLiveRack('direto', Fx));
  assert.equal(direto.handles.length, 0, 'preset Direto é a cadeia vazia (só a proteção da página)');
  assert.ok(direto.input.connections.includes(direto.output), 'Direto liga a entrada direto na saída');
});

/* ------------------------------- latência ------------------------------ */
test('latencyReport: soma base+saída em ms e nunca promete palco', () => {
  const r = LV.latencyReport({ baseLatency: 0.010, outputLatency: 0.005, sampleRate: 48000 });
  assert.equal(r.known, true); assert.equal(r.baseMs, 10); assert.equal(r.outputMs, 5); assert.equal(r.totalMs, 15);
  assert.match(r.text, /a partir de ~15 ms/);
  assert.match(r.text, /não de pedaleira de palco/);
  const sem = LV.latencyReport({});
  assert.equal(sem.known, false); assert.equal(sem.totalMs, null);
  assert.match(sem.text, /não informa a latência/);
  assert.equal(LV.latencyReport(null).known, false);
});

/* --------------------------------- pads -------------------------------- */
test('padList: peças dos kits na ordem dos pads, com os nomes do APS', () => {
  const map = KM.buildMap(kitsJson, LV.KIT_IDS.completo);
  const pads = LV.padList(map);
  assert.deepEqual(pads.map(p => p.piece), ['kick', 'snare', 'rim', 'hat', 'open', 'tom1', 'tom2', 'floor', 'ride', 'crash', 'splash']);
  assert.equal(pads[0].name, 'Bumbo'); assert.equal(pads[1].name, 'Caixa'); assert.equal(pads[3].name, 'Chimbal fechado');
  const soAcustico = LV.padList(KM.buildMap(kitsJson, LV.KIT_IDS.acustico));
  assert.deepEqual(soAcustico.map(p => p.piece), ['kick', 'snare', 'tom1', 'tom2', 'floor'], 'kit Acústico sozinho só tem as 5 peças dele');
  assert.deepEqual(LV.padList(null), []);
  assert.deepEqual(LV.KIT_IDS, { completo: ['aps-acustico', 'aps-studio'], acustico: ['aps-acustico'], studio: ['aps-studio'] }, 'a convenção de kits é a mesma do separador na DAW');
});

test('todo pad escolhe um sample do kit (camada + round-robin do APSDrumKitMap)', () => {
  const map = KM.buildMap(kitsJson, LV.KIT_IDS.completo);
  const state = {};
  for (const pad of LV.padList(map)) {
    for (const vel of [40, 80, 120]) {
      const pick = KM.choose(map[pad.piece], vel, state);
      assert.ok(pick && pick.file && map[pad.piece].files.includes(pick.file), pad.piece + ' vel ' + vel + ' escolheu ' + (pick && pick.file));
    }
  }
});

test('velocityGain: a curva do render da bateria por peça (bumbo mais cheio)', () => {
  assert.equal(LV.velocityGain('kick', 127), 1);
  assert.equal(LV.velocityGain('snare', 127), 1);
  assert.ok(Math.abs(LV.velocityGain('kick', 64) - Math.pow(64 / 127, 1.15)) < 1e-12);
  assert.ok(Math.abs(LV.velocityGain('snare', 64) - Math.pow(64 / 127, 1.6)) < 1e-12);
  assert.ok(LV.velocityGain('kick', 64) > LV.velocityGain('snare', 64), 'no mesmo velocity o bumbo rende mais ganho');
  assert.equal(LV.velocityGain('kick', 0), LV.velocityGain('kick', 1), 'velocity é limitada a 1..127');
});

/* ----------------------------- tracker de acorde ------------------------ */
test('createChordTracker: estabiliza após 3 leituras e limpa sem acorde', () => {
  const t = LV.createChordTracker({ need: 3, clearAfter: 2 });
  const C = { root: 0, q: '' }, G = { root: 7, q: '' };
  assert.equal(t.push(C), null); assert.equal(t.push(C), null);
  assert.deepEqual(t.push(C), C, 'na terceira leitura igual o acorde entra');
  assert.deepEqual(t.push(G), C, 'uma leitura diferente não troca na hora');
  t.push(G); assert.deepEqual(t.push(G), G, 'três leituras do novo acorde trocam');
  assert.deepEqual(t.push(null), G, 'uma leitura vazia não apaga');
  assert.equal(t.push(null), null, 'duas vazias seguidas apagam');
  assert.equal(t.current(), null);
});

/* ------------------------------ rolagem -------------------------------- */
test('cifra: a rolagem usa a conta do Palco (linha = compassos de 4 tempos)', () => {
  assert.equal(LV.chartSecondsPerLine(120, 4), 8, '120 BPM, 4 compassos por linha = 8 s por linha');
  assert.equal(LV.chartSecondsPerLine(60, 2), 8);
  assert.equal(LV.chartSecondsPerLine(0, 4), 0, 'sem BPM não rola');
  assert.equal(LV.chartProgress(16, 120, 4, 4), 0.5, 'metade do tempo = metade da cifra');
  assert.equal(LV.chartProgress(9999, 120, 4, 4), 1, 'trava no fim');
  assert.equal(LV.chartProgress(10, 0, 4, 4), 0);
});

/* ------------------------------ ligações ------------------------------- */
test('página ao-vivo.html liga os motores certos e não promete voz ao vivo', () => {
  const html = read('ao-vivo.html');
  for (const src of ['aps-live.js', 'aps-fx-core.js', 'aps-drum-kit-map.js', 'aps-ao-vivo.js']) assert.ok(html.includes(src), 'a página carrega ' + src);
  for (const id of ['id="liveRoot"', 'id="goIn"', 'id="preset"', 'id="fxList"', 'id="pads"', 'id="loadKit"', 'id="chBig"', 'id="chartView"', 'id="playChart"']) assert.ok(html.includes(id), 'a página tem ' + id);
  assert.ok(!/autopitch/i.test(html), 'voz/AutoPitch ao vivo ficou para a próxima etapa, sem botão morto');
  assert.match(html, /Use fone de ouvido/, 'a página avisa do retorno no viva-voz');
});

test('aps-ao-vivo.js usa os motores existentes (nada de motor paralelo)', () => {
  const js = read('aps-ao-vivo.js');
  assert.match(js, /APSFxCore\.buildChain|Fx\.buildChain/, 'a cadeia é a do canal da DAW');
  assert.match(js, /buildMap/, 'os pads usam o mapa de kits');
  assert.match(js, /KM\.choose|APSDrumKitMap/, 'a escolha do sample é a do kit map');
  assert.match(js, /latencyHint: 'interactive'/, 'o contexto pede a menor latência ao navegador');
  assert.match(js, /L\.mic\(\)/, 'o microfone é o do APSLive (sem processamento)');
  assert.match(js, /chromaFromAnalyser/, 'o acorde vem do cromagrama do APSLive');
  assert.match(js, /transposeText/, 'a transposição é a do APSLive');
});

test('entrada: a tela inicial leva ao Modo Ao Vivo', () => {
  const idx = read('index.html');
  assert.ok((idx.match(/href="\.\/ao-vivo\.html"/g) || []).length >= 2, 'cartão na grade + link em Ensaio/palco');
  assert.match(idx, /<strong>Modo Ao Vivo<\/strong>/);
});

test('SW 4.0.39 registra a página e o módulo do Modo Ao Vivo', () => {
  const sw = read('sw.js');
  assert.ok(/const CACHE='aps-shell-4\.0\.39'/.test(sw), 'CACHE do shell é aps-shell-4.0.39 nesta frente');
  assert.ok(sw.includes("'ao-vivo.html'"), 'SW guarda a página');
  assert.ok(sw.includes("'aps-ao-vivo.js'"), 'SW guarda o módulo');
});
