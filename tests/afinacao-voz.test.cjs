// Afinação de voz dentro da harmonia (frente de 29/12/2026, pedido do dono):
// o AutoPitch rápido continua; a Afinação de voz usa o motor elástico com
// alvos tirados do ACORDE de cada momento (opt.chords no pitchPlan), o
// editor com a curva original em cima e os pontos para puxar à mão.
// Testes: chordTarget com acordes conhecidos; pitchPlan com trilhas
// sintéticas (com/sem harmonia, trecho sem acorde cai para a escala, edição
// manual manda); render TD-PSOLA de ponta a ponta SEM deslocar no tempo e
// pousando na nota do acorde; funções puras do módulo novo; estáticos.
// Rodar com: node tests/afinacao-voz.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const C = require(path.join(root, 'aps-elastic-core.js'));
const AV = require(path.join(root, 'aps-afinacao-voz.js'));
const dawHtml = fs.readFileSync(path.join(root, 'daw.html'), 'utf8');
const swJs = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
const tuneUi = fs.readFileSync(path.join(root, 'aps-elastic-tune-ui.js'), 'utf8');

const HOP = 0.01;
function trackOf(segments) {
  // segments: [{sec, freq}] freq 0 = silêncio
  const frames = [];
  for (const s of segments) { const n = Math.round(s.sec / HOP); for (let i = 0; i < n; i++) frames.push(s.freq); }
  return { f0: Float32Array.from(frames), hopSec: HOP };
}
// voz: 1 s de Fá3 (53), pausa, 1 s de Ré4 (62)
const voiceTrack = () => trackOf([{ sec: 1, freq: 174.61 }, { sec: 0.2, freq: 0 }, { sec: 1, freq: 293.66 }]);

test('chordTarget: nota fora do acorde vai para a nota do acorde mais próxima', () => {
  const C7 = [0, 4, 7]; // Dó maior
  assert.equal(C.chordTarget(60, C7), 60, 'nota do acorde fica');
  assert.equal(C.chordTarget(65, C7), 64, 'Fá4 -> Mi4 (1 semitom)');
  assert.equal(C.chordTarget(69, C7), 67, 'Lá4 -> Sol4 (2) em vez de Dó5 (3)');
  assert.equal(C.chordTarget(53, C7), 52, 'Fá3 -> Mi3');
  assert.equal(C.chordTarget(62, C7), 60, 'Ré4: empate Dó4/Mi4 -> fica o mais grave (determinístico)');
  assert.equal(C.chordTarget(62.4, C7), 64, 'Ré4 + 40 cents já está mais perto do Mi4');
  assert.equal(C.chordTarget(57.3, []), 57, 'sem acorde: arredonda');
  assert.equal(C.chordTarget(62, [9, 0, 4]), 60, 'Lá menor [9,0,4]: Ré4 -> Dó4 no empate');
});

test('pitchPlan SEM harmonia: alvo é a nota da escala (comportamento de hoje)', () => {
  const tr = voiceTrack(), an = C.analyzeNotes(tr);
  assert.equal(an.notes.length, 2);
  const plan = C.pitchPlan(tr, an, { key: 0, scale: 'maior', amount: 100 });
  assert.equal(Math.round(plan.notes[0].target), 53, 'Fá está na escala de Dó maior: fica');
  assert.equal(Math.round(plan.notes[1].target), 62, 'Ré está na escala: fica');
  assert.equal(plan.notes[0].harm, false);
});

