// Teste do defeito "aperto o AutoPitch e a frase repete várias vezes"
// (relato do dono em teste ao vivo, 29/12/2026). Causa: no processador
// aps-autopitch-worklet.js, a escrita no anel era DIRETA —
//   this.bufL[this.wpos] = inL[i]
// com wpos crescendo sem módulo. Ao passar de bufSize (32768 amostras,
// ~0,68 s), a escrita fora do Float32Array é descartada EM SILÊNCIO pelo
// JavaScript: o anel congelava com os primeiros ~0,68 s de áudio e a
// leitura (que usa módulo) ficava repetindo esse trecho para sempre —
// a frase repetia sem parar, só com o AutoPitch ligado. A leitura
// (readBuf) e a análise já usavam módulo; só a escrita não.
// Correção: escrever em this.wpos % this.bufSize.
// Rodar com: node tests/autopitch-worklet.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const workletSrc = fs.readFileSync(path.join(root, 'aps-autopitch-worklet.js'), 'utf8');
const dawHtml = fs.readFileSync(path.join(root, 'daw.html'), 'utf8');
const swJs = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');

// Carrega o processador real com stubs mínimos de AudioWorklet.
function loadProcessor() {
  let Cls = null;
  const sandbox = {
    sampleRate: 48000,
    AudioWorkletProcessor: class { constructor() { this.port = { onmessage: null }; } },
    registerProcessor: (name, cls) => { Cls = cls; },
  };
  const vm = require('node:vm');
  vm.runInNewContext(workletSrc, sandbox, { filename: 'aps-autopitch-worklet.js' });
  assert.ok(Cls, 'registerProcessor deve capturar a classe do processador');
  return Cls;
}
const APSAutoPitch = require(path.join(root, 'aps-autopitch.js'));

function makeProc(preset, intensity, detuneNote) {
  const Cls = loadProcessor();
  const st = APSAutoPitch.sanitize({ on: true, cat: 'sertanejo', preset: preset || 'soloNatural', intensity: intensity || 'light', scale: 'chromatic', key: -1, custom: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], detected: null });
  return new Cls({ processorOptions: APSAutoPitch.workletParams(st) });
}
function run(proc, input) {
  const out = new Float32Array(input.length);
  const BLK = 128;
  for (let b = 0; b < input.length; b += BLK) {
    const len = Math.min(BLK, input.length - b);
    const seg = Float32Array.from(input.subarray(b, b + len));
    const o = [new Float32Array(len), new Float32Array(len)];
    proc.process([[seg, seg]], [o]);
    out.set(o[0], b);
  }
  return out;
}
function toneSeq(freqs, secPer, detuneCents = 0) {
  const SR = 48000, N = Math.floor(SR * secPer * freqs.length);
  const input = new Float32Array(N);
  const det = Math.pow(2, detuneCents / 1200);
  let ph = 0;
  for (let n = 0; n < N; n++) {
    const f = freqs[Math.min(freqs.length - 1, Math.floor(n / SR / secPer))] * det;
    ph += 2 * Math.PI * f / SR;
    input[n] = 0.55 * Math.sin(ph) + 0.25 * Math.sin(2 * ph) + 0.12 * Math.sin(3 * ph);
  }
  return input;
}
function domFreq(x, SR = 48000) {
  let best = 0, bv = -Infinity;
  for (let lag = Math.floor(SR / 500); lag <= Math.floor(SR / 150); lag++) {
    let v = 0; for (let i = 0; i + lag < x.length; i += 2) v += x[i] * x[i + lag];
    if (v > bv) { bv = v; best = lag; }
  }
  return SR / best;
}

