/* APS — Editor de vídeo com sincronização automática.
 * Fluxo guiado: vídeo → áudio do APS → sincronizar → prévia → pergunta do
 * corte → mistura → exportar no próprio aparelho. Este editor é a evolução
 * do recurso antigo de áudio e vídeo (Central de Mídia): a leitura do som
 * usa o mesmo caminho dela (Mediabunny/WebCodecs, central-media/media-io.js)
 * e o mesmo motor (aps-video-sync.js, via aps-video-editor-core.js), com o
 * reforço musical dela quando o envelope não basta. A exportação grava a
 * prévia em tempo real com MediaRecorder (canvas + WebAudio), então o
 * formato final é o que o aparelho realmente suporta. */
import {
  buildEnvelope, syncFromEnvelopes, normalizeAlignment, externalTimeAt, describeOffset,
  clampTrim, presetGains, buildExportPlan, pickRecorderMime, outputSize,
  formatTime, formatSeconds,
  normalizeCuts, keptSegments, keptDuration, cutAt, clampSpeed, describeSpeed,
  videoToOutput, stepFrame, frameIndexAt, formatTimePrecise,
  MIN_CUT_SECONDS, MIN_KEPT_SECONDS,
  shouldTryExtraction, audioReadViaText, audioReadFailureMessage,
} from './aps-video-editor-core.js';
import { createFundo } from './aps-video-fundo.js';
import { normalizeBgState, describeBgType } from './aps-video-fundo-core.js';

const $ = id => document.getElementById(id);
const MAX_VIDEO_SECONDS = 600;
const MAX_VIDEO_BYTES = 768 * 1048576;
const MAX_AUDIO_BYTES = 256 * 1048576;
const WORKER_LYRIA = 'https://aps-lyria.aps-audio.workers.dev';

const state = {
  videoFile: null, videoUrl: null, videoDuration: 0, videoWidth: 0, videoHeight: 0, videoHasAudio: true,
  audioFile: null, audioName: '', audioBuffer: null, audioDuration: 0,
  offset: 0, rate: 1, synced: false, syncConfidence: 0,
  trimEnabled: false, trim: { start: 0, end: 0 },
  cuts: [], cutMarkStart: null, speed: 1,
  mode: 'substituir', volNovo: 1, volOriginal: 0,
  bgState: normalizeBgState(null),
  exporting: false, resultUrl: null,
};

function say(msg, bad) {
  const el = $('status');
  el.textContent = msg || '';
  el.classList.toggle('bad', !!bad);
}
function stepStatus(id, msg, bad) {
  const el = $(id);
  if (el) { el.textContent = msg || ''; el.classList.toggle('bad', !!bad); }
}

/* ---------------- Áudio: contexto e decodificação ---------------- */
let actx = null;
function audioCtx() {
  if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
  if (actx.state === 'suspended') actx.resume().catch(() => {});
  return actx;
}
async function decodeForPlayback(blob) {
  const buf = await blob.arrayBuffer();
  return audioCtx().decodeAudioData(buf);
}
async function decodeForEnvelope(blob) {
  const buf = await blob.arrayBuffer();
  const off = new OfflineAudioContext(1, 1, 22050);
  return off.decodeAudioData(buf);
}
function envelopeOf(buffer) {
  const channels = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c));
  return buildEnvelope(channels, buffer.sampleRate);
}

/* ---- Leitura do som: a cadeia de caminhos (principal = o da Central) ----
 * O caminho principal é EXATAMENTE o do recurso antigo de áudio e vídeo
 * (Central de Mídia): inspectFile + readEnvelope de
 * central-media/media-io.js — Mediabunny desempacota o arquivo e o
 * WebCodecs decodifica a trilha em fluxo, sem decodeAudioData do arquivo
 * inteiro. É esse caminho que leu o vídeo do dono que o decode direto não
 * abria (MOV de iPhone, no Android e no Safari). Os demais caminhos só
 * entram quando o principal falha, nesta ordem: decode direto do
 * navegador; extração pelo conversor no aparelho (ffmpeg.wasm, só vídeo);
 * e o reconhecimento musical da Central reforça a sincronização quando o
 * envelope não basta — igual ao Worker da Central (media-worker.js). */
let mediaIoPromise = null;
function loadMediaIo() {
  if (!mediaIoPromise) mediaIoPromise = import('./central-media/media-io.js');
  return mediaIoPromise;
}
async function readEnvelopeProven(file, onProgress) {
  const io = await loadMediaIo();
  const info = await io.inspectFile(file);
  const envelope = await io.readEnvelope(file, {
    duration: info.duration, base: info.videoStart || 0, progress: onProgress || (() => {}),
  });
  return { envelope, info };
}
/* Devolve { envelope, via } ou lança o último erro. `decodedBuffer`, quando
 * existe (o áudio do APS já decodificado para a prévia), é o caminho
 * alternativo pronto, sem decodificar de novo. */
async function readEnvelopeChain(file, { isVideo = false, decodedBuffer = null, onProgress, onStep } = {}) {
  try {
    const { envelope } = await readEnvelopeProven(file, onProgress);
    return { envelope, via: 'principal' };
  } catch (e1) {
    try {
      const buffer = decodedBuffer || (await decodeForEnvelope(file));
      return { envelope: envelopeOf(buffer), via: 'alternativo' };
    } catch (e2) {
      if (!isVideo || !shouldTryExtraction(file)) throw e2;
      if (onStep) onStep('extraido');
      const { extractAudioTrack } = await import('./aps-video-extract.js');
      const res = await extractAudioTrack(file, { onStatus: msg => stepStatus('syncStatus', msg) });
      if (!res.ok) throw new Error(res.reason || 'O conversor alternativo falhou.');
      const buffer = await decodeForEnvelope(res.blob);
      return { envelope: envelopeOf(buffer), via: 'extraido' };
    }
  }
}

