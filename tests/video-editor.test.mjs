import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildEnvelope, syncFromEnvelopes, normalizeAlignment, externalTimeAt, describeOffset,
  clampTrim, presetGains, buildExportPlan, pickRecorderMime,
  outputSize, formatTime, formatSeconds, ENVELOPE_HZ,
  normalizeCuts, keptSegments, keptDuration, cutAt, clampSpeed, describeSpeed,
  videoToOutput, outputToVideo, stepFrame, frameIndexAt, formatTimePrecise,
  MIN_CUT_SECONDS, SPEED_MIN, SPEED_MAX,
  shouldTryExtraction, audioReadViaText, audioReadFailureMessage,
} from '../aps-video-editor-core.js';
import { buildExtractArgs, inputNameFor, extractAudioTrack, FFMPEG_CDN } from '../aps-video-extract.js';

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

test('página do editor e registros: arquivos novos entram no SW 4.0.35', () => {
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.ok(sw.includes("const CACHE='aps-shell-4.0.35'"), 'cache novo');
  for (const f of ['editor-video.html', 'aps-video-editor.js', 'aps-video-editor-core.js']) {
    assert.ok(sw.includes("'" + f + "'"), 'SW serve ' + f);
  }
  const index = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(index.includes('editor-video.html'), 'index liga o editor');
  const daw = readFileSync(new URL('../daw.html', import.meta.url), 'utf8');
  assert.ok(daw.includes('editor-video.html'), 'ACESSO RÁPIDO da DAW liga o editor');
});

/* ================= v2: cortes do meio ================= */

test('normalizeCuts prende ao intervalo, descarta inválidos e ordena', () => {
  assert.deepEqual(normalizeCuts([{ start: -5, end: 3 }, { start: 55, end: 99 }], 0, 60),
    [{ start: 0, end: 3 }, { start: 55, end: 60 }]);
  assert.deepEqual(normalizeCuts([{ start: 10, end: 10 }, { start: 20, end: 20.05 }, null, {}], 0, 60), []);
  assert.deepEqual(normalizeCuts([{ start: 30, end: 40 }, { start: 10, end: 20 }], 0, 60),
    [{ start: 10, end: 20 }, { start: 30, end: 40 }]);
  assert.deepEqual(normalizeCuts(null, 0, 60), []);
  assert.ok(MIN_CUT_SECONDS > 0);
});

test('normalizeCuts funde trechos sobrepostos e encostados', () => {
  assert.deepEqual(normalizeCuts([{ start: 10, end: 20 }, { start: 18, end: 32 }, { start: 30, end: 40 }], 0, 60),
    [{ start: 10, end: 40 }]);
  assert.deepEqual(normalizeCuts([{ start: 10, end: 20 }, { start: 20, end: 30 }], 0, 60),
    [{ start: 10, end: 30 }]);
  // quase encostados (buraco maior que o mínimo) continuam separados
  assert.deepEqual(normalizeCuts([{ start: 10, end: 20 }, { start: 25, end: 30 }], 0, 60),
    [{ start: 10, end: 20 }, { start: 25, end: 30 }]);
});

test('keptSegments devolve o complemento dos cortes dentro do trim', () => {
  const trim = { start: 10, end: 40, duration: 30 };
  const segs = keptSegments(trim, [{ start: 15, end: 20 }, { start: 30, end: 32 }]);
  assert.deepEqual(segs, [
    { start: 10, end: 15, duration: 5 },
    { start: 20, end: 30, duration: 10 },
    { start: 32, end: 40, duration: 8 },
  ]);
  assert.equal(keptDuration(trim, [{ start: 15, end: 20 }, { start: 30, end: 32 }]), 23);
  // corte colado no começo do trim
  assert.deepEqual(keptSegments({ start: 0, end: 60, duration: 60 }, [{ start: 0, end: 10 }]),
    [{ start: 10, end: 60, duration: 50 }]);
  // sem cortes: o trim inteiro
  assert.deepEqual(keptSegments(trim, []), [{ start: 10, end: 40, duration: 30 }]);
});

