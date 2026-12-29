import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildEnvelope, syncFromEnvelopes, externalTimeAt, describeOffset,
  clampTrim, presetGains, buildExportPlan, pickRecorderMime,
  outputSize, formatTime, formatSeconds, ENVELOPE_HZ,
} from '../aps-video-editor-core.js';

/* ---------- sinal sintético determinístico ---------- */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
/* "Música" sintética: rajadas de ruído com decaimento em tempos pseudoaleatórios
 * (ataques claros, como uma gravação de ensaio) sobre silêncio. */
function makeTrack(seconds, sampleRate, seed) {
  const rand = mulberry32(seed);
  const pcm = new Float32Array(Math.round(seconds * sampleRate));
  let t = 0.4;
  while (t < seconds - 0.6) {
    const start = Math.floor(t * sampleRate);
    const len = Math.floor(0.09 * sampleRate);
    const amp = 0.4 + rand() * 0.5;
    for (let i = 0; i < len && start + i < pcm.length; i++) {
      pcm[start + i] += (rand() * 2 - 1) * amp * Math.exp(-i / (0.02 * sampleRate));
    }
    t += 0.55 + rand() * 1.3;
  }
  return pcm;
}
const SR = 16000;
function shift(pcm, delaySeconds, totalSeconds) {
  const out = new Float32Array(Math.round(totalSeconds * SR));
  const off = Math.round(delaySeconds * SR);
  for (let i = 0; i < pcm.length; i++) {
    const j = i + off;
    if (j >= 0 && j < out.length) out[j] = pcm[i];
  }
  return out;
}
const env = pcm => buildEnvelope([pcm], SR, ENVELOPE_HZ);

test('envelope: 200 Hz, RMS bate com o cálculo manual', () => {
  const pcm = new Float32Array(SR); // 1 s
  pcm.fill(0.5);
  const e = buildEnvelope([pcm], SR);
  assert.equal(e.length, 200);
  assert.ok(Math.abs(e[0] - 0.5) < 1e-6);
  assert.ok(Math.abs(e[199] - 0.5) < 1e-6);
  const sil = buildEnvelope([new Float32Array(SR)], SR);
  assert.ok([...sil].every(v => v === 0));
});

test('sync: áudio novo atrasado de 2,40 s → deslocamento ≈ −2,40 s', () => {
  const ref = makeTrack(30, SR, 42);
  const ext = shift(ref, 2.4, 34);
  const r = syncFromEnvelopes(env(ref), env(ext));
  assert.equal(r.ok, true, r.message);
  assert.ok(Math.abs(r.offsetSeconds - -2.4) <= 0.03, 'offset=' + r.offsetSeconds);
});

test('sync: áudio novo é um trecho que começa aos 5 s da referência → ≈ +5 s', () => {
  const ref = makeTrack(30, SR, 7);
  const ext = ref.slice(5 * SR, 25 * SR);
  const r = syncFromEnvelopes(env(ref), env(ext));
  assert.equal(r.ok, true, r.message);
  assert.ok(Math.abs(r.offsetSeconds - 5) <= 0.03, 'offset=' + r.offsetSeconds);
});

test('sync: desalinhamento grosseiro (trecho começa aos 47 s) é encontrado na busca ampla', () => {
  const ref = makeTrack(80, SR, 99);
  const ext = ref.slice(47 * SR, 67 * SR);
  const r = syncFromEnvelopes(env(ref), env(ext));
  assert.equal(r.ok, true, r.message);
  assert.ok(Math.abs(r.offsetSeconds - 47) <= 0.05, 'offset=' + r.offsetSeconds);
});

test('sync: áudios diferentes não são aceitos (sem chute silencioso)', () => {
  const a = makeTrack(30, SR, 1);
  const b = makeTrack(30, SR, 2);
  const r = syncFromEnvelopes(env(a), env(b));
  assert.equal(r.ok, false);
  assert.ok(r.message.length > 10);
});

test('externalTimeAt segue a convenção do motor (videoTime = offset + ext/rate)', () => {
  assert.equal(externalTimeAt(10, 2, 1), 8);
  assert.equal(externalTimeAt(2, 2, 1), 0);
  assert.ok(Math.abs(externalTimeAt(10, 0, 1.002) - 10.02) < 1e-9);
});

test('describeOffset fala a língua da pessoa', () => {
  assert.match(describeOffset(0.001), /já começa junto/);
  assert.match(describeOffset(2.35), /entra .* depois/);
  assert.match(describeOffset(-2.35), /adiantado/);
});