/* ---------------- Passo 1: vídeo ---------------- */
const video = $('preview');
function setVideo(file) {
  if (!file) return;
  if (file.size > MAX_VIDEO_BYTES) { say('Esse vídeo passa de 768 MB. Use uma cópia menor.', true); return; }
  stopPreviewAudio();
  if (state.videoUrl) URL.revokeObjectURL(state.videoUrl);
  state.videoFile = file;
  state.videoUrl = URL.createObjectURL(file);
  state.synced = false; state.offset = 0; state.rate = 1;
  state.cuts = []; state.cutMarkStart = null; state.speed = 1;
  fundo.resetMask();
  video.playbackRate = 1;
  renderCuts(); renderSpeed();
  video.src = state.videoUrl;
  $('videoName').textContent = file.name || 'Vídeo gravado agora';
  $('stepAudio').hidden = false;
  $('stepSync').hidden = !state.audioBuffer;
  updateSyncAvailability();
  say('Vídeo carregado. Agora escolha o áudio do APS.');
}
video.addEventListener('loadedmetadata', () => {
  state.videoDuration = Number.isFinite(video.duration) ? video.duration : 0;
  state.videoWidth = video.videoWidth || 0;
  state.videoHeight = video.videoHeight || 0;
  if (state.videoDuration > MAX_VIDEO_SECONDS + 0.05) {
    say('Esse vídeo tem ' + formatTime(state.videoDuration) + ' e o limite do editor é 10:00. Recorte uma cópia antes de editar.', true);
    $('videoMeta').textContent = 'Vídeo longo demais para esta versão (máximo 10:00).';
    return;
  }
  state.trim = { start: 0, end: state.videoDuration };
  syncTrimInputs();
  renderCuts();
  updateFrameReadout();
  $('videoMeta').textContent = 'Duração ' + formatTime(state.videoDuration) +
    (state.videoWidth ? ' · ' + state.videoWidth + '×' + state.videoHeight : '');
  $('stepPreview').hidden = false;
  $('stepFundo').hidden = false;
  if (state.bgState.enabled) { sizeFundoCanvas(); drawFundoPreview(); }
  updatePlan();
});
$('videoFile').addEventListener('change', e => {
  const f = e.target.files && e.target.files[0];
  if (f) setVideo(f);
  e.target.value = '';
});

/* Gravar na hora, com a câmera do navegador. */
let camStream = null, camRecorder = null, camChunks = [], camTimer = 0, camStartedAt = 0;
const recMime = pickRecorderMime(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t));
if (!window.MediaRecorder || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
  $('btnRecord').disabled = true;
  stepStatus('recStatus', 'Este navegador não grava vídeo pela câmera aqui. Você ainda pode escolher um vídeo do aparelho.');
} else if (!recMime) {
  $('btnRecord').disabled = true;
  stepStatus('recStatus', 'Este navegador não oferece formato de vídeo para gravar. Você ainda pode escolher um vídeo do aparelho.');
}
$('btnRecord').addEventListener('click', async () => {
  if (camRecorder) return;
  try {
    camStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: true,
    });
  } catch {
    try {
      camStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      stepStatus('recStatus', 'Sem microfone: gravei só a imagem. Sem o som do vídeo, a sincronização automática não tem referência — o ajuste será manual.', true);
    } catch {
      stepStatus('recStatus', 'Não consegui abrir a câmera. Confira a permissão do navegador.', true);
      return;
    }
  }
  const live = $('camLive');
  live.srcObject = camStream;
  live.hidden = false;
  await live.play().catch(() => {});
  camChunks = [];
  camRecorder = new MediaRecorder(camStream, { mimeType: recMime.mime, videoBitsPerSecond: 4000000 });
  camRecorder.addEventListener('dataavailable', e => { if (e.data && e.data.size) camChunks.push(e.data); });
  camRecorder.addEventListener('stop', () => {
    const blob = new Blob(camChunks, { type: camRecorder.mimeType });
    camStream.getTracks().forEach(t => t.stop());
    camStream = null; camRecorder = null;
    live.hidden = true; live.srcObject = null;
    $('btnRecord').hidden = false; $('btnStopRecord').hidden = true;
    stepStatus('recStatus', '');
    if (blob.size > 1024) setVideo(new File([blob], 'APS-video-' + Date.now() + '.' + recMime.ext, { type: blob.type }));
  });
  camRecorder.start(500);
  camStartedAt = Date.now();
  $('btnRecord').hidden = true; $('btnStopRecord').hidden = false;
  stepStatus('recStatus', 'Gravando… toque em Parar quando terminar (máximo 10 minutos).');
  clearInterval(camTimer);
  camTimer = setInterval(() => {
    if (Date.now() - camStartedAt > MAX_VIDEO_SECONDS * 1000 && camRecorder) camRecorder.stop();
  }, 500);
});
$('btnStopRecord').addEventListener('click', () => {
  clearInterval(camTimer);
  if (camRecorder && camRecorder.state === 'recording') camRecorder.stop();
});

/* ---------------- Passo 2: áudio do APS ---------------- */
async function setAudio(blob, name) {
  if (blob.size > MAX_AUDIO_BYTES) { say('Esse áudio é grande demais para o editor.', true); return; }
  say('Lendo o áudio…');
  try {
    state.audioBuffer = await decodeForPlayback(blob);
  } catch {
    say('O navegador não conseguiu ler esse áudio. Tente MP3, WAV ou M4A.', true);
    return;
  }
  state.audioFile = blob;
  state.audioName = name || 'Áudio escolhido';
  state.audioDuration = state.audioBuffer.duration;
  state.synced = false; state.offset = 0; state.rate = 1;
  $('audioName').textContent = state.audioName + ' · ' + formatTime(state.audioDuration);
  $('stepSync').hidden = !state.videoFile;
  updateSyncAvailability();
  updatePlan();
  say('Áudio pronto. Agora é só sincronizar.');
}
$('audioFile').addEventListener('change', e => {
  const f = e.target.files && e.target.files[0];
  if (f) setAudio(f, f.name);
  e.target.value = '';
});