test('pitchPlan COM harmonia: alvo é a nota do acorde daquele momento', () => {
  const tr = voiceTrack(), an = C.analyzeNotes(tr);
  const chords = [{ t0: 0, t1: 2.2, pcs: [0, 4, 7], name: 'C' }];
  const plan = C.pitchPlan(tr, an, { key: 0, scale: 'maior', amount: 100, chords });
  assert.equal(plan.notes[0].target, 52, 'Fá3 sobre Dó maior -> Mi3 (nota do acorde)');
  assert.equal(plan.notes[0].harm, true);
  assert.equal(plan.notes[0].chord, 'C');
  assert.equal(plan.notes[1].target, 60, 'Ré4 sobre Dó maior -> Dó4');
  assert.equal(plan.notes[1].harm, true);
  // a curva resultante no miolo da nota 1 tem de estar no alvo (sem vibrato/desvio no sintético)
  const mid = Math.floor((an.notes[0].start + an.notes[0].end) / 2);
  assert.ok(Math.abs(plan.outMidi[mid] - 52) < 0.05, 'outMidi no miolo da nota = alvo do acorde');
});

test('pitchPlan: trecho SEM acorde cai para a escala; edição manual vence a harmonia', () => {
  const tr = voiceTrack(), an = C.analyzeNotes(tr);
  const chords = [{ t0: 1.2, t1: 2.2, pcs: [0, 4, 7], name: 'C' }]; // só a 2ª nota está coberta
  const plan = C.pitchPlan(tr, an, { key: 0, scale: 'maior', amount: 100, chords });
  assert.equal(plan.notes[0].harm, false, 'nota fora da linha de acordes: sem harmonia');
  assert.equal(Math.round(plan.notes[0].target), 53, 'e o alvo volta a ser o da escala');
  assert.equal(plan.notes[1].harm, true);
  const edits = {}; edits[an.notes[1].id] = { target: 57 };
  const plan2 = C.pitchPlan(tr, an, { key: 0, scale: 'maior', amount: 100, chords, edits });
  assert.equal(plan2.notes[1].target, 57, 'puxar à mão manda no alvo');
  assert.equal(plan2.notes[1].manual, true);
});

test('render (motor elástico): afina para a nota do acorde SEM deslocar no tempo', async () => {
  const E = require(path.join(root, 'aps-elastic-engine.js'));
  const sr = 22050, dur = 1.2, N = Math.floor(sr * dur);
  const ch = new Float32Array(N); let ph = 0;
  for (let i = 0; i < N; i++) { ph += 2 * Math.PI * 174.61 / sr; ch[i] = 0.5 * Math.sin(ph) + 0.25 * Math.sin(2 * ph) + 0.12 * Math.sin(3 * ph); }
  const track = { f0: new Float32Array(Math.floor(dur / HOP)).fill(174.61), hopSec: HOP };
  const base = { channels: [ch.slice()], sampleRate: sr, track };
  const medianF0 = async buf => {
    const x16 = C.resample(buf, sr, 16000);
    const t = C.mpmTrack(x16, 16000, { rate: 16000 });
    const vs = []; for (let i = Math.floor(t.f0.length * 0.3); i < t.f0.length * 0.7; i++) if (t.f0[i] > 0) vs.push(t.f0[i]);
    vs.sort((a, b) => a - b); return vs[vs.length >> 1];
  };
  const com = await E.handle('tune', { ...base, channels: [ch.slice()], options: { key: 0, scale: 'maior', amount: 100, chords: [{ t0: 0, t1: dur, pcs: [0, 4, 7], name: 'C' }] } }, () => {});
  assert.equal(com.channels[0].length, N, 'o render tem EXATAMENTE o mesmo comprimento (nada anda no tempo)');
  const fCom = await medianF0(com.channels[0]);
  assert.ok(Math.abs(fCom - 164.81) / 164.81 < 0.035, `com harmonia a voz pousa no Mi3 do acorde (medido ${fCom && fCom.toFixed(1)} Hz)`);
  const sem = await E.handle('tune', { ...base, channels: [ch.slice()], options: { key: 0, scale: 'maior', amount: 100 } }, () => {});
  assert.equal(sem.channels[0].length, N);
  const fSem = await medianF0(sem.channels[0]);
  assert.ok(Math.abs(fSem - 174.61) / 174.61 < 0.035, `sem harmonia fica no Fá3 da escala (medido ${fSem && fSem.toFixed(1)} Hz)`);
});

