// Testes do rack de efeitos APS (aps-fx-core.js) e do AutoPitch (aps-autopitch.js).
// Roda em Node com um Web Audio simulado: constrói TODOS os efeitos e cadeias.
import { createRequire } from 'node:module';
import assert from 'node:assert';
const require = createRequire(import.meta.url);
const Fx = require('../aps-fx-core.js');
const AP = require('../aps-autopitch.js');

// ---------------------------------------------------------- mock Web Audio
function param(v = 0) { return { value: v, setValueAtTime() {}, setTargetAtTime() {}, linearRampToValueAtTime() {}, setValueCurveAtTime() {} }; }
class MockNode {
  constructor(kind) { this.kind = kind; this.connections = []; }
  connect(d) { this.connections.push(d); return d; }
  disconnect() { this.connections = []; }
  start() {} stop() {}
}
function mockAudio() {
  const sr = 44100;
  const audio = { sampleRate: sr, currentTime: 0, destination: new MockNode('dest') };
  const simple = (kind, props) => () => Object.assign(new MockNode(kind), props || {});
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
  audio.createScriptProcessor = () => { const n = new MockNode('script'); n.onaudioprocess = null; return n; };
  audio.createBuffer = (ch, len, rate) => ({ numberOfChannels: ch, length: len, sampleRate: rate, duration: len / rate, getChannelData: () => new Float32Array(len) });
  return audio;
}

// ---------------------------------------------------------- catálogo
assert.equal(Fx.entryCount(), 99, 'catálogo precisa ter 99 entradas (com repetições entre categorias)');
assert.equal(Fx.EFFECTS.length, 76, 'efeitos únicos');
const expectedCounts = { favorites: 1, recommended: 14, oneknobs: 8, polish: 3, amps: 4, pitch: 3, compressor: 9, limiter: 4, rhythmic: 2, eq: 7, delay: 4, modulation: 12, distortion: 11, saturation: 5, reverb: 7, utility: 4, legacy: 1 };
for (const [id, name] of Fx.CATEGORIES) {
  const n = id === 'favorites' ? Fx.categoryEffects('favorites', ['gain']).length : Fx.categoryEffects(id).length;
  assert.equal(n, expectedCounts[id], `categoria ${id} (${name}) deveria ter ${expectedCounts[id]} itens, tem ${n}`);
}
console.log('✓ catálogo: 99 entradas nas 17 categorias, contagens por categoria conferem');

// ---------------------------------------------------------- DSP: todos os efeitos constroem
const audio = mockAudio();
for (const fx of Fx.EFFECTS) {
  const rack = { bypass: false, items: [Fx.makeItem(fx.id)] };
  const chain = Fx.buildChain(audio, rack);
  assert.equal(chain.handles.length, 1, `efeito ${fx.id} não construiu`);
  assert.ok(chain.input && chain.output, `efeito ${fx.id} sem input/output`);
  for (const p of fx.params) { // mexe em cada parâmetro
    const v = p.type === 'select' ? p.options[p.options.length - 1].v : (p.min + p.max) / 2;
    chain.setParam(rack.items[0].uid, p.k, v);
  }
  chain.dispose();
}
console.log('✓ DSP: os 76 efeitos constroem e respondem a todos os parâmetros');

// cadeia completa com tudo de uma vez + bypass + item desligado
const all = { bypass: false, items: Fx.EFFECTS.map(f => Fx.makeItem(f.id)) };
const big = Fx.buildChain(mockAudio(), all);
assert.equal(big.handles.length, 76, 'cadeia completa deveria ter 76 efeitos ativos');
const bypassed = Fx.buildChain(mockAudio(), { bypass: true, items: all.items });
assert.equal(bypassed.handles.length, 0, 'bypass do rack deve esvaziar a cadeia');
console.log('✓ cadeia completa (76 efeitos) constrói; bypass do rack funciona');

// ---------------------------------------------------------- sanitização
const dirty = Fx.sanitizeRack({ bypass: 1, items: [{ fx: 'gain', params: { gain: 999 } }, { fx: 'nao-existe' }, { fx: 'studio-reverb', on: false, params: { mix: -50 } }] });
assert.equal(dirty.items.length, 2);
assert.equal(dirty.items[0].params.gain, 24, 'gain deve ser limitado a 24 dB');
assert.equal(dirty.items[1].params.mix, 0, 'mix deve ser limitado a 0');
assert.equal(dirty.items[1].on, false);
console.log('✓ sanitização limita parâmetros e descarta efeitos desconhecidos');