/* Biblioteca do Maestro ("Minhas músicas"), quando a pessoa está logada. */
async function loadMaestro() {
  const hint = $('maestroHint');
  if (!window.APSMaestroLibrary) { hint.textContent = ''; return; }
  let songs = null;
  try { songs = await window.APSMaestroLibrary.list(); } catch { songs = null; }
  if (!songs) { hint.textContent = 'Entre na sua conta para usar as músicas que você criou no Maestro.'; return; }
  if (!songs.length) { hint.textContent = 'Sua biblioteca do Maestro está vazia por enquanto.'; return; }
  hint.textContent = '';
  const box = $('maestroList');
  box.innerHTML = '';
  for (const song of songs.slice(0, 30)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'song';
    b.textContent = '🎶 ' + song.title + (song.durationSec ? ' · ' + formatTime(song.durationSec) : '');
    b.addEventListener('click', async () => {
      const url = song.audioUrl || (song.r2Key ? WORKER_LYRIA + '/audio/' + song.r2Key : '');
      if (!url) { say('Não encontrei o endereço dessa música.', true); return; }
      say('Baixando a música do Maestro…');
      try {
        const res = await fetch(url);
        if (!res.ok) throw Error('HTTP ' + res.status);
        const blob = await res.blob();
        await setAudio(blob, song.title);
      } catch (err) {
        say('Não consegui baixar essa música agora (' + (err && err.message || 'erro') + ').', true);
      }
    });
    box.append(b);
  }
}
loadMaestro();

/* ---------------- Passo 3: sincronização ---------------- */
function updateSyncAvailability() {
  $('btnSync').disabled = !(state.videoFile && state.audioBuffer);
}
$('btnSync').addEventListener('click', async () => {
  if (!state.videoFile || !state.audioBuffer) return;
  const btn = $('btnSync');
  btn.disabled = true;
  const bar = $('syncProgress');
  bar.hidden = false; bar.value = 0;
  stepStatus('syncStatus', 'Ouvindo o vídeo e o áudio para encontrar o ponto certo…');
  try {
    const videoRead = await readEnvelopeChain(state.videoFile, {
      isVideo: true,
      onProgress: f => { bar.value = f * 0.2; },
      onStep: () => stepStatus('syncStatus', 'Os caminhos normais não leram o som deste vídeo. Tentando o conversor no próprio aparelho…'),
    });
    bar.value = 0.25;
    const audioRead = await readEnvelopeChain(state.audioFile, {
      isVideo: false, decodedBuffer: state.audioBuffer,
      onProgress: f => { bar.value = 0.25 + f * 0.15; },
    });
    bar.value = 0.4;
    await new Promise(r => setTimeout(r, 30));
    let result = syncFromEnvelopes(videoRead.envelope, audioRead.envelope, {
      onProgress: f => { bar.value = 0.4 + f * 0.55; },
    });
    let viaMusical = false;
    if (!result.ok && state.videoDuration > 5 && state.audioDuration > 5) {
      /* Mesmo reforço da Central de Mídia: quando o volume não basta,
       * reconhecer a música pelos acordes (media-worker.js faz igual). */
      try {
        stepStatus('syncStatus', 'O volume não bastou para casar. Tentando reconhecer a música pelos acordes…');
        const [fpMod, mfMod, io] = await Promise.all([
          import('./central-media/advanced/read-music-fingerprint.js'),
          import('./central-media/advanced/music-fingerprint.js'),
          loadMediaIo(),
        ]);
        const vInfo = await io.inspectFile(state.videoFile).catch(() => null);
        const videoFp = await fpMod.readMusicFingerprint(state.videoFile, {
          duration: state.videoDuration, base: vInfo ? vInfo.videoStart || 0 : 0,
        });
        const audioFp = await fpMod.readMusicFingerprint(state.audioFile, { duration: state.audioDuration });
        const musical = normalizeAlignment(mfMod.analyzeMusicalAlignment(videoFp, audioFp));
        if (musical.ok) { result = musical; viaMusical = true; }
      } catch { /* fica o resultado do envelope */ }
    }
    bar.value = 1;
    if (result.ok) {
      state.offset = result.offsetSeconds;
      state.rate = result.rate;
      state.synced = true;
      state.syncConfidence = result.confidence;
      stepStatus('syncStatus', 'Pronto! ' + describeOffset(state.offset) +
        (result.driftSeconds && Math.abs(result.driftSeconds) > 0.02
          ? ' Também corrigi uma diferença de velocidade de ' + formatSeconds(result.driftSeconds) + ' ao longo do vídeo.'
          : '') +
        (viaMusical ? ' Encontrei comparando os acordes da música.' : '') +
        ' ' + audioReadViaText(videoRead.via) +
        ' Ouça a prévia e ajuste se precisar.');
    } else {
      state.synced = false;
      stepStatus('syncStatus', result.message + ' Você pode ajustar à mão abaixo e ouvir a prévia até casar.', true);
    }
  } catch (e) {
    state.synced = false;
    stepStatus('syncStatus', audioReadFailureMessage(), true);
  } finally {
    btn.disabled = false;
    setTimeout(() => { bar.hidden = true; }, 600);
    renderOffset();
    updatePlan();
    $('stepPreview').hidden = false;
    $('askCut').hidden = false;
  }
});
function renderOffset() {
  const txt = (state.offset >= 0 ? '+' : '−') + formatSeconds(state.offset) +
    (state.synced ? ' (automático)' : ' (manual)');
  $('offsetReadout').textContent = txt;
  const r2 = $('offsetReadout2');
  if (r2) r2.textContent = txt;
}
for (const btn of document.querySelectorAll('[data-nudge]')) {
  btn.addEventListener('click', () => {
    state.offset += Number(btn.getAttribute('data-nudge'));
    renderOffset();
    updatePlan();
    restartPreviewAudio();
  });
}
$('btnZeroOffset').addEventListener('click', () => {
  state.offset = 0; state.rate = 1;
  renderOffset(); updatePlan(); restartPreviewAudio();
});
renderOffset();

