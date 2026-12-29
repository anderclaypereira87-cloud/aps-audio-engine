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

/* Traduz um resultado do motor (analyzeAlignment ou o reconhecimento
 * musical da Central de Mídia) para o formato da tela do editor. */
export function normalizeAlignment(r) {
  if (!r || !r.accepted) {
    return { ok: false, offsetSeconds: 0, rate: 1, confidence: r && Number.isFinite(r.confidence) ? r.confidence : 0,
      message: (r && r.reason) || 'Não encontrei um ponto comum confiável entre o vídeo e o áudio. Use o ajuste manual.' };
  }
  return { ok: true, offsetSeconds: r.offsetSeconds, rate: Number.isFinite(r.rate) && r.rate > 0 ? r.rate : 1,
    confidence: r.confidence, driftSeconds: r.driftSeconds || 0, shortClip: !!r.shortClip,
    message: 'Sincronização encontrada.' };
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
  return normalizeAlignment(r);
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

/* ================= v2: cortes do meio, velocidade e quadro a quadro ====== */

/* Trecho mínimo que pode ser cortado do meio (e trecho mínimo que precisa
 * sobrar de vídeo aproveitável depois dos cortes). */
export const MIN_CUT_SECONDS = 0.1;
export const MIN_KEPT_SECONDS = 0.5;

/* Normaliza os trechos cortados do meio: prende cada um dentro de
 * [rangeStart, rangeEnd], descarta os inválidos (fim <= início ou menor
 * que MIN_CUT_SECONDS), ordena pelo início e funde os que se sobrepõem
 * ou encostam um no outro. Devolve trechos limpos, sem sobreposição. */
export function normalizeCuts(cuts, rangeStart, rangeEnd) {
  const lo = Math.min(rangeStart, rangeEnd);
  const hi = Math.max(rangeStart, rangeEnd);
  const list = [];
  for (const c of Array.isArray(cuts) ? cuts : []) {
    if (!c) continue;
    const s = clampNumber(c.start, lo, hi);
    const e = clampNumber(c.end, lo, hi);
    if (e - s >= MIN_CUT_SECONDS) list.push({ start: s, end: e });
  }
  list.sort((a, b) => a.start - b.start || a.end - b.end);
  const out = [];
  for (const c of list) {
    const last = out[out.length - 1];
    if (last && c.start <= last.end + 1e-9) {
      if (c.end > last.end) last.end = c.end;
    } else {
      out.push({ start: c.start, end: c.end });
    }
  }
  return out;
}

/* Os pedaços do vídeo que FICAM: o trim menos os trechos cortados. */
export function keptSegments(trim, cuts) {
  const norm = normalizeCuts(cuts, trim.start, trim.end);
  const segs = [];
  let cur = trim.start;
  for (const c of norm) {
    if (c.start > cur) segs.push({ start: cur, end: c.start, duration: c.start - cur });
    cur = Math.max(cur, c.end);
  }
  if (trim.end > cur) segs.push({ start: cur, end: trim.end, duration: trim.end - cur });
  return segs;
}

/* Duração total que sobra depois dos cortes (segundos do vídeo original). */
export function keptDuration(trim, cuts) {
  return keptSegments(trim, cuts).reduce((acc, s) => acc + s.duration, 0);
}

/* O corte que contém o instante v (início dentro, fim fora), ou null. */
export function cutAt(v, cuts) {
  for (const c of cuts || []) {
    if (v >= c.start && v < c.end) return c;
  }
  return null;
}

/* Velocidade do vídeo: faixa fina em torno de 1× — é o vídeo que estica ou
 * encolhe para casar com a música, que não muda de andamento. */
export const SPEED_MIN = 0.9;
export const SPEED_MAX = 1.1;
export function clampSpeed(v) {
  v = Number(v);
  if (!Number.isFinite(v) || v <= 0) return 1;
  return Math.min(SPEED_MAX, Math.max(SPEED_MIN, v));
}
export function describeSpeed(speed) {
  const s = clampSpeed(speed);
  const pct = Math.round((s - 1) * 1000) / 10;
  if (Math.abs(pct) < 0.05) return 'Velocidade normal (1,00×): o vídeo anda no ritmo dele.';
  const num = String(Math.abs(pct).toFixed(1)).replace('.', ',');
  return pct > 0
    ? 'Vídeo ' + num + '% mais rápido: ele encolhe para alcançar a música.'
    : 'Vídeo ' + num + '% mais devagar: ele estica para esperar a música.';
}

/* Mapa tempo do vídeo → tempo do vídeo final. Instante dentro de um corte
 * (ou fora do trim) não existe no vídeo final: devolve null. */
export function videoToOutput(v, trim, cuts, speed = 1) {
  const s = clampSpeed(speed);
  if (!Number.isFinite(v) || v < trim.start || v > trim.end) return null;
  const norm = normalizeCuts(cuts, trim.start, trim.end);
  if (cutAt(v, norm)) return null;
  let removed = 0;
  for (const c of norm) {
    if (c.end <= v) removed += c.end - c.start;
    else break;
  }
  return (v - trim.start - removed) / s;
}

/* Mapa inverso: tempo do vídeo final → tempo do vídeo original. */
export function outputToVideo(o, trim, cuts, speed = 1) {
  const s = clampSpeed(speed);
  const segs = keptSegments(trim, cuts);
  if (!segs.length) return trim.start;
  let rest = Math.max(0, Number(o) || 0) * s;
  for (const seg of segs) {
    if (rest < seg.duration) return seg.start + rest;
    rest -= seg.duration;
  }
  const last = segs[segs.length - 1];
  return last.end;
}

/* Quadro a quadro: um quadro ≈ 1/30 s. Avança ou volta exatamente um
 * quadro a partir do instante atual, sem sair do vídeo. */
export const FRAME_SECONDS = 1 / 30;
export function stepFrame(time, dir, duration, fps = 30) {
  const step = 1 / (Number.isFinite(fps) && fps > 0 ? fps : 30);
  const dur = Math.max(0, Number(duration) || 0);
  return clampNumber((Number(time) || 0) + (dir < 0 ? -step : step), 0, dur);
}
export function frameIndexAt(time, fps = 30) {
  const f = Number.isFinite(fps) && fps > 0 ? fps : 30;
  return Math.max(0, Math.round((Number(time) || 0) * f));
}

/* Tempo com centésimos, para conferir o quadro exato: "1:05,43". */
export function formatTimePrecise(seconds) {
  const v = Math.max(0, Number(seconds) || 0);
  const m = Math.floor(v / 60);
  const s = v - m * 60;
  return m + ':' + s.toFixed(2).padStart(5, '0').replace('.', ',');
}

/* ============ Leitura do som do vídeo: a cadeia de caminhos =============
 * Caminho principal (o provado, o mesmo da Central de Mídia): Mediabunny +
 * WebCodecs em fluxo (central-media/media-io.js, readEnvelope) — lê vídeos
 * que o decode direto não abre, como o MOV de iPhone que falhou neste
 * editor no Android e no Safari (teste do dono em 29/12/2026; na Central,
 * o mesmo vídeo sincronizou). Se o principal falhar, o editor tenta o
 * decode direto do navegador e, por último, extrair a trilha de som no
 * próprio aparelho (aps-video-extract.js, ffmpeg.wasm sob demanda). */

/* Vale tentar a extração quando a leitura direta falha? Só faz sentido
 * para arquivo que parece vídeo (tipo video/* ou extensão conhecida). */
export function shouldTryExtraction(fileLike) {
  if (!fileLike) return false;
  const type = String(fileLike.type || '').toLowerCase();
  if (type.startsWith('video/')) return true;
  const name = String(fileLike.name || '').toLowerCase();
  return /\.(mp4|mov|m4v|webm|mkv|avi|3gp|mts|m2ts)$/.test(name);
}

/* Como o som do vídeo foi lido, em linguagem da tela:
 * 'principal' é a leitura da Central de Mídia (Mediabunny/WebCodecs, em
 * fluxo) — o caminho provado do APS; 'alternativo' é o decode direto do
 * navegador; 'extraido' é o conversor ffmpeg.wasm no próprio aparelho. */
export function audioReadViaText(via) {
  if (via === 'extraido') return 'O som do vídeo foi lido pelo conversor alternativo, no seu aparelho.';
  if (via === 'alternativo') return 'O som do vídeo foi lido pelo caminho alternativo (leitura direta do navegador).';
  return 'O som do vídeo foi lido pelo caminho principal, o mesmo da Central de Mídia.';
}

/* Todos os caminhos falharam: o motivo provável e a saída manual, sem
 * prometer o que o aparelho não entregou. */
export function audioReadFailureMessage() {
  return 'Não consegui ler o som deste vídeo em nenhum caminho — nem o principal, nem os alternativos. ' +
    'O formato dele provavelmente não é lido neste aparelho — ou o vídeo não tem som gravado. ' +
    'A sincronização automática fica indisponível para este arquivo: use o ajuste manual, o quadro a quadro e a prévia até casar.';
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
 * Tudo em segundos da linha de saída (0 = início do vídeo já cortado).
 * v2: `cuts` remove trechos do meio — do vídeo E da trilha, pelo mesmo mapa
 * (a música acompanha o vídeo pelo mapa de cortes) — e `speed` estica ou
 * encolhe o vídeo: a música é a referência, não muda de andamento, e avança
 * `rate` por segundo de SAÍDA, como na v1. */
export function buildExportPlan({ videoDuration, audioDuration, offsetSeconds = 0, rate = 1, trimStart = 0, trimEnd, cuts = [], speed = 1, volNovo = 1, volOriginal = 0 } = {}) {
  const trim = clampTrim(videoDuration, trimStart, trimEnd);
  const normCuts = normalizeCuts(cuts, trim.start, trim.end);
  const segments = keptSegments(trim, normCuts);
  const kept = segments.reduce((acc, s) => acc + s.duration, 0);
  const safeSpeed = clampSpeed(speed);
  const outDuration = kept / safeSpeed;
  const safeRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
  const firstStart = segments.length ? segments[0].start : trim.start;
  const extStart = externalTimeAt(firstStart, offsetSeconds, safeRate);
  const audioDelay = extStart < 0 ? -extStart / safeRate : 0;
  const audioFrom = Math.max(0, extStart);
  const hasAudioFile = Number.isFinite(audioDuration) && audioDuration > 0;
  /* Conteúdo da música que cai dentro do mapa que ficou (soma dos trechos
   * mantidos, já pulando os intervalos cortados): é o que se ouve de fato. */
  let audioAvailable = 0;
  if (hasAudioFile) {
    for (const seg of segments) {
      const e0 = externalTimeAt(seg.start, offsetSeconds, safeRate);
      const e1 = externalTimeAt(seg.end, offsetSeconds, safeRate);
      audioAvailable += Math.max(0, Math.min(e1, audioDuration) - Math.max(e0, audioFrom));
    }
  }
  const audioOutSpan = audioAvailable / safeRate;
  const tailSilence = Math.max(0, outDuration - audioDelay - audioOutSpan);
  const musicOverrun = Math.max(0, audioDelay + audioOutSpan - outDuration);
  const warnings = [];
  if (volNovo > 0 && !hasAudioFile) warnings.push('Nenhum áudio novo foi escolhido.');
  if (volNovo > 0 && hasAudioFile && audioAvailable <= 0) warnings.push('O áudio novo não cai dentro do trecho escolhido. Ajuste a sincronização ou mude o corte.');
  if (volNovo > 0 && audioDelay > 0.05) warnings.push('O começo do vídeo fica ' + formatSeconds(audioDelay) + ' sem o áudio novo (ele entra depois, como foi sincronizado).');
  if (volNovo > 0 && tailSilence > 0.05 && audioAvailable > 0) warnings.push('O áudio novo acaba ' + formatSeconds(tailSilence) + ' antes do fim do vídeo.');
  if (volNovo > 0 && hasAudioFile && musicOverrun > 0.05) warnings.push('A música passa ' + formatSeconds(musicOverrun) + ' do fim do vídeo e será cortada ali.');
  if (volNovo <= 0 && volOriginal <= 0) warnings.push('Os dois volumes estão em zero: o vídeo sairia mudo.');
  return { trim, cuts: normCuts, segments, keptDuration: kept, speed: safeSpeed, outDuration, audioDelay, audioFrom, audioAvailable, audioOutSpan, tailSilence, musicOverrun,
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
