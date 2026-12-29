/* APS — Editor de vídeo: núcleo puro (sem DOM, sem rede).
 * Reaproveita o motor de sincronização já provado do APS (aps-video-sync.js,
 * o mesmo da Central de Mídia) e concentra as contas do editor: envelope,
 * plano de corte/exportação, formatos e textos. Testado em
 * tests/video-editor.test.mjs. */
import { analyzeAlignment, ENVELOPE_HZ } from './aps-video-sync.js';

export { ENVELOPE_HZ };

/* Envelope de energia RMS em `hz` amostras por segundo — mesma semântica do
 * readEnvelope da Central de Mídia: raiz da média dos quadrados por faixa,
 * com os canais combinados pela média. É a entrada do analyzeAlignment. */
export function buildEnvelope(channels, sampleRate, hz = ENVELOPE_HZ) {
  if (!channels || !channels.length || !channels[0] || !channels[0].length) return new Float32Array(0);
  const len = channels[0].length;
  const bins = Math.max(1, Math.ceil(len / sampleRate * hz));
  const out = new Float32Array(bins);
  const per = sampleRate / hz;
  for (let b = 0; b < bins; b++) {
    const start = Math.floor(b * per);
    const end = Math.min(len, Math.floor((b + 1) * per));
    if (end <= start) continue;
    let sum = 0;
    for (let c = 0; c < channels.length; c++) {
      const data = channels[c];
      for (let i = start; i < end; i++) sum += data[i] * data[i];
    }
    out[b] = Math.sqrt(sum / ((end - start) * channels.length));
  }
  return out;
}

/* Posição do áudio novo (em segundos do arquivo de áudio) que corresponde a
 * um instante do vídeo. Mesma convenção de aps-video-sync.js:
 * videoTime = offsetSeconds + externalTime / rate. */
export function externalTimeAt(videoTime, offsetSeconds, rate = 1) {
  return (videoTime - offsetSeconds) * rate;
}

/* Roda o motor de sincronização e traduz o resultado para a tela do editor.
 * reference = envelope do áudio original do vídeo; external = envelope do
 * áudio novo escolhido. Nunca lança: devolve ok:false com o motivo. */
export function syncFromEnvelopes(reference, external, opts = {}) {
  let r;
  try {
    r = analyzeAlignment(reference, external, opts);
  } catch (e) {
    return { ok: false, offsetSeconds: 0, rate: 1, confidence: 0, message: e && e.message ? e.message : 'Não foi possível analisar os dois áudios.' };
  }
  if (!r || !r.accepted) {
    return { ok: false, offsetSeconds: 0, rate: 1, confidence: r && Number.isFinite(r.confidence) ? r.confidence : 0,
      message: (r && r.reason) || 'Não encontrei um ponto comum confiável entre o vídeo e o áudio. Use o ajuste manual.' };
  }
  return { ok: true, offsetSeconds: r.offsetSeconds, rate: Number.isFinite(r.rate) && r.rate > 0 ? r.rate : 1,
    confidence: r.confidence, driftSeconds: r.driftSeconds || 0, shortClip: !!r.shortClip,
    message: 'Sincronização encontrada.' };
}

/* Texto curto e honesto do deslocamento, para a pessoa entender o que a IA fez. */
export function describeOffset(offsetSeconds) {
  const v = Math.abs(offsetSeconds);
  const t = formatSeconds(v);
  if (v < 0.02) return 'O áudio novo já começa junto com o vídeo.';
  if (offsetSeconds > 0) return 'O áudio novo entra ' + t + ' depois do começo do vídeo.';
  return 'O áudio novo está adiantado: ele começa já no ponto ' + t + ' da música.';
}