/* ---------------- Passo 4: prévia sincronizada ----------------
 * O vídeo é o relógio-mestre. O som original sai do próprio elemento de
 * vídeo por um ganho; o áudio novo é um AudioBufferSourceNode por um ganho.
 * Os dois ganhos alimentam os alto-falantes E o destino de gravação usado
 * na exportação — a prévia é exatamente o que será exportado. */
let graph = null; // { elSource, gOrig, gNovo, master, streamDest }
let srcNode = null, srcStartCtx = 0, srcStartExt = 0, srcStartVideo = 0, guardTimer = 0;

function ensureGraph() {
  if (graph) return graph;
  const ctx = audioCtx();
  const elSource = ctx.createMediaElementSource(video);
  const gOrig = ctx.createGain();
  const gNovo = ctx.createGain();
  const master = ctx.createGain();
  master.gain.value = 1;
  elSource.connect(gOrig); gOrig.connect(master);
  gNovo.connect(master);
  master.connect(ctx.destination);
  let streamDest = null;
  try { streamDest = ctx.createMediaStreamDestination(); master.connect(streamDest); } catch { streamDest = null; }
  graph = { elSource, gOrig, gNovo, master, streamDest };
  applyGains();
  return graph;
}
function applyGains() {
  if (!graph) return;
  const t = actx.currentTime;
  graph.gOrig.gain.setTargetAtTime(state.volOriginal, t, 0.03);
  graph.gNovo.gain.setTargetAtTime(state.volNovo, t, 0.03);
}
function stopPreviewAudio() {
  if (srcNode) {
    try { srcNode.onended = null; srcNode.stop(); } catch { /* já parado */ }
    try { srcNode.disconnect(); } catch { /* ok */ }
    srcNode = null;
  }
  clearInterval(guardTimer); guardTimer = 0;
}
function startPreviewAudio() {
  stopPreviewAudio();
  if (!state.audioBuffer || state.volNovo <= 0) return;
  ensureGraph();
  const ctx = actx;
  const ext = externalTimeAt(video.currentTime, state.offset, state.rate);
  const dur = state.audioBuffer.duration;
  const src = ctx.createBufferSource();
  src.buffer = state.audioBuffer;
  src.playbackRate.value = state.rate;
  src.connect(graph.gNovo);
  if (ext < -0.02) {
    // A música ainda vai entrar: ela avança `rate` por segundo real enquanto
    // o vídeo avança `speed` — o atraso até o ponto zero usa os dois.
    const delay = -ext / (state.rate * state.speed);
    src.start(ctx.currentTime + delay, 0);
    srcStartCtx = ctx.currentTime + delay; srcStartExt = 0;
    srcStartVideo = video.currentTime - ext / state.rate;
  } else if (ext < dur) {
    src.start(0, ext);
    srcStartCtx = ctx.currentTime; srcStartExt = ext;
    srcStartVideo = video.currentTime;
  } else {
    return; // o áudio novo já acabou neste ponto do vídeo
  }
  srcNode = src;
  guardTimer = setInterval(() => {
    if (!srcNode || video.paused) return;
    // Posição esperada da música a partir da âncora: o vídeo anda a `speed`
    // e a música a `rate` — a relação é pelo tempo real decorrido.
    const expected = srcStartExt + state.rate * (video.currentTime - srcStartVideo) / state.speed;
    const actual = srcStartExt + (actx.currentTime - srcStartCtx) * state.rate;
    if (Math.abs(expected - actual) > 0.09) startPreviewAudio();
  }, 250);
}
function restartPreviewAudio() {
  if (!video.paused) startPreviewAudio();
}
video.addEventListener('play', () => {
  try { ensureGraph(); } catch { /* sem WebAudio, o vídeo toca o som original sozinho */ }
  if (actx && actx.state === 'suspended') actx.resume().catch(() => {});
  video.playbackRate = state.speed;
  const segs = currentSegments();
  if (segs.length) {
    const first = segs[0], last = segs[segs.length - 1];
    if (video.currentTime < first.start - 0.02 || video.currentTime >= last.end - 0.02) {
      video.currentTime = first.start;
      return; // o 'seeked' + novo play cuidam do áudio
    }
    const c = cutAt(video.currentTime, currentCuts());
    if (c) { video.currentTime = c.end; return; }
  }
  startPreviewAudio();
});
video.addEventListener('pause', () => { if (!state.exporting) stopPreviewAudio(); });
video.addEventListener('seeked', () => {
  updateFrameReadout();
  if (!video.paused) startPreviewAudio();
});
video.addEventListener('timeupdate', () => {
  updateFrameReadout();
  const segs = currentSegments();
  if (segs.length && !video.paused) {
    const lastEnd = segs[segs.length - 1].end;
    if (video.currentTime >= lastEnd - 0.02) {
      if (state.exporting) finishExport();
      else { video.pause(); video.currentTime = segs[0].start; }
    } else {
      const c = cutAt(video.currentTime, currentCuts());
      if (c) video.currentTime = c.end; // pula o trecho cortado; o 'seeked' reancora o áudio novo
    }
  }
  if (state.exporting) updateExportProgress();
});
function effectiveTrim() {
  if (state.trimEnabled) return state.trim;
  return { start: 0, end: state.videoDuration || 0, duration: state.videoDuration || 0 };
}
/* Os cortes do meio vivem dentro da resposta "sim" da pergunta do corte:
 * com o corte desligado, vale o vídeo inteiro, sem nenhum corte. */