test('cutAt acha o trecho que contém o instante (fim fica de fora)', () => {
  const cuts = [{ start: 10, end: 20 }, { start: 30, end: 35 }];
  assert.deepEqual(cutAt(10, cuts), cuts[0]);
  assert.deepEqual(cutAt(19.99, cuts), cuts[0]);
  assert.equal(cutAt(20, cuts), null);
  assert.equal(cutAt(25, cuts), null);
  assert.deepEqual(cutAt(34, cuts), cuts[1]);
});

test('mapa vídeo→saída: dentro do corte não existe; fora, desconta o removido', () => {
  const trim = { start: 0, end: 60, duration: 60 };
  const cuts = [{ start: 20, end: 30 }];
  assert.equal(videoToOutput(0, trim, cuts), 0);
  assert.equal(videoToOutput(10, trim, cuts), 10);
  assert.equal(videoToOutput(25, trim, cuts), null);
  assert.equal(videoToOutput(35, trim, cuts), 25);
  assert.equal(videoToOutput(60, trim, cuts), 50);
  assert.equal(videoToOutput(-1, trim, cuts), null);
  assert.equal(videoToOutput(61, trim, cuts), null);
  // com trim deslocado e dois cortes
  const trim2 = { start: 10, end: 70, duration: 60 };
  const cuts2 = [{ start: 20, end: 25 }, { start: 40, end: 50 }];
  assert.equal(videoToOutput(10, trim2, cuts2), 0);
  assert.equal(videoToOutput(30, trim2, cuts2), 15);
  assert.equal(videoToOutput(60, trim2, cuts2), 35);
});

test('mapa saída→vídeo é o inverso e respeita os cortes', () => {
  const trim = { start: 0, end: 60, duration: 60 };
  const cuts = [{ start: 20, end: 30 }];
  assert.equal(outputToVideo(0, trim, cuts), 0);
  assert.equal(outputToVideo(10, trim, cuts), 10);
  assert.equal(outputToVideo(20, trim, cuts), 30); // o ponto onde o corte colapsa
  assert.equal(outputToVideo(25, trim, cuts), 35);
  assert.equal(outputToVideo(50, trim, cuts), 60);
  assert.equal(outputToVideo(999, trim, cuts), 60);
  for (const v of [0, 5, 19.9, 30, 44.4, 60]) {
    assert.ok(Math.abs(outputToVideo(videoToOutput(v, trim, cuts), trim, cuts) - v) < 1e-9, 'ida e volta em ' + v);
  }
});

/* ================= v2: velocidade ================= */

test('clampSpeed limita a faixa fina em torno de 1×', () => {
  assert.equal(clampSpeed(1), 1);
  assert.equal(clampSpeed(1.05), 1.05);
  assert.equal(clampSpeed(2), SPEED_MAX);
  assert.equal(clampSpeed(0.5), SPEED_MIN);
  assert.equal(clampSpeed(NaN), 1);
  assert.equal(clampSpeed(0), 1);
  assert.equal(SPEED_MIN, 0.9);
  assert.equal(SPEED_MAX, 1.1);
});

test('describeSpeed explica em linguagem simples quem estica é o vídeo', () => {
  assert.match(describeSpeed(1), /normal/);
  assert.match(describeSpeed(1.05), /mais rápido/);
  assert.match(describeSpeed(0.95), /mais devagar/);
});

test('velocidade muda a duração final e o mapa, sem tocar na música', () => {
  const trim = { start: 0, end: 60, duration: 60 };
  assert.ok(Math.abs(videoToOutput(35, trim, [{ start: 20, end: 30 }], 1.1) - 25 / 1.1) < 1e-9);
  const fast = buildExportPlan({ videoDuration: 60, audioDuration: 60, speed: 1.1, volNovo: 1, volOriginal: 0 });
  assert.ok(Math.abs(fast.outDuration - 60 / 1.1) < 1e-9);
  assert.equal(fast.speed, 1.1);
  const slow = buildExportPlan({ videoDuration: 60, audioDuration: 60, speed: 0.9, volNovo: 1, volOriginal: 0 });
  assert.ok(Math.abs(slow.outDuration - 60 / 0.9) < 1e-9);
  // velocidade fora da faixa é presa à faixa
  assert.equal(buildExportPlan({ videoDuration: 60, speed: 3 }).speed, SPEED_MAX);
});