export function clampNumber(v, min, max) {
  v = Number(v);
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

/* Normaliza o corte: início/fim dentro do vídeo e pelo menos 0,5 s de trecho. */
export function clampTrim(videoDuration, start, end) {
  const dur = Math.max(0, Number(videoDuration) || 0);
  let s = clampNumber(start, 0, dur);
  let e = end === undefined || end === null ? dur : clampNumber(end, 0, dur);
  if (e - s < 0.5) {
    if (s + 0.5 <= dur) e = s + 0.5;
    else { s = Math.max(0, dur - 0.5); e = dur; }
  }
  return { start: s, end: e, duration: e - s };
}

/* Predefinições dos botões de mistura. Os controles deslizantes podem
 * refinar depois; a predefinição só posiciona os dois volumes. */
export const MIX_PRESETS = {
  substituir: { novo: 1, original: 0, label: 'Só o áudio novo' },
  misturar: { novo: 0.9, original: 0.5, label: 'Misturar os dois' },
  fundo: { novo: 1, original: 0.25, label: 'Original baixinho ao fundo' },
  original: { novo: 0, original: 1, label: 'Só o som original' },
};
export function presetGains(mode) {
  const p = MIX_PRESETS[mode] || MIX_PRESETS.substituir;
  return { novo: p.novo, original: p.original };
}

/* Plano completo da exportação: o que entra, onde o áudio novo cai no trecho
 * cortado, quanto de silêncio sobra e quais avisos a tela deve mostrar.
 * Tudo em segundos da linha de saída (0 = início do vídeo já cortado). */
export function buildExportPlan({ videoDuration, audioDuration, offsetSeconds = 0, rate = 1, trimStart = 0, trimEnd, volNovo = 1, volOriginal = 0 } = {}) {
  const trim = clampTrim(videoDuration, trimStart, trimEnd);
  const outDuration = trim.duration;
  const safeRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
  const extStart = externalTimeAt(trim.start, offsetSeconds, safeRate);
  const extEnd = externalTimeAt(trim.end, offsetSeconds, safeRate);
  const audioDelay = extStart < 0 ? -extStart / safeRate : 0;
  const audioFrom = Math.max(0, extStart);
  const hasAudioFile = Number.isFinite(audioDuration) && audioDuration > 0;
  const audioAvailable = hasAudioFile ? Math.max(0, Math.min(extEnd, audioDuration) - audioFrom) : 0;
  const audioOutSpan = audioAvailable / safeRate;
  const tailSilence = Math.max(0, outDuration - audioDelay - audioOutSpan);
  const warnings = [];
  if (volNovo > 0 && !hasAudioFile) warnings.push('Nenhum áudio novo foi escolhido.');
  if (volNovo > 0 && hasAudioFile && audioAvailable <= 0) warnings.push('O áudio novo não cai dentro do trecho escolhido. Ajuste a sincronização ou mude o corte.');
  if (volNovo > 0 && audioDelay > 0.05) warnings.push('O começo do vídeo fica ' + formatSeconds(audioDelay) + ' sem o áudio novo (ele entra depois, como foi sincronizado).');
  if (volNovo > 0 && tailSilence > 0.05 && audioAvailable > 0) warnings.push('O áudio novo acaba ' + formatSeconds(tailSilence) + ' antes do fim do vídeo.');
  if (volNovo <= 0 && volOriginal <= 0) warnings.push('Os dois volumes estão em zero: o vídeo sairia mudo.');
  return { trim, outDuration, audioDelay, audioFrom, audioAvailable, audioOutSpan, tailSilence,
    gains: { novo: clampNumber(volNovo, 0, 1), original: clampNumber(volOriginal, 0, 1) }, warnings };
}

/* Formatos de gravação/exportação, na ordem de preferência. MP4 primeiro
 * (arquivo que todo celular abre); WebM é o reserva honesto. */
export const RECORDER_CANDIDATES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
];
export function pickRecorderMime(isSupported) {
  if (typeof isSupported !== 'function') return null;
  for (const mime of RECORDER_CANDIDATES) {
    let ok = false;
    try { ok = !!isSupported(mime); } catch { ok = false; }
    if (ok) {
      const mp4 = mime.startsWith('video/mp4');
      return { mime, ext: mp4 ? 'mp4' : 'webm', formatLabel: mp4 ? 'MP4' : 'WebM' };
    }
  }
  return null;
}

/* Dimensões de saída: mantém a proporção e limita o lado maior (celular
 * simples trava tentando codificar 4K em tempo real). Sempre par. */
export function outputSize(width, height, maxSide = 1920) {
  let w = Math.max(2, Math.round(Number(width) || 0));
  let h = Math.max(2, Math.round(Number(height) || 0));
  if (!w || !h) return { width: 1280, height: 720 };
  const scale = Math.min(1, maxSide / Math.max(w, h));
  w = Math.max(2, Math.round(w * scale / 2) * 2);
  h = Math.max(2, Math.round(h * scale / 2) * 2);
  return { width: w, height: h };
}

export function formatTime(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  const m = Math.floor(s / 60);
  return m + ':' + String(s % 60).padStart(2, '0');
}

export function formatSeconds(seconds) {
  const v = Math.abs(Number(seconds) || 0);
  if (v < 60) return v.toFixed(v < 10 ? 2 : 1).replace('.', ',') + ' s';
  return formatTime(v);
}