function currentCuts() {
  if (!state.trimEnabled) return [];
  const t = effectiveTrim();
  return normalizeCuts(state.cuts, t.start, t.end);
}
function currentSegments() {
  return keptSegments(effectiveTrim(), currentCuts());
}

/* ---------------- A pergunta do corte ---------------- */
$('btnCutYes').addEventListener('click', () => {
  state.trimEnabled = true;
  state.trim = clampTrim(state.videoDuration, 0, state.videoDuration);
  syncTrimInputs();
  renormalizeCuts();
  $('trimCard').hidden = false;
  $('askCutStatus').textContent = 'Corte ligado: ajuste o começo e o fim abaixo. A prévia já respeita o corte.';
  updatePlan();
});
$('btnCutNo').addEventListener('click', () => {
  state.trimEnabled = false;
  $('trimCard').hidden = true;
  $('askCutStatus').textContent = 'Sem corte: o vídeo inteiro será usado.';
  updatePlan();
});
function syncTrimInputs() {
  const dur = state.videoDuration || 0;
  for (const id of ['trimStart', 'trimEnd']) {
    const el = $(id);
    el.max = String(Math.max(0, dur));
    el.step = '0.1';
  }
  $('trimStart').value = String(state.trim.start);
  $('trimEnd').value = String(state.trim.end);
  $('trimStartVal').textContent = formatTime(state.trim.start);
  $('trimEndVal').textContent = formatTime(state.trim.end);
}
function onTrimInput() {
  const t = clampTrim(state.videoDuration, Number($('trimStart').value), Number($('trimEnd').value));
  state.trim = t;
  $('trimStartVal').textContent = formatTime(t.start);
  $('trimEndVal').textContent = formatTime(t.end);
  renormalizeCuts();
  updatePlan();
}
$('trimStart').addEventListener('input', onTrimInput);
$('trimEnd').addEventListener('input', onTrimInput);
$('btnStartHere').addEventListener('click', () => {
  state.trim = clampTrim(state.videoDuration, video.currentTime, state.trim.end);
  syncTrimInputs(); renormalizeCuts(); updatePlan();
});
$('btnEndHere').addEventListener('click', () => {
  state.trim = clampTrim(state.videoDuration, state.trim.start, video.currentTime);
  syncTrimInputs(); renormalizeCuts(); updatePlan();
});

/* ---------------- Cortes do meio ----------------
 * Marcar início na prévia → marcar fim → o trecho entra na lista. A prévia
 * pula os trechos cortados e a exportação usa o mesmo mapa (o trecho sai
 * do vídeo e da trilha ao mesmo tempo). */
function renormalizeCuts() {
  state.cuts = normalizeCuts(state.cuts, state.trim.start, state.trim.end);
  if (state.cutMarkStart !== null &&
      (state.cutMarkStart < state.trim.start || state.cutMarkStart > state.trim.end)) {
    state.cutMarkStart = null;
  }
  renderCuts();
}
function renderCuts() {
  const list = $('cutsList');
  if (!list) return;
  const cuts = normalizeCuts(state.cuts, state.trim.start, state.trim.end);
  list.innerHTML = '';
  cuts.forEach((c, i) => {
    const row = document.createElement('div');
    row.className = 'cutitem';
    const span = document.createElement('span');
    span.textContent = '✂️ Trecho fora: ' + formatTimePrecise(c.start) + ' → ' + formatTimePrecise(c.end) +
      ' (' + formatSeconds(c.end - c.start) + ')';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ghost';
    btn.textContent = 'Desfazer';
    btn.addEventListener('click', () => {
      state.cuts.splice(i, 1);
      renderCuts();
      updatePlan();
    });
    row.append(span, btn);
    list.append(row);
  });
  const removed = cuts.reduce((a, c) => a + (c.end - c.start), 0);
  $('cutsSummary').textContent = cuts.length
    ? cuts.length + (cuts.length === 1 ? ' trecho cortado' : ' trechos cortados') +
      ' · sai ' + formatSeconds(removed) + ' · sobra ' + formatSeconds(keptDuration(state.trim, cuts)) + ' de vídeo'
    : 'Nenhum trecho do meio cortado por enquanto.';
  const marking = state.cutMarkStart !== null;
  $('btnCutMarkEnd').disabled = !marking;
  $('btnCutMarkCancel').hidden = !marking;
  $('cutMarkStatus').textContent = marking
    ? 'Início marcado em ' + formatTimePrecise(state.cutMarkStart) + '. Agora leve a prévia até o fim do trecho e toque em "Marcar fim e cortar".'
    : '';
}
$('btnCutMarkStart').addEventListener('click', () => {
  const t = effectiveTrim();
  state.cutMarkStart = Math.min(Math.max(video.currentTime, t.start), t.end);
  renderCuts();
});
$('btnCutMarkCancel').addEventListener('click', () => {
  state.cutMarkStart = null;
  renderCuts();
});
$('btnCutMarkEnd').addEventListener('click', () => {
  if (state.cutMarkStart === null) return;
  const t = effectiveTrim();
  const a = state.cutMarkStart;
  const b = Math.min(Math.max(video.currentTime, t.start), t.end);
  const cut = { start: Math.min(a, b), end: Math.max(a, b) };
  state.cutMarkStart = null;
  if (cut.end - cut.start < MIN_CUT_SECONDS) {
    stepStatus('cutMarkStatus', 'Esse trecho é curto demais para cortar. Marque um início e um fim mais distantes.', true);
    renderCuts();
    return;
  }
  const candidate = normalizeCuts([...state.cuts, cut], t.start, t.end);
  if (keptDuration(t, candidate) < MIN_KEPT_SECONDS) {
    stepStatus('cutMarkStatus', 'Esse corte deixaria o vídeo curto demais. Desfaça algum trecho antes.', true);
    renderCuts();
    return;
  }
  state.cuts = candidate;
  renderCuts();
  updatePlan();
  stepStatus('cutMarkStatus', 'Trecho cortado: ' + formatTimePrecise(cut.start) + ' → ' + formatTimePrecise(cut.end) + '. A prévia já pula esse pedaço.');
});
renderCuts();