test('segmentsFromChords: converte a cifra automática em segmentos com classes do acorde', () => {
  const segs = AV.segmentsFromChords([
    { start: 0, end: 2, root: 0, q: '' },
    { start: 2, end: 3, root: -1, q: '' },
    { start: 3, end: 5, root: 9, q: 'm' },
    { start: 5, end: 6, root: 7, q: '7' }
  ]);
  assert.equal(segs.length, 3, 'trecho N.C. fica de fora');
  assert.deepEqual(segs[0].pcs, [0, 4, 7]); assert.equal(segs[0].name, 'C');
  assert.deepEqual(segs[1].pcs, [0, 4, 9]); assert.equal(segs[1].name, 'Am');
  assert.deepEqual(segs[2].pcs, [2, 5, 7, 11]); assert.equal(segs[2].name, 'G7');
});

test('shiftSegments: desloca sessão->voz e recorta na duração', () => {
  const out = AV.shiftSegments([{ t0: 0.5, t1: 2.5, pcs: [0, 4, 7], name: 'C' }, { t0: 3.5, t1: 4.5, pcs: [7, 11, 2], name: 'G' }], -1, 3);
  assert.equal(out.length, 2);
  assert.equal(out[0].t0, 0); assert.equal(out[0].t1, 1.5);
  assert.equal(out[1].t0, 2.5); assert.equal(out[1].t1, 3, 'o segundo é recortado no fim da janela');
  assert.equal(AV.shiftSegments([{ t0: 5, t1: 6, pcs: [0, 4, 7], name: 'C' }], -1, 3).length, 0, 'quem fica todo fora some');
});

test('pickHarmonyTracks: fora a voz, mudas, fora do solo e placeholders preguiçosos', () => {
  const buf = n => ({ length: n, duration: n / 44100 });
  const tracks = [
    { id: 'voz', buf: buf(44100) },
    { id: 'guia', buf: buf(44100) },
    { id: 'muda', buf: buf(44100), mute: true },
    { id: 'lazy', buf: buf(1), apsLazyPiece: { blob: {} }, apsLazyLoaded: false },
    { id: 'solo', buf: buf(44100), solo: true }
  ];
  const pick = AV.pickHarmonyTracks(tracks, 'voz');
  assert.deepEqual(pick.use.map(t => t.id), ['solo'], 'com solo ativo, só o solo entra');
  const pick2 = AV.pickHarmonyTracks(tracks.map(t => ({ ...t, solo: false })), 'voz');
  assert.deepEqual(pick2.use.map(t => t.id), ['guia', 'solo']);
  assert.equal(pick2.skipped.length, 2, 'muda e preguiçosa ficam de fora, com motivo');
});

test('estático: DAW liga o painel, o botão no canal e o SW entrega tudo (4.0.37)', () => {
  assert.ok(dawHtml.includes('id="apsAfinacaoPanel"'), 'painel do editor existe na DAW');
  assert.ok(dawHtml.includes('APSAfinacaoVoz.mountButton'), 'o canal da pista chama o botão da Afinação de voz');
  assert.ok(dawHtml.includes('aps-afinacao-voz.js?v=1'), 'a DAW carrega o módulo novo');
  assert.ok(dawHtml.includes('APSAutoPitch.mount'), 'o AutoPitch rápido continua montado no canal');
  assert.ok(swJs.includes("'aps-afinacao-voz.js'"), 'SW precacheia o módulo novo');
  assert.ok(/const CACHE='aps-shell-4\.0\.39'/.test(swJs), 'CACHE do shell é aps-shell-4.0.39 nesta frente');
});

test('estático: o editor conhece harmonia e a faixa do original', () => {
  assert.ok(tuneUi.includes('getChords'), 'o editor pede a linha de acordes ao adaptador');
  assert.ok(tuneUi.includes('originalOnTop'), 'o editor desenha a faixa do original quando o adaptador pede');
  assert.ok(tuneUi.includes('n.harm'), 'o editor marca as notas com alvo da harmonia');
});