/* ================= v2: plano com cortes ================= */

test('plano com corte no meio: o trecho sai do vídeo E da música (mesmo mapa)', () => {
  const p = buildExportPlan({ videoDuration: 60, audioDuration: 60, offsetSeconds: 0, cuts: [{ start: 20, end: 30 }], volNovo: 1, volOriginal: 0 });
  assert.equal(p.outDuration, 50);
  assert.equal(p.keptDuration, 50);
  assert.deepEqual(p.cuts, [{ start: 20, end: 30 }]);
  assert.equal(p.segments.length, 2);
  // a música ouvida é 0→20 e 30→60: 50 s de conteúdo, nem um segundo a mais
  assert.ok(Math.abs(p.audioAvailable - 50) < 1e-9);
  assert.ok(Math.abs(p.audioOutSpan - 50) < 1e-9);
  assert.equal(p.tailSilence, 0);
  assert.equal(p.musicOverrun, 0);
  assert.ok(!p.warnings.some(w => /passa .* do fim/.test(w)), 'sem aviso falso de música passando do fim');
});

test('plano com cortes nas pontas do trim: música começa no primeiro trecho que ficou', () => {
  // corte colado no começo: o primeiro quadro exibido é aos 10 s de vídeo
  const p = buildExportPlan({ videoDuration: 60, audioDuration: 60, offsetSeconds: -5, cuts: [{ start: 0, end: 10 }], volNovo: 1, volOriginal: 0 });
  assert.equal(p.outDuration, 50);
  assert.equal(p.audioFrom, 15); // aos 10 s de vídeo, a música está aos 15 s
  assert.ok(Math.abs(p.audioAvailable - 45) < 1e-9); // 15→60
  // corte colado no fim: a música para no último trecho mantido
  const q = buildExportPlan({ videoDuration: 60, audioDuration: 60, offsetSeconds: 0, cuts: [{ start: 50, end: 60 }], volNovo: 1, volOriginal: 0 });
  assert.equal(q.outDuration, 50);
  assert.ok(Math.abs(q.audioAvailable - 50) < 1e-9);
});

test('plano com velocidade: vídeo rápido demais corta a música no fim (aviso honesto)', () => {
  const p = buildExportPlan({ videoDuration: 60, audioDuration: 60, offsetSeconds: 0, speed: 1.1, volNovo: 1, volOriginal: 0 });
  assert.ok(p.musicOverrun > 5);
  assert.ok(p.warnings.some(w => /será cortada ali/.test(w)));
  const s = buildExportPlan({ videoDuration: 60, audioDuration: 60, offsetSeconds: 0, speed: 0.9, volNovo: 1, volOriginal: 0 });
  assert.ok(s.tailSilence > 5);
  assert.ok(s.warnings.some(w => /antes do fim do vídeo/.test(w)));
});

/* ================= v2: quadro a quadro ================= */

test('stepFrame anda exatamente um quadro (1/30 s) e para nas pontas', () => {
  const t = stepFrame(10, 1, 60);
  assert.ok(Math.abs(t - (10 + 1 / 30)) < 1e-9);
  const b = stepFrame(10, -1, 60);
  assert.ok(Math.abs(b - (10 - 1 / 30)) < 1e-9);
  assert.equal(stepFrame(0, -1, 60), 0);
  assert.equal(stepFrame(60, 1, 60), 60);
  assert.equal(stepFrame(59.999, 1, 60), 60);
  // dois passos de ida e um de volta = um quadro à frente
  assert.ok(Math.abs(stepFrame(stepFrame(stepFrame(5, 1, 60), 1, 60), -1, 60) - (5 + 1 / 30)) < 1e-9);
});

test('frameIndexAt e formatTimePrecise dão a posição exata do quadro', () => {
  assert.equal(frameIndexAt(0), 0);
  assert.equal(frameIndexAt(1), 30);
  assert.equal(frameIndexAt(2.5), 75);
  assert.equal(formatTimePrecise(0), '0:00,00');
  assert.equal(formatTimePrecise(65.43), '1:05,43');
  assert.equal(formatTimePrecise(9.5), '0:09,50');
});