/* ---------------- Quadro a quadro ---------------- */
function updateFrameReadout() {
  const el = $('frameReadout');
  if (!el) return;
  el.textContent = formatTimePrecise(video.currentTime) + ' · quadro ' + frameIndexAt(video.currentTime);
}
function stepByFrame(dir) {
  if (!state.videoFile) return;
  video.pause();
  video.currentTime = stepFrame(video.currentTime, dir, state.videoDuration);
  updateFrameReadout();
}
$('btnFrameBack').addEventListener('click', () => stepByFrame(-1));
$('btnFrameFwd').addEventListener('click', () => stepByFrame(1));
updateFrameReadout();

/* ---------------- Velocidade do vídeo ----------------
 * A música é a referência e não muda de andamento: quem estica ou encolhe
 * é o vídeo (playbackRate do elemento, na prévia e na exportação). */
function renderSpeed() {
  const pct = Math.round(state.speed * 1000) / 10;
  $('speedRange').value = String(Math.round(state.speed * 100));
  $('speedVal').textContent = String(pct.toFixed(1)).replace('.', ',') + '×';
  $('speedText').textContent = describeSpeed(state.speed);
}
$('speedRange').addEventListener('input', e => {
  state.speed = clampSpeed(Number(e.target.value) / 100);
  video.playbackRate = state.speed;
  renderSpeed();
  restartPreviewAudio();
  updatePlan();
});
$('btnSpeedReset').addEventListener('click', () => {
  state.speed = 1;
  video.playbackRate = 1;
  renderSpeed();
  restartPreviewAudio();
  updatePlan();
});
renderSpeed();

/* ---------------- Mistura ---------------- */
for (const btn of document.querySelectorAll('[data-mode]')) {
  btn.addEventListener('click', () => {
    state.mode = btn.getAttribute('data-mode');
    const g = presetGains(state.mode);
    state.volNovo = g.novo; state.volOriginal = g.original;
    $('volNovo').value = String(Math.round(g.novo * 100));
    $('volOriginal').value = String(Math.round(g.original * 100));
    renderVolumes(); applyGains(); updatePlan();
  });
}
function renderVolumes() {
  $('volNovoVal').textContent = Math.round(state.volNovo * 100) + '%';
  $('volOriginalVal').textContent = Math.round(state.volOriginal * 100) + '%';
}
$('volNovo').addEventListener('input', e => {
  state.volNovo = Number(e.target.value) / 100;
  renderVolumes(); applyGains(); updatePlan();
});
$('volOriginal').addEventListener('input', e => {
  state.volOriginal = Number(e.target.value) / 100;
  renderVolumes(); applyGains(); updatePlan();
});
renderVolumes();

/* ---------------- Fundo do vídeo (remoção de fundo) ----------------
 * A composição é a de aps-video-fundo.js (drawComposite) e vale IGUAL
 * para a prévia do quadro do passo Fundo e para a exportação — um
 * caminho só. O motor de segmentação (MediaPipe) só baixa quando a
 * pessoa liga o recurso. */
const fundo = createFundo({ onStatus: (msg, bad) => stepStatus('bgStatus', msg, bad) });
{
  const logoImg = new Image();
  logoImg.addEventListener('load', () => drawFundoPreview());
  logoImg.src = './icon-512.png';
  fundo.setLogo(logoImg);
}
function syncFundo() { fundo.setState(state.bgState); }
function sizeFundoCanvas() {
  const c = $('fundoCanvas');
  const s = outputSize(state.videoWidth || video.videoWidth || 1280, state.videoHeight || video.videoHeight || 720, 960);
  c.width = s.width; c.height = s.height;
}
function drawFundoPreview() {
  const c = $('fundoCanvas');
  if (!state.bgState.enabled || !state.videoFile || !c.width) return;
  const ctx = c.getContext('2d');
  fundo.drawComposite(ctx, video, c.width, c.height);
}
let fundoRaf = 0;
function fundoLoop() {
  cancelAnimationFrame(fundoRaf);
  const tick = () => {
    if (!state.bgState.enabled) return;
    if (!state.exporting) drawFundoPreview();
    if (!video.paused && !video.ended) fundoRaf = requestAnimationFrame(tick);
  };
  fundoRaf = requestAnimationFrame(tick);
}
video.addEventListener('play', () => { if (state.bgState.enabled) fundoLoop(); });
video.addEventListener('pause', () => { drawFundoPreview(); });
video.addEventListener('seeked', () => { drawFundoPreview(); });