// ---------------------------------------------------------- prompt
const g = Fx.generateFromPrompt('voz quente com reverb de sala e um pouco de delay');
const ids = g.rack.items.map(i => i.fx);
assert.ok(ids.includes('toasty') && ids.includes('room') && ids.includes('d-delay-plus'), 'prompt do exemplo do dono: ' + ids.join(','));
assert.ok(!ids.includes('studio-reverb'), '"reverb de sala" não deve virar Studio Reverb');
const g2 = Fx.generateFromPrompt('guitarra com amplificador, distorção pesada de metal e chorus');
assert.ok(g2.rack.items.some(i => i.fx === 'guitar-amp') && g2.rack.items.some(i => i.fx === 'house-of-metal') && g2.rack.items.some(i => i.fx === 'st-chorus'));
const r1 = Fx.refineFromPrompt('mais reverb e menos delay', g.rack);
assert.ok(r1.rack.items.some(i => i.fx === 'studio-reverb'), 'refinar "mais reverb" adiciona reverb');
const r2 = Fx.refineFromPrompt('tira o delay', g.rack);
assert.ok(!r2.rack.items.some(i => i.fx === 'd-delay-plus'), 'refinar "tira o delay" remove');
const vazio = Fx.generateFromPrompt('banana com farinha');
assert.equal(vazio.empty, true, 'prompt sem termos deve vir vazio');
console.log('✓ prompt: gerar/refinar por regras PT-BR funcionando (3 cenários + vazio)');

// ---------------------------------------------------------- detector de tom
function melody(freqs, sr, noteLen = 0.7, gap = 0.12) {
  const buf = new Float32Array(Math.ceil(sr * (noteLen + gap) * freqs.length));
  freqs.forEach((f, i) => { const st = Math.floor(i * (noteLen + gap) * sr); for (let j = 0; j < sr * noteLen; j++) { const t = j / sr; buf[st + j] += (Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(4 * Math.PI * f * t)) * Math.min(1, t / 0.02) * Math.exp(-t * 1.2) * 0.4; } });
  return buf;
}
const sr = 22050;
const cases = [
  ['C maior', [261.63, 329.63, 392, 440, 493.88, 392, 329.63, 261.63], 0, 'major'],
  ['A menor', [220, 261.63, 329.63, 349.23, 329.63, 293.66, 246.94, 220], 9, 'minor'],
  ['G maior', [392, 493.88, 587.33, 783.99, 587.33, 493.88, 440, 392], 7, 'major'],
  ['D maior', [293.66, 369.99, 440, 493.88, 440, 369.99, 293.66, 293.66], 2, 'major'],
  ['E menor', [329.63, 392, 493.88, 587.33, 493.88, 440, 392, 329.63], 4, 'minor']
];
for (const [name, freqs, root, mode] of cases) {
  const k = Fx.detectKeyFromSamples(melody(freqs, sr), sr);
  assert.ok(k, name + ': sem detecção');
  assert.equal(k.root, root, `${name}: raiz ${k.rootName}, esperada ${Fx.NOTE_NAMES[root]}`);
  assert.equal(k.mode, mode, `${name}: modo ${k.mode}, esperado ${mode}`);
}
console.log('✓ detector de tom (AutoDetect Key): 5/5 melodias sintéticas corretas');

// ---------------------------------------------------------- AutoPitch
assert.deepEqual(AP.CONFIG.categories.map(c => c.name), ['Forró', 'Xote', 'Sertanejo', 'Rock', 'Jazz', 'R&B & Soul', 'Funk', 'Latin']);
for (const cat of AP.CONFIG.categories) {
  const keys = Object.keys(cat.presets);
  assert.ok(keys.length >= 4, `estilo ${cat.name} precisa de presets variados`);
  for (const [pk, p] of Object.entries(cat.presets)) {
    assert.ok(p.name && Number.isFinite(p.intensity) && Array.isArray(p.harmonies), `${cat.name}/${pk} malformado`);
  }
}
// todo estilo tem pelo menos um preset de coral ou harmonia e um solo
for (const cat of AP.CONFIG.categories) {
  const ps = Object.values(cat.presets);
  assert.ok(ps.some(p => p.harmonies.length >= 3), `${cat.name} sem preset de coral/harmonia cheia`);
  assert.ok(ps.some(p => p.harmonies.length === 0), `${cat.name} sem preset solo`);
}
const st = AP.sanitize({ on: true, cat: 'sertanejo', preset: 'dueto', intensity: 'heavy', scale: 'major', key: 7 });
assert.equal(st.preset, 'dueto');
const wp = AP.workletParams(st);
assert.equal(wp.scale, 'major'); assert.equal(wp.key, 7); assert.equal(wp.harmonies.length, 1); assert.equal(wp.harmonies[0].steps, 2);
const chip = AP.workletParams(AP.sanitize({ on: true, cat: 'forro', preset: 'chip' }));
assert.equal(chip.shift, 12, 'Chip deve deslocar +12 semitons');
const coral = AP.workletParams(AP.sanitize({ on: true, cat: 'rb-soul', preset: 'coral' }));
assert.equal(coral.harmonies.length, 4, 'Coral Gospel deve ter 4 vozes de harmonia');
console.log('✓ AutoPitch: 8 estilos, presets por estilo, sanitize e parâmetros do worklet conferem');

console.log('\nTODOS OS TESTES DO RACK/AUTOPITCH PASSARAM');