test('v2 na página: controles de corte do meio, velocidade e quadro a quadro existem', () => {
  const html = readFileSync(new URL('../editor-video.html', import.meta.url), 'utf8');
  for (const id of ['btnCutMarkStart', 'btnCutMarkEnd', 'btnCutMarkCancel', 'cutsList', 'cutsSummary',
    'speedRange', 'speedVal', 'speedText', 'btnSpeedReset',
    'btnFrameBack', 'btnFrameFwd', 'frameReadout', 'offsetReadout2']) {
    assert.ok(html.includes('id="' + id + '"'), 'editor-video.html tem #' + id);
  }
  assert.ok(html.includes('aps-video-editor.js?v=2'), 'página carrega o editor v2');
  const js = readFileSync(new URL('../aps-video-editor.js', import.meta.url), 'utf8');
  for (const frag of ['normalizeCuts', 'keptSegments', 'videoToOutput', 'stepFrame', 'clampSpeed', 'playbackRate']) {
    assert.ok(js.includes(frag), 'aps-video-editor.js usa ' + frag);
  }
});

/* ================= v2: cadeia de leitura do som do vídeo =================
 * Principal = o caminho da Central de Mídia (Mediabunny/WebCodecs);
 * alternativo = decode direto; extraído = ffmpeg.wasm no aparelho. */

test('normalizeAlignment traduz aceito e recusado sem inventar valores', () => {
  const ok = normalizeAlignment({ accepted: true, offsetSeconds: -1.25, rate: 1.001, confidence: 0.9, driftSeconds: 0.06 });
  assert.equal(ok.ok, true);
  assert.equal(ok.offsetSeconds, -1.25);
  assert.equal(ok.rate, 1.001);
  assert.equal(ok.driftSeconds, 0.06);
  const no = normalizeAlignment({ accepted: false, reason: 'motivo x' });
  assert.equal(no.ok, false);
  assert.equal(no.message, 'motivo x');
  assert.equal(no.offsetSeconds, 0);
  assert.equal(normalizeAlignment(null).ok, false);
  assert.equal(normalizeAlignment({ accepted: true, offsetSeconds: 0.5, rate: -2 }).rate, 1); // rate inválido vira 1
});

test('shouldTryExtraction só tenta o conversor para arquivo que parece vídeo', () => {
  assert.equal(shouldTryExtraction({ type: 'video/quicktime', name: 'filme.mov' }), true);
  assert.equal(shouldTryExtraction({ type: 'video/mp4', name: 'x.mp4' }), true);
  assert.equal(shouldTryExtraction({ type: '', name: 'filme.MOV' }), true);
  assert.equal(shouldTryExtraction({ type: '', name: 'filme.mkv' }), true);
  assert.equal(shouldTryExtraction({ type: 'audio/mpeg', name: 'musica.mp3' }), false);
  assert.equal(shouldTryExtraction({ type: '', name: 'foto.jpg' }), false);
  assert.equal(shouldTryExtraction(null), false);
  assert.equal(shouldTryExtraction({}), false);
});

test('audioReadViaText distingue os três caminhos em linguagem simples', () => {
  assert.match(audioReadViaText('principal'), /Central de Mídia/);
  assert.match(audioReadViaText('alternativo'), /alternativo/);
  assert.match(audioReadViaText('extraido'), /conversor/);
  assert.match(audioReadFailureMessage(), /ajuste manual/);
  assert.match(audioReadFailureMessage(), /não tem som gravado/);
});

test('buildExtractArgs extrai só o áudio, mono 22050 Hz em WAV PCM', () => {
  const args = buildExtractArgs('video-in.mov', 'audio-out.wav');
  assert.deepEqual(args, ['-i', 'video-in.mov', '-vn', '-ac', '1', '-ar', '22050', '-c:a', 'pcm_s16le', 'audio-out.wav']);
});

test('inputNameFor preserva a extensão conhecida e cai para mp4', () => {
  assert.equal(inputNameFor({ name: 'IMG_1234.MOV' }), 'video-in.mov');
  assert.equal(inputNameFor({ name: 'clip.webm' }), 'video-in.webm');
  assert.equal(inputNameFor({ name: 'sem-extensao' }), 'video-in.mp4');
  assert.equal(inputNameFor(null), 'video-in.mp4');
});