$('bgToggle').addEventListener('change', async e => {
  const on = e.target.checked;
  state.bgState = normalizeBgState({ ...state.bgState, enabled: on });
  syncFundo();
  $('bgOptions').hidden = !on;
  $('fundoCanvas').hidden = !on;
  if (!on) { cancelAnimationFrame(fundoRaf); updatePlan(); return; }
  sizeFundoCanvas();
  renderBgOptions();
  drawFundoPreview();
  try {
    await fundo.ensureEngine();
  } catch {
    state.bgState = normalizeBgState({ ...state.bgState, enabled: false });
    syncFundo();
    e.target.checked = false;
    $('bgOptions').hidden = true;
    $('fundoCanvas').hidden = true;
    stepStatus('bgStatus', 'Não consegui baixar o recorte de fundo agora. Ele precisa de internet na primeira vez e de um navegador atual (Chrome ou Safari recentes). Desliguei o fundo — o restante do editor segue normal.', true);
    updatePlan();
    return;
  }
  fundoLoop();
  drawFundoPreview();
  updatePlan();
});
function renderBgOptions() {
  for (const btn of document.querySelectorAll('[data-bgtype]')) {
    btn.classList.toggle('sel', btn.getAttribute('data-bgtype') === state.bgState.type);
  }
  $('bgImageBox').hidden = state.bgState.type !== 'image';
  $('bgColorBox').hidden = state.bgState.type !== 'solid';
  renderBgColors();
}
function renderBgColors() {
  for (const btn of document.querySelectorAll('[data-bgcolor]')) {
    btn.classList.toggle('sel', (btn.getAttribute('data-bgcolor') || '').toLowerCase() === state.bgState.color);
  }
}
for (const btn of document.querySelectorAll('[data-bgtype]')) {
  btn.addEventListener('click', () => {
    state.bgState = normalizeBgState({ ...state.bgState, type: btn.getAttribute('data-bgtype') });
    syncFundo();
    renderBgOptions();
    drawFundoPreview();
    updatePlan();
  });
}
$('bgImageFile').addEventListener('change', e => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  const url = URL.createObjectURL(f);
  const img = new Image();
  img.addEventListener('load', () => {
    fundo.setImage(img);
    state.bgState = normalizeBgState({ ...state.bgState, imageName: f.name });
    $('bgImageName').textContent = f.name;
    stepStatus('bgStatus', 'Imagem do fundo pronta.');
    drawFundoPreview();
  });
  img.addEventListener('error', () => {
    URL.revokeObjectURL(url);
    stepStatus('bgStatus', 'Não consegui ler essa imagem. Tente outra, em JPG ou PNG.', true);
  });
  img.src = url;
});
for (const btn of document.querySelectorAll('[data-bgcolor]')) {
  btn.addEventListener('click', () => {
    state.bgState = normalizeBgState({ ...state.bgState, color: btn.getAttribute('data-bgcolor') });
    $('bgColor').value = state.bgState.color;
    syncFundo();
    renderBgColors();
    drawFundoPreview();
    updatePlan();
  });
}
$('bgColor').addEventListener('input', e => {
  state.bgState = normalizeBgState({ ...state.bgState, color: e.target.value });
  syncFundo();
  renderBgColors();
  drawFundoPreview();
});
$('bgFeather').addEventListener('input', e => {
  state.bgState = normalizeBgState({ ...state.bgState, feather: Number(e.target.value) });
  $('bgFeatherVal').textContent = state.bgState.feather + ' px';
  syncFundo();
  drawFundoPreview();
});

/* ---------------- Plano e avisos ---------------- */
function currentPlan() {
  const t = effectiveTrim();
  return buildExportPlan({
    videoDuration: state.videoDuration, audioDuration: state.audioDuration,
    offsetSeconds: state.offset, rate: state.rate,
    trimStart: t.start, trimEnd: t.end,
    cuts: currentCuts(), speed: state.speed,
    volNovo: state.volNovo, volOriginal: state.volOriginal,
  });
}
function updatePlan() {
  const box = $('planBox');
  if (!state.videoFile || !state.videoDuration) { box.hidden = true; return; }
  $('exportIdle').hidden = true;
  if (state.videoFile && state.audioBuffer) $('askCut').hidden = false;
  const plan = currentPlan();
  box.hidden = false;
  $('planSummary').textContent = 'Vídeo final: ' + formatTime(plan.outDuration) +
    ' · áudio novo ' + Math.round(plan.gains.novo * 100) + '% · som original ' + Math.round(plan.gains.original * 100) + '%' +
    (state.trimEnabled ? ' · com corte' : ' · sem corte') +
    (state.bgState.enabled ? ' · fundo trocado (' + describeBgType(state.bgState.type) + ')' : '') +
    (plan.cuts.length ? ' · ' + plan.cuts.length + (plan.cuts.length === 1 ? ' trecho do meio cortado' : ' trechos do meio cortados') : '') +
    (plan.speed !== 1 ? ' · vídeo a ' + String(plan.speed.toFixed(2)).replace('.', ',') + '×' : '');
  const w = $('planWarnings');
  w.innerHTML = '';
  for (const msg of plan.warnings) {
    const li = document.createElement('li');
    li.textContent = msg;
    w.append(li);
  }
  w.hidden = !plan.warnings.length;
  const fmt = $('exportFormatLine');
  if (!window.MediaRecorder || !recMime) {
    fmt.textContent = 'Este navegador não consegue gravar o vídeo final aqui dentro. Tente no Chrome (Android) ou no Safari atual.';
    $('btnExport').disabled = true;
  } else {
    fmt.textContent = 'Formato do vídeo final neste aparelho: ' + recMime.formatLabel +
      '. A exportação grava a prévia em tempo real: um vídeo de ' + formatTime(plan.outDuration) +
      ' leva cerca de ' + formatTime(plan.outDuration) + ' para ficar pronto. Mantenha esta tela aberta e acesa.';
    $('btnExport').disabled = false;
  }
}

/* ---------------- Passo 5: exportar ---------------- */
let exportRecorder = null, exportChunks = [], exportCanvas = null, exportSafety = 0;
$('btnExport').addEventListener('click', () => { exportVideo().catch(e => {
  stepStatus('exportStatus', 'A exportação parou: ' + (e && e.message || 'erro inesperado') + '. Sua prévia continua intacta.', true);
  cleanupExport();
}); });