test('clampTrim mantém o corte dentro do vídeo e com trecho mínimo', () => {
  assert.deepEqual(clampTrim(60, 10, 40), { start: 10, end: 40, duration: 30 });
  assert.deepEqual(clampTrim(60, -5, 999), { start: 0, end: 60, duration: 60 });
  const t = clampTrim(60, 59.9, 60);
  assert.ok(t.duration >= 0.5 - 1e-9 && t.end <= 60);
  assert.deepEqual(clampTrim(60, 20, undefined), { start: 20, end: 60, duration: 40 });
});

test('presetGains: substituir zera o original; fundo deixa o original baixinho', () => {
  assert.deepEqual(presetGains('substituir'), { novo: 1, original: 0 });
  assert.deepEqual(presetGains('fundo'), { novo: 1, original: 0.25 });
  assert.deepEqual(presetGains('misturar'), { novo: 0.9, original: 0.5 });
});

test('plano de exportação: áudio atrasado gera silêncio inicial medido, sem inventar áudio', () => {
  // offset +3 → o áudio novo entra 3 s depois do início do vídeo.
  const p = buildExportPlan({ videoDuration: 60, audioDuration: 50, offsetSeconds: 3, trimStart: 0, trimEnd: 60, volNovo: 1, volOriginal: 0 });
  assert.equal(p.outDuration, 60);
  assert.ok(Math.abs(p.audioDelay - 3) < 1e-9);
  assert.equal(p.audioFrom, 0);
  assert.ok(Math.abs(p.audioAvailable - 50) < 1e-9);
  assert.ok(Math.abs(p.tailSilence - 7) < 1e-9);
  assert.equal(p.warnings.length, 2);
});

test('plano de exportação: corte no meio + áudio adiantado começa no ponto certo da música', () => {
  // offset −5 → aos 10 s de vídeo estamos aos 15 s do áudio.
  const p = buildExportPlan({ videoDuration: 90, audioDuration: 120, offsetSeconds: -5, trimStart: 10, trimEnd: 40, volNovo: 0.9, volOriginal: 0.5 });
  assert.equal(p.outDuration, 30);
  assert.equal(p.audioDelay, 0);
  assert.equal(p.audioFrom, 15);
  assert.ok(Math.abs(p.audioAvailable - 30) < 1e-9);
  assert.equal(p.tailSilence, 0);
  assert.deepEqual(p.gains, { novo: 0.9, original: 0.5 });
  assert.equal(p.warnings.length, 0);
});

test('plano de exportação: volumes zerados avisam que o vídeo sairia mudo', () => {
  const p = buildExportPlan({ videoDuration: 30, audioDuration: 30, volNovo: 0, volOriginal: 0 });
  assert.ok(p.warnings.some(w => /mudo/.test(w)));
});

test('pickRecorderMime prefere MP4 e cai para WebM com honestidade', () => {
  const soWebm = m => m.startsWith('video/webm');
  assert.equal(pickRecorderMime(soWebm).ext, 'webm');
  assert.equal(pickRecorderMime(soWebm).formatLabel, 'WebM');
  const tudo = () => true;
  assert.equal(pickRecorderMime(tudo).ext, 'mp4');
  assert.equal(pickRecorderMime(() => false), null);
  assert.equal(pickRecorderMime(null), null);
});

test('outputSize limita o lado maior e mantém números pares', () => {
  assert.deepEqual(outputSize(3840, 2160), { width: 1920, height: 1080 });
  assert.deepEqual(outputSize(720, 1280), { width: 720, height: 1280 });
  const s = outputSize(1919, 1079);
  assert.equal(s.width % 2, 0);
  assert.equal(s.height % 2, 0);
});

test('formatTime e formatSeconds em pt-BR', () => {
  assert.equal(formatTime(65), '1:05');
  assert.equal(formatTime(9), '0:09');
  assert.equal(formatSeconds(2.35), '2,35 s');
  assert.equal(formatSeconds(75), '1:15');
});

test('página do editor e registros: arquivos novos entram no SW 4.0.31', () => {
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.ok(sw.includes("const CACHE='aps-shell-4.0.31'"), 'cache novo');
  for (const f of ['editor-video.html', 'aps-video-editor.js', 'aps-video-editor-core.js']) {
    assert.ok(sw.includes("'" + f + "'"), 'SW serve ' + f);
  }
  const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(index.includes('editor-video.html'), 'index liga o editor');
  const daw = readFileSync(new URL('../daw.html', import.meta.url), 'utf8');
  assert.ok(daw.includes('editor-video.html'), 'ACESSO RÁPIDO da DAW liga o editor');
});