test('extractAudioTrack com motor falso: sucesso devolve o WAV extraído', async () => {
  const calls = [];
  const engine = {
    writeFile: async (name, data) => { calls.push(['write', name, data.length]); },
    exec: async args => { calls.push(['exec', args.join(' ')]); return 0; },
    readFile: async name => { calls.push(['read', name]); return new Uint8Array([82, 73, 70, 70]); },
  };
  const blob = new Blob([new Uint8Array(100)], { type: 'video/quicktime' });
  Object.defineProperty(blob, 'name', { value: 'filme.mov' });
  const res = await extractAudioTrack(blob, { engine });
  assert.equal(res.ok, true);
  assert.equal(res.blob.type, 'audio/wav');
  assert.equal(res.blob.size, 4);
  assert.equal(calls[0][1], 'video-in.mov');
  assert.match(calls[1][1], /-vn/);
});

test('extractAudioTrack nunca lança: erro do conversor vira ok:false com motivo', async () => {
  const blob = new Blob([new Uint8Array(10)], { type: 'video/mp4' });
  const semTrilha = { writeFile: async () => {}, exec: async () => 1, readFile: async () => new Uint8Array(0) };
  const r1 = await extractAudioTrack(blob, { engine: semTrilha });
  assert.equal(r1.ok, false);
  assert.match(r1.reason, /trilha de som/);
  const quebrado = { writeFile: async () => { throw Error('falhou a escrita'); }, exec: async () => 0, readFile: async () => new Uint8Array(1) };
  const r2 = await extractAudioTrack(blob, { engine: quebrado });
  assert.equal(r2.ok, false);
  assert.match(r2.reason, /falhou a escrita/);
  const vazio = { writeFile: async () => {}, exec: async () => 0, readFile: async () => new Uint8Array(0) };
  const r3 = await extractAudioTrack(blob, { engine: vazio });
  assert.equal(r3.ok, false);
  const r4 = await extractAudioTrack(new Blob([]), { engine: vazio });
  assert.equal(r4.ok, false);
  assert.match(r4.reason, /vazio/);
});

test('FFMPEG_CDN aponta para o jsdelivr, carregado só sob demanda', () => {
  assert.match(FFMPEG_CDN.core, /cdn\.jsdelivr\.net\/npm\/@ffmpeg\/core@/);
  assert.match(FFMPEG_CDN.ffmpeg, /cdn\.jsdelivr\.net\/npm\/@ffmpeg\/ffmpeg@/);
  const js = readFileSync(new URL('../aps-video-editor.js', import.meta.url), 'utf8');
  assert.ok(js.includes("import('./aps-video-extract.js')"), 'extração entra por import dinâmico');
  assert.ok(!js.includes('aps-video-extract.js\');\nimport') && !/^import .*aps-video-extract/m.test(js), 'nada de import estático do conversor');
});

test('v2: a leitura principal é a da Central de Mídia e os reforços estão ligados', () => {
  const js = readFileSync(new URL('../aps-video-editor.js', import.meta.url), 'utf8');
  for (const frag of ['./central-media/media-io.js', 'readEnvelope', 'inspectFile',
    'read-music-fingerprint', 'analyzeMusicalAlignment', 'audioReadFailureMessage', 'audioReadViaText']) {
    assert.ok(js.includes(frag), 'aps-video-editor.js usa ' + frag);
  }
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.ok(sw.includes("'aps-video-extract.js'"), 'SW registra o módulo do conversor');
});

test('v2: o ponto de entrada antigo da DAW leva ao editor melhorado', () => {
  const daw = readFileSync(new URL('../daw.html', import.meta.url), 'utf8');
  assert.ok(daw.includes('href="./editor-video.html">🎬 Editor de vídeo</a>'), 'aba da DAW abre o Editor de vídeo');
  const midia = readFileSync(new URL('../midia.html', import.meta.url), 'utf8');
  assert.ok(midia.includes('href="./editor-video.html"'), 'Central avisa e leva ao Editor de vídeo');
});