async function exportVideo() {
  if (state.exporting || !state.videoFile) return;
  if (!window.MediaRecorder || !recMime) { stepStatus('exportStatus', 'Este navegador não grava vídeo. Abra no Chrome ou Safari atual.', true); return; }
  ensureGraph();
  if (!graph.streamDest) { stepStatus('exportStatus', 'Este navegador não mistura o som para exportar.', true); return; }
  if (state.bgState.enabled) {
    /* Com o fundo ligado, o motor de recorte precisa estar pronto antes
     * de gravar: sem ele, o vídeo sairia sem o efeito que a pessoa pediu. */
    syncFundo();
    try { await fundo.ensureEngine(); } catch {
      stepStatus('exportStatus', 'O fundo está ligado, mas o recorte não carregou neste aparelho. Confira a internet ou desligue o fundo para exportar sem ele.', true);
      return;
    }
  }
  const plan = currentPlan();
  const firstStart = plan.segments.length ? plan.segments[0].start : plan.trim.start;
  state.exporting = true;
  $('btnExport').disabled = true;
  stepStatus('exportStatus', 'Preparando a exportação…');
  video.pause(); stopPreviewAudio();
  video.playbackRate = state.speed;
  video.currentTime = firstStart;
  await new Promise(r => {
    const done = () => { video.removeEventListener('seeked', done); r(); };
    video.addEventListener('seeked', done);
    setTimeout(done, 1200);
  });
  const size = outputSize(state.videoWidth || video.videoWidth, state.videoHeight || video.videoHeight);
  exportCanvas = document.createElement('canvas');
  exportCanvas.width = size.width; exportCanvas.height = size.height;
  const c2d = exportCanvas.getContext('2d');
  c2d.fillStyle = '#000'; c2d.fillRect(0, 0, size.width, size.height);
  const canvasStream = exportCanvas.captureStream(30);
  const tracks = [...canvasStream.getVideoTracks(), ...graph.streamDest.stream.getAudioTracks()];
  const combined = new MediaStream(tracks);
  exportChunks = [];
  try {
    exportRecorder = new MediaRecorder(combined, { mimeType: recMime.mime, videoBitsPerSecond: 6000000, audioBitsPerSecond: 192000 });
  } catch {
    exportRecorder = new MediaRecorder(combined, { mimeType: recMime.mime });
  }
  exportRecorder.addEventListener('dataavailable', e => { if (e.data && e.data.size) exportChunks.push(e.data); });
  exportRecorder.addEventListener('stop', onExportRecorded, { once: true });
  const draw = () => {
    if (!state.exporting) return;
    try {
      /* Com o fundo ligado, a exportação desenha pela MESMA composição
       * da prévia (drawComposite): fundo novo + pessoa recortada. */
      if (state.bgState.enabled) fundo.drawComposite(c2d, video, size.width, size.height);
      else c2d.drawImage(video, 0, 0, size.width, size.height);
    } catch { /* quadro indisponível */ }
    if (typeof video.requestVideoFrameCallback === 'function') video.requestVideoFrameCallback(draw);
    else requestAnimationFrame(draw);
  };
  exportRecorder.start(500);
  draw();
  $('exportProgress').hidden = false; $('exportProgress').value = 0;
  stepStatus('exportStatus', 'Exportando… o vídeo está tocando e sendo gravado. Não feche esta tela.');
  exportSafety = setTimeout(() => { if (state.exporting) finishExport(); }, (plan.outDuration + 20) * 1000);
  await video.play().catch(() => {});
  startPreviewAudio();
}
function updateExportProgress() {
  const plan = currentPlan();
  const out = videoToOutput(video.currentTime, plan.trim, plan.cuts, plan.speed);
  if (out === null) return; // dentro de um trecho cortado, o salto já vem
  const done = Math.min(1, Math.max(0, out / Math.max(0.1, plan.outDuration)));
  $('exportProgress').value = done;
}
function finishExport() {
  if (!state.exporting) return;
  video.pause();
  stopPreviewAudio();
  if (exportRecorder && exportRecorder.state === 'recording') exportRecorder.stop();
}
function cleanupExport() {
  state.exporting = false;
  clearTimeout(exportSafety);
  exportRecorder = null; exportCanvas = null;
  $('exportProgress').hidden = true;
  $('btnExport').disabled = false;
}
function onExportRecorded() {
  const type = exportRecorder ? exportRecorder.mimeType : recMime.mime;
  const blob = new Blob(exportChunks, { type });
  cleanupExport();
  if (!blob.size) { stepStatus('exportStatus', 'A gravação do vídeo final veio vazia. Tente de novo.', true); return; }
  if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
  state.resultUrl = URL.createObjectURL(blob);
  const name = 'APS-video-editado-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.' + recMime.ext;
  const dl = $('btnDownload');
  dl.href = state.resultUrl;
  dl.download = name;
  const rv = $('resultVideo');
  rv.src = state.resultUrl;
  $('resultMeta').textContent = 'Vídeo final em ' + recMime.formatLabel + ' · ' + (blob.size / 1048576).toFixed(1) + ' MB · ' + formatTime(currentPlan().outDuration);
  $('resultCard').hidden = false;
  const shareBtn = $('btnShare');
  const file = new File([blob], name, { type: blob.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    shareBtn.hidden = false;
    shareBtn.onclick = () => { navigator.share({ files: [file], title: 'Vídeo editado no APS' }).catch(() => {}); };
  } else {
    shareBtn.hidden = true;
  }
  stepStatus('exportStatus', 'Pronto! Confira o vídeo final abaixo e toque em Baixar para guardar no aparelho.');
  $('resultCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