test('anel não congela: a escrita passa de bufSize e guarda o áudio recente', () => {
  const proc = makeProc();
  const SR = 48000, N = proc.bufSize + 4800; // 0,1 s além do anel
  const input = new Float32Array(N);
  for (let n = 0; n < N; n++) input[n] = Math.sin(n * 0.01) * 0.5;
  run(proc, input);
  assert.ok(proc.wpos > proc.bufSize, 'a simulação precisa passar de bufSize');
  // as últimas 2000 amostras escritas têm de estar no anel, na posição módulo
  for (let k = 0; k < 2000; k += 199) {
    const idx = proc.wpos - 1 - k;
    assert.ok(Math.abs(proc.bufL[idx % proc.bufSize] - input[idx]) < 1e-6,
      `anel[${idx % proc.bufSize}] deveria conter a amostra ${idx} da entrada`);
  }
});

test('frase NÃO repete: a saída acompanha a entrada depois de 0,68 s', () => {
  const freqs = [220, 246.94, 261.63, 293.66, 329.63, 349.23];
  const proc = makeProc();
  const out = run(proc, toneSeq(freqs, 0.4));
  const SR = 48000;
  // janelas tardias (bem depois do anel encher): a saída tem de estar na nota da entrada
  for (const s of [0.9, 1.5, 1.8, 2.1]) {
    const a = Math.floor(s * SR), w = Math.floor(0.3 * SR);
    const fIn = freqs[Math.min(freqs.length - 1, Math.floor(s / 0.4))];
    const fOut = domFreq(out.subarray(a, a + w));
    assert.ok(Math.abs(fOut - fIn) / fIn < 0.09,
      `janela ${s}s: saída ${fOut.toFixed(0)} Hz deveria acompanhar a entrada ${fIn.toFixed(0)} Hz (anel congelado repetiria 220/247 Hz)`);
  }
});

test('a correção continua funcionando: nota desafinada é puxada ao semitom', () => {
  const proc = makeProc('soloFirme', 'heaviest');
  const out = run(proc, toneSeq([130], 1.6, -40)); // 130 Hz desafinado -40 cents
  const SR = 48000;
  const fOut = domFreq(out.subarray(Math.floor(1.2 * SR), Math.floor(1.5 * SR)));
  const alvo = 130.81; // C3, semitom mais próximo acima
  assert.ok(Math.abs(fOut - alvo) < Math.abs(fOut - 130 * Math.pow(2, -40 / 1200)),
    `saída ${fOut.toFixed(1)} Hz deveria estar mais perto do alvo ${alvo} do que da entrada desafinada`);
});

test('estático: nenhuma escrita direta sem módulo no anel do worklet', () => {
  assert.ok(!/buf[LR]\[this\.wpos\]\s*=/.test(workletSrc),
    'escrita no anel tem de usar this.wpos % this.bufSize');
  assert.ok(/bufL\[wi\] = inL\[i\]/.test(workletSrc) && /bufR\[wi\] = inR\[i\]/.test(workletSrc),
    'a escrita da entrada deve ir para a posição módulo do anel');
});

test('estático: a DAW agenda cada fonte uma única vez (sem loop) no caminho do play', () => {
  const i = dawHtml.indexOf('function schedule(');
  assert.ok(i >= 0);
  const trecho = dawHtml.slice(i, i + 1400);
  assert.ok(trecho.includes('src.start(anchor,t.trimIn+local,remaining)'),
    'a fonte da pista deve ser agendada uma vez, com início e duração');
  assert.ok(!/\.loop\s*=\s*true/.test(trecho), 'schedule() não pode ligar loop na fonte');
});

test('estático: o shell entrega o AutoPitch atualizado (arquivos no precache e CACHE atual)', () => {
  assert.ok(swJs.includes("'aps-autopitch.js'"), 'aps-autopitch.js deve estar na lista do SW');
  assert.ok(swJs.includes("'aps-autopitch-worklet.js'"), 'aps-autopitch-worklet.js deve estar na lista do SW');
  assert.ok(/const CACHE='aps-shell-4\.0\.36'/.test(swJs), 'CACHE do shell deve ser aps-shell-4.0.36 nesta frente');
});
