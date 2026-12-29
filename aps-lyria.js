/* APS Audio Engine — APS Maestro, criação de música com IA.
   Aviso obrigatório: nunca apresentar o resultado como gravação original. */
import { fillEstiloSelect } from './aps-estilos-data.js';
const PROD_API = 'https://aps-lyria.aps-audio.workers.dev';
const API_BASE = (location.hostname === 'localhost' || location.hostname === '127.0.0.1')
  ? `${location.protocol}//${location.hostname}:8787`
  : PROD_API;
const NOTICE = 'APS Maestro: música gerada por IA. É uma criação nova, não a sua gravação original.';
const REF_NOTICE = 'APS Maestro: música gerada por IA. É uma criação nova inspirada na gravação, não uma edição do áudio original.';
// Limites do que é ENVIADO ao servidor de análise (o Worker confere os mesmos).
const MAX_AUDIO = 10 * 1024 * 1024;
const MAX_DURATION_SEC = 120;
// A gravação escolhida no aparelho pode ser longa: quando ela passa dos
// limites acima, o navegador prepara um trecho dela (ver [refclip]) e é o
// trecho que viaja. Só o tamanho do arquivo escolhido tem teto próprio.
const MAX_REF_INPUT = 100 * 1024 * 1024;

const $ = (id) => document.getElementById(id);

let current = null;
let objectUrl = null;
let transferring = false;
let refFile = null;
let refDuration = null;
let refSendFile = null;
let refSendName = '';
let refSendDuration = null;
let refPreparing = false;
let refDesc = null;
let refPreviewUrl = null;
let busy = false;

function setStatus(msg, isError) {
  const el = $('status');
  el.textContent = msg;
  el.classList.toggle('err', !!isError);
}

function revokeUrl() {
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl);
    objectUrl = null;
  }
}

function revokeRefPreview() {
  if (refPreviewUrl) {
    URL.revokeObjectURL(refPreviewUrl);
    refPreviewUrl = null;
  }
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.round(seconds));
  const m = Math.floor(total / 60);
  const s = String(total % 60).padStart(2, '0');
  return m + ' min ' + s + ' s';
}

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

function blobFromResult(data) {
  if (data.url) return null;
  if (!data.audioBase64) throw Error('A resposta não trouxe áudio.');
  const bin = atob(data.audioBase64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: data.mime || 'audio/mpeg' });
}

async function audioBlob() {
  if (!current) throw Error('Gere uma música primeiro.');
  if (current.blob) return current.blob;
  const res = await fetch(current.url);
  if (!res.ok) throw Error('Não foi possível baixar o áudio gerado.');
  const blob = await res.blob();
  if (!blob.size) throw Error('O áudio gerado veio vazio.');
  current.blob = blob;
  return blob;
}

function setBusy(on) {
  busy = on;
  $('gerar').disabled = on;
  $('analisarRef').disabled = on || !refFile;
  $('limparRef').disabled = on;
  $('refFile').disabled = on;
  if ($('fidelidade')) $('fidelidade').disabled = on;
  if ($('refDireitos')) $('refDireitos').disabled = on;
  if (on) {
    $('baixar').disabled = true;
    $('abrirDaw').disabled = true;
    $('abrirSeparador').disabled = true;
  }
}

function clearReference(keepStatus) {
  refFile = null;
  refDuration = null;
  refSendFile = null;
  refSendName = '';
  refSendDuration = null;
  refPreparing = false;
  refDesc = null;
  $('refFile').value = '';
  $('refFileInfo').hidden = true;
  $('refPreview').hidden = true;
  $('refPreview').removeAttribute('src');
  $('refResult').hidden = true;
  $('refDesc').replaceChildren();
  $('refLetraBox').hidden = true;
  $('refLetra').textContent = '';
  $('analisarRef').disabled = true;
  revokeRefPreview();
  if (!keepStatus) setStatus('A referência foi removida. Você pode criar uma música só com o texto, ou enviar outro áudio.');
}

// [refdesc:inicio]
// Linhas da descrição da referência e o rótulo da voz: funções puras, para a
// tela e os testes montarem exatamente a mesma visão que a pessoa vê.
const VOZ_ROTULOS = {
  masculina: 'Masculina',
  feminina: 'Feminina',
  dueto: 'Dueto (homem e mulher)',
  coro: 'Coro / várias vozes',
  'sem-voz': 'Sem voz cantada (instrumental)'
};

function vozRotulo(voz) {
  return VOZ_ROTULOS[voz] || '';
}

function descRows(desc) {
  return [
    ['Gênero', desc.genero],
    ['Andamento', desc.bpm ? desc.bpm + ' BPM' : ''],
    ['Tom ou clima', [desc.tom, desc.clima].filter(Boolean).join(' · ')],
    ['Voz', vozRotulo(desc.voz)],
    ['Instrumentos', Array.isArray(desc.instrumentos) ? desc.instrumentos.join(', ') : ''],
    ['Estrutura', desc.estrutura],
    ['Harmonia', desc.acordes],
    ['Groove', desc.groove],
    ['Mixagem', desc.caracterMix],
    ['Resumo', desc.resumo]
  ];
}
// [refdesc:fim]

function showDescription(desc) {
  const dl = $('refDesc');
  dl.replaceChildren();
  for (const [label, value] of descRows(desc)) {
    if (!value) continue;
    const dt = document.createElement('dt');
    dt.textContent = label;
    const dd = document.createElement('dd');
    dd.textContent = value;
    dl.append(dt, dd);
  }
  // A letra é a do trecho que a IA ouviu para analisar (o rótulo na página
  // diz isso); sem letra audível, o bloco fica escondido.
  const letra = String(desc.letra || '').trim();
  $('refLetra').textContent = letra;
  $('refLetraBox').hidden = !letra;
  $('refResult').hidden = false;
}

// [refclip:inicio]
// Trecho representativo da gravação de referência. A análise só precisa do
// ESTILO, então uma gravação longa é reduzida a um trecho de até REF_CLIP_SEC
// segundos, em mono e numa taxa baixa: o WAV resultante fica bem abaixo dos
// limites que o servidor aceita (MAX_DURATION_SEC e MAX_AUDIO).
const REF_CLIP_SEC = 100;
const REF_CLIP_RATE = 22050;

// Janela do trecho: pula a introdução (começa em 20% da gravação) e nunca
// passa do fim. Gravação mais curta que o trecho é usada inteira.
function refClipWindow(durationSec) {
  const total = Number(durationSec) || 0;
  const length = Math.min(REF_CLIP_SEC, total);
  let start = 0;
  if (total > length) start = Math.min(total * 0.2, total - length);
  return { start, length };
}

// Mistura os canais em mono e reamostra a janela para REF_CLIP_RATE.
function refClipSamples(audioBuffer, win) {
  const sr = audioBuffer.sampleRate;
  const totalFrames = Math.floor(audioBuffer.duration * sr);
  const channels = Math.max(1, audioBuffer.numberOfChannels || 1);
  const startFrame = Math.min(Math.max(0, Math.floor(win.start * sr)), Math.max(0, totalFrames - 1));
  const frameCount = Math.max(1, Math.min(Math.floor(win.length * sr), totalFrames - startFrame));
  const mono = new Float32Array(frameCount);
  for (let c = 0; c < channels; c++) {
    const data = audioBuffer.getChannelData(c);
    for (let i = 0; i < frameCount; i++) mono[i] += data[startFrame + i] / channels;
  }
  const outLen = Math.max(1, Math.round((frameCount * REF_CLIP_RATE) / sr));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = (i * sr) / REF_CLIP_RATE;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    const a = mono[Math.min(i0, frameCount - 1)];
    const b = mono[Math.min(i0 + 1, frameCount - 1)];
    out[i] = a + (b - a) * frac;
  }
  return out;
}

// Codifica amostras mono em WAV PCM de 16 bits.
function encodeWavMono(samples, sampleRate) {
  const dataSize = samples.length * 2;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  const tag = (off, s) => { for (let i = 0; i < s.length; i++) bytes[off + i] = s.charCodeAt(i); };
  tag(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, 'data');
  view.setUint32(40, dataSize, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return bytes;
}
// [refclip:fim]

// Prepara o que será enviado ao servidor: a gravação original quando ela já
// cabe nos limites, ou um trecho WAV dela quando é longa ou pesada.
async function prepareReferenceSend(file, duration) {
  if (duration <= MAX_DURATION_SEC && file.size <= MAX_AUDIO) {
    return { file, name: file.name || 'referencia.wav', duration, clip: null };
  }
  const win = refClipWindow(duration);
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) throw new Error('sem-webaudio');
  const ctx = new AC();
  try {
    if (ctx.state === 'suspended') { try { await ctx.resume(); } catch { /* segue */ } }
    const raw = await file.arrayBuffer();
    const buffer = await ctx.decodeAudioData(raw);
    const samples = refClipSamples(buffer, win);
    const wav = encodeWavMono(samples, REF_CLIP_RATE);
    return {
      file: new Blob([wav], { type: 'audio/wav' }),
      name: 'referencia-trecho.wav',
      duration: samples.length / REF_CLIP_RATE,
      clip: win
    };
  } finally {
    if (ctx.close) { try { await ctx.close(); } catch { /* ignora */ } }
  }
}

function loadRefFile(file) {
  refDesc = null;
  $('refResult').hidden = true;
  $('refDesc').replaceChildren();
  $('refLetraBox').hidden = true;
  $('refLetra').textContent = '';
  if (!file) {
    clearReference(true);
    setStatus('O limite do estúdio é de 20 músicas por dia. A referência, no plano premium, analisa no máximo 15 gravações por dia.');
    return;
  }
  if (file.size > MAX_REF_INPUT) {
    clearReference(true);
    setStatus('O arquivo passa de 100 MB, grande demais para preparar a análise neste aparelho. Exporte um MP3 da gravação.', true);
    return;
  }
  refFile = file;
  revokeRefPreview();
  refPreviewUrl = URL.createObjectURL(file);
  const preview = $('refPreview');
  preview.src = refPreviewUrl;
  preview.hidden = false;
  $('refFileInfo').hidden = false;
  $('refFileInfo').textContent = 'Carregando ' + file.name + ' (' + formatSize(file.size) + ')…';
  $('analisarRef').disabled = true;
  const done = () => {
    const dur = preview.duration;
    if (!Number.isFinite(dur) || dur <= 0) {
      clearReference(true);
      setStatus('Não foi possível ler a duração deste arquivo. Tente um MP3 ou WAV.', true);
      return;
    }
    if (dur < 1) {
      clearReference(true);
      setStatus('O áudio é curto demais. Envie uma gravação de pelo menos 1 segundo.', true);
      return;
    }
    refDuration = dur;
    void prepararEnvio(file, dur);
  };
  if (Number.isFinite(preview.duration) && preview.duration > 0) done();
  else preview.onloadedmetadata = done;
  preview.onerror = () => {
    clearReference(true);
    setStatus('Este arquivo de áudio não pôde ser lido. Tente MP3, WAV, M4A, OGG ou FLAC.', true);
  };
}

// Decide o que viaja para o servidor e avisa a pessoa quando um trecho da
// gravação longa será usado. Roda uma vez por arquivo escolhido.
async function prepararEnvio(file, dur) {
  refPreparing = true;
  refSendFile = null;
  refSendName = '';
  refSendDuration = null;
  $('analisarRef').disabled = true;
  const longa = dur > MAX_DURATION_SEC || file.size > MAX_AUDIO;
  $('refFileInfo').textContent = file.name + ' · ' + formatDuration(dur) + ' · ' + formatSize(file.size) + (longa ? '. Preparando um trecho dela para a análise…' : '');
  if (longa) setStatus('A gravação é longa. Estou preparando um trecho dela para a IA ouvir o estilo…');
  try {
    const send = await prepareReferenceSend(file, dur);
    if (refFile !== file) return; // a pessoa trocou de arquivo no meio do preparo
    refSendFile = send.file;
    refSendName = send.name;
    refSendDuration = send.duration;
    refPreparing = false;
    $('refFileInfo').textContent = file.name + ' · ' + formatDuration(dur) + ' · ' + formatSize(file.size) + '. ' + (send.clip
      ? 'A IA vai ouvir um trecho de ' + formatDuration(send.clip.length) + ' a partir de ' + formatDuration(send.clip.start) + ' para captar o estilo, e criar uma música nova inspirada nela, não uma edição.'
      : 'A IA vai criar uma música nova inspirada nela, não uma edição.');
    $('analisarRef').disabled = busy;
    setStatus('Referência pronta. Você pode ouvir a descrição ou já criar a música inspirada.');
  } catch (e) {
    if (refFile !== file) return;
    refPreparing = false;
    clearReference(true);
    setStatus('Não consegui preparar esta gravação para a análise neste aparelho. Tente um MP3, WAV, M4A, OGG ou FLAC — ou envie um trecho de até 2 minutos.', true);
  }
}

const FIDELIDADE_HINTS = {
  1: 'A IA usa a gravação só como inspiração e pode inventar bastante no arranjo.',
  2: 'A IA segue o estilo, um andamento próximo e os instrumentos principais, mas pode variar o arranjo.',
  3: 'A IA tenta seguir de perto o andamento, o tom, os instrumentos e a estrutura. Mesmo assim, o resultado é uma música nova, não a sua gravação editada.'
};

const FIDELIDADE_LEVEL = { 1: 'baixa', 2: 'media', 3: 'alta' };

function fidelidadeLevel() {
  const n = Number($('fidelidade')?.value || 3);
  return FIDELIDADE_LEVEL[n] || 'alta';
}

function updateFidelidadeHint() {
  const el = $('fidelidade');
  const hint = $('fidelidadeHint');
  if (!el || !hint) return;
  const n = Number(el.value || 3);
  el.setAttribute('aria-valuenow', String(n));
  hint.textContent = FIDELIDADE_HINTS[n] || FIDELIDADE_HINTS[3];
}

function formFields() {
  return {
    prompt: $('prompt').value.replace(/\s+/g, ' ').trim(),
    estilo: $('estilo').value,
    letra: $('letra').value.trim(),
    modo: $('modo').value === 'completa' ? 'completa' : 'clip',
    fidelidade: fidelidadeLevel(),
    direitos: !!$('refDireitos')?.checked
  };
}

async function analisar() {
  if (busy || transferring) return;
  if (!refFile) {
    setStatus('Escolha primeiro uma gravação.', true);
    return;
  }
  if (refPreparing || !refSendFile) {
    setStatus('Ainda estou preparando a gravação para a análise. Espere um instante.', true);
    return;
  }
  const fields = formFields();
  if (!fields.direitos) {
    setStatus('Para usar uma gravação de referência, confirme que ela é sua ou que você tem o direito de usá-la.', true);
    return;
  }
  setBusy(true);
  setStatus('A IA está ouvindo a sua gravação para descrever o estilo…');
  try {
    const body = new FormData();
    body.append('audio', refSendFile, refSendName || 'referencia.wav');
    body.append('prompt', fields.prompt);
    body.append('estilo', fields.estilo);
    body.append('letra', fields.letra);
    body.append('modo', fields.modo);
    body.append('fidelidade', fields.fidelidade);
    body.append('direitos', fields.direitos ? '1' : '0');
    body.append('duracao', String(refSendDuration || ''));
    body.append('gerar', '0');
    const res = await fetch(API_BASE + '/referencia', { method: 'POST', body });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw Error(data.error || 'Não foi possível analisar a gravação.');
    refDesc = data.descricao;
    showDescription(refDesc);
    setStatus('Descrição pronta. Isto não altera a sua gravação. Se gostar, toque em Criar música para gerar uma música nova inspirada nela.');
  } catch (e) {
    setStatus(e.message || 'Não foi possível analisar a gravação.', true);
  } finally {
    setBusy(false);
  }
}

async function applyGenerated(data, fallbackName) {
  revokeUrl();
  const localBlob = blobFromResult(data);
  const fromRef = !!(data.fromRef || refDesc || refFile);
  current = {
    id: data.id,
    url: data.url || null,
    mime: data.mime || 'audio/mpeg',
    lyrics: data.lyrics || '',
    notice: data.notice || (fromRef ? REF_NOTICE : NOTICE),
    name: (fallbackName || 'musica-ia').replace(/[^\w À-ÿ.-]+/g, ' ').trim() || 'musica-ia',
    blob: localBlob,
    fromRef
  };
  if (!current.blob && current.url) {
    const fetched = await fetch(current.url);
    if (!fetched.ok) throw Error('A música foi criada, mas não deu para carregar o áudio.');
    current.blob = await fetched.blob();
  }
  if (current.blob) objectUrl = URL.createObjectURL(current.blob);
  const player = $('player');
  player.src = objectUrl || current.url;
  player.hidden = false;
  $('notice').textContent = current.notice;
  if (current.lyrics && current.lyrics !== '<instrumental>') {
    $('lyrics').textContent = current.lyrics;
    $('lyricsBox').hidden = false;
  } else {
    $('lyricsBox').hidden = true;
  }
  $('baixar').disabled = false;
  $('abrirDaw').disabled = false;
  $('abrirSeparador').disabled = false;
  setStatus(fromRef
    ? 'Pronto. Isto é uma música nova gerada por IA, inspirada na sua gravação, e não a sua gravação editada.'
    : 'Pronto. Isto é uma música gerada por IA, não uma gravação original.');
}

async function gerar() {
  if (busy || transferring) return;
  const fields = formFields();
  const usingRef = !!(refFile || refDesc);
  if (!usingRef && fields.prompt.length < 8) {
    setStatus('Escreva o que você quer ouvir, com ritmo, instrumentos e clima.', true);
    return;
  }
  if (usingRef && !fields.direitos) {
    setStatus('Para usar uma gravação de referência, confirme que ela é sua ou que você tem o direito de usá-la.', true);
    return;
  }
  // [maestro-cota:inicio]
  // Cobrança do Maestro (decisão do dono de 28/12/2026, revogando a de
  // "Maestro sem cobrança"): gerar usa a cota 'musicas' do plano —
  // conferir ANTES de gerar (sem login ou sem cota, o módulo já mostra o
  // bloqueio com a saída de upgrade) e debitar DEPOIS do sucesso, em
  // chargeMaestroQuota(). A análise de referência (analisar) NÃO passa
  // por aqui: ela não consome cota. Os tetos globais do servidor
  // (20 gerações/dia, 15 análises/dia) seguem valendo por cima.
  const quotaMod = window.APSMaestroQuota;
  if (quotaMod && quotaMod.ensureStart) {
    const gate = await quotaMod.ensureStart();
    if (!gate.ok) {
      setStatus(gate.message || 'Não foi possível verificar suas músicas do plano agora.', true);
      return;
    }
  }
  // [maestro-cota:fim]
  setBusy(true);
  const wait = fields.modo === 'completa'
    ? 'Criando a música completa… isso pode levar cerca de um minuto.'
    : 'Criando o clipe de 30 segundos…';
  setStatus(usingRef ? 'Criando uma música nova inspirada na sua gravação. Isto não edita o áudio original. ' + wait : wait);
  $('player').hidden = true;
  $('lyricsBox').hidden = true;
  try {
    let res;
    if (refDesc) {
      res = await fetch(API_BASE + '/gerar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...fields, referencia: refDesc, fidelidade: fields.fidelidade, direitos: fields.direitos })
      });
    } else if (refFile) {
      if (refPreparing || !refSendFile) {
        setStatus('Ainda estou preparando a gravação para a análise. Espere um instante.', true);
        setBusy(false);
        return;
      }
      const body = new FormData();
      body.append('audio', refSendFile, refSendName || 'referencia.wav');
      body.append('prompt', fields.prompt);
      body.append('estilo', fields.estilo);
      body.append('letra', fields.letra);
      body.append('modo', fields.modo);
      body.append('fidelidade', fields.fidelidade);
      body.append('direitos', fields.direitos ? '1' : '0');
      body.append('duracao', String(refSendDuration || ''));
      body.append('gerar', '1');
      res = await fetch(API_BASE + '/referencia', { method: 'POST', body });
    } else {
      res = await fetch(API_BASE + '/gerar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(fields)
      });
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw Error(data.error || 'Não foi possível gerar a música.');
    if (data.descricao) {
      refDesc = data.descricao;
      showDescription(refDesc);
    }
    const nameSource = fields.prompt || refDesc?.genero || (refFile && refFile.name.replace(/\.[^.]+$/, '')) || 'musica-ia';
    await applyGenerated(data, nameSource.slice(0, 40));
    // Sucesso: a música foi entregue no player. O registro na biblioteca
    // é disparado e, quando ele assenta, debita 1 da cota 'musicas' —
    // falha na geração nunca chega aqui, então nunca debita.
    const registered = registerInLibrary(data, fields, nameSource.slice(0, 40));
    void Promise.resolve(registered).then(() => chargeMaestroQuota(), () => chargeMaestroQuota());
  } catch (e) {
    setStatus(e.message || 'Não foi possível gerar a música.', true);
  } finally {
    setBusy(false);
  }
}

// Duração da música recém-gerada, para registrar na biblioteca (sem travar a tela).
function durationOfCurrent() {
  const player = $('player');
  const now = player?.duration;
  if (Number.isFinite(now) && now > 0) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = () => {
      const d = player?.duration;
      resolve(Number.isFinite(d) && d > 0 ? d : null);
    };
    const timer = setTimeout(done, 2500);
    player?.addEventListener('loadedmetadata', () => { clearTimeout(timer); done(); }, { once: true });
  });
}

// Débito da cota 'musicas' após a geração bem-sucedida (ver o portão em
// gerar()). Nunca lança e nunca atrapalha a música já entregue; reabrir
// ou baixar da biblioteca NÃO passa por aqui — não há débito em dobro.
async function chargeMaestroQuota() {
  try {
    const q = window.APSMaestroQuota;
    if (q && q.chargeGeneration) await q.chargeGeneration();
  } catch { /* o débito é acréscimo; a música já é do usuário */ }
}

// Biblioteca "Minhas músicas": registra a geração para o usuário logado.
// Silencioso e sem bloquear: se não houver login ou a biblioteca falhar,
// a geração continua valendo normalmente (ouvir/baixar na hora).
async function registerInLibrary(data, fields, nameSource) {
  try {
    if (!window.APSMaestroLibrary || !data.id) return;
    const durationSec = await durationOfCurrent();
    await window.APSMaestroLibrary.register({
      id: data.id,
      url: data.url || null,
      mime: data.mime || 'audio/mpeg',
      size: data.size || null,
      model: data.model || '',
      modo: fields.modo,
      prompt: fields.prompt,
      lyrics: data.lyrics || fields.letra || '',
      estilo: fields.estilo,
      titleSource: nameSource,
      fromRef: !!data.fromRef,
      durationSec
    });
  } catch { /* biblioteca é acréscimo; nunca atrapalha a geração */ }
}

async function baixar() {
  try {
    const blob = await audioBlob();
    const a = document.createElement('a');
    const href = URL.createObjectURL(blob);
    a.href = href;
    a.download = current.name + (blob.type.includes('wav') ? '.wav' : '.mp3');
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 2000);
    setStatus(current.fromRef
      ? 'Download iniciado. Lembrete: é uma música nova gerada por IA, inspirada na sua gravação, não o áudio original.'
      : 'Download iniciado no aparelho. Lembrete: música gerada por IA, não a sua gravação original.');
  } catch (e) {
    setStatus(e.message || 'Não foi possível baixar.', true);
  }
}

// Núcleo da abertura na DAW, reutilizado pela música atual e pela biblioteca.
// Lança erro em caso de falha; quem chama cuida da mensagem.
async function openSongInDaw(song) {
  if (!window.indexedDB) throw Error('Este navegador não permite a transferência automática.');
  const blob = song.blob;
  if (!blob) throw Error('Áudio não carregado.');
  const ext = (blob.type || song.mime || '').includes('wav') ? 'wav' : 'mp3';
  const suffix = song.fromRef ? ' (APS Maestro IA inspirada)' : ' (APS Maestro IA)';
  const stems = [{
    id: 'other',
    name: song.name + '.' + ext,
    type: blob.type || 'audio/mpeg',
    blob
  }];
  const db = await new Promise((resolve, reject) => {
    const r = indexedDB.open('aps-stems-transfer-v1', 1);
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains('sessions')) r.result.createObjectStore('sessions');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  try {
    const row = {
      id: Date.now() + '-' + Math.random().toString(36).slice(2),
      name: song.name + suffix,
      stems,
      createdAt: Date.now()
    };
    await new Promise((resolve, reject) => {
      const tx = db.transaction('sessions', 'readwrite');
      tx.objectStore('sessions').put(row, 'latest');
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || Error('Não foi possível salvar a música para abrir no estúdio.'));
    });
  } finally {
    db.close();
  }
  location.href = './daw.html?modulo=gravacao&importStems=1&v=455';
}

async function abrirDaw() {
  if (transferring) return;
  transferring = true;
  $('abrirDaw').disabled = true;
  $('baixar').disabled = true;
  $('abrirSeparador').disabled = true;
  setStatus('Abrindo a música na DAW de gravação…');
  try {
    const blob = await audioBlob();
    await openSongInDaw({ name: current.name, blob, mime: current.mime, fromRef: current.fromRef });
  } catch (e) {
    setStatus('Não foi possível abrir na DAW: ' + (e.message || 'tente novamente. Você ainda pode baixar o arquivo.'), true);
    transferring = false;
    $('abrirDaw').disabled = false;
    $('baixar').disabled = false;
    $('abrirSeparador').disabled = false;
  }
}

const SEPARATOR_MAX_SECONDS = 300;

function songDuration() {
  const dur = $('player')?.duration;
  return Number.isFinite(dur) && dur > 0 ? dur : null;
}

// Núcleo da abertura no separador, reutilizado pela música atual e pela biblioteca.
async function openSongInSeparator(song) {
  if (!window.indexedDB) throw Error('Este navegador não permite a transferência automática.');
  const blob = song.blob;
  if (!blob) throw Error('Áudio não carregado.');
  const ext = (blob.type || song.mime || '').includes('wav') ? 'wav' : 'mp3';
  const duration = song.duration ?? null;
  const db = await new Promise((resolve, reject) => {
    const r = indexedDB.open('aps-separator-handoff-v1', 1);
    r.onupgradeneeded = () => {
      if (!r.result.objectStoreNames.contains('sessions')) r.result.createObjectStore('sessions');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  try {
    const row = {
      id: Date.now() + '-' + Math.random().toString(36).slice(2),
      name: song.name + '.' + ext,
      type: blob.type || 'audio/mpeg',
      blob,
      url: song.url || null,
      duration,
      source: song.fromRef ? 'lyria-referencia' : 'lyria',
      createdAt: Date.now()
    };
    await new Promise((resolve, reject) => {
      const tx = db.transaction('sessions', 'readwrite');
      tx.objectStore('sessions').put(row, 'latest');
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || Error('Não foi possível salvar a música para abrir no separador.'));
    });
  } finally {
    db.close();
  }
  location.href = './separador.html?importAudio=1&v=455';
}

async function abrirSeparador() {
  if (transferring) return;
  transferring = true;
  $('abrirSeparador').disabled = true;
  $('abrirDaw').disabled = true;
  $('baixar').disabled = true;
  setStatus('Abrindo a música no separador…');
  try {
    const blob = await audioBlob();
    const duration = songDuration();
    await openSongInSeparator({ name: current.name, blob, mime: current.mime, fromRef: current.fromRef, url: current.url || null, duration });
    if (duration && duration > SEPARATOR_MAX_SECONDS) {
      setStatus('Esta música tem ' + formatDuration(duration) + '. O separador usa no máximo 5 minutos por vez. Abrindo mesmo assim para você escolher o trecho.');
    }
  } catch (e) {
    setStatus('Não foi possível abrir no separador: ' + (e.message || 'tente novamente. Você ainda pode baixar o arquivo.'), true);
    transferring = false;
    $('abrirSeparador').disabled = false;
    $('abrirDaw').disabled = false;
    $('baixar').disabled = false;
  }
}

// A biblioteca "Minhas músicas" (aps-maestro-library.js) usa estas ações
// para abrir uma música guardada, com o mesmo caminho da música atual.
window.APSMaestroActions = {
  openInDaw: (song) => openSongInDaw(song),
  openInSeparator: (song) => openSongInSeparator(song)
};

function init() {
  fillEstiloSelect($('estilo'), { includeLivre: true, current: 'livre' });
  $('notice').textContent = NOTICE;
  $('gerar').addEventListener('click', gerar);
  $('baixar').addEventListener('click', baixar);
  $('abrirDaw').addEventListener('click', abrirDaw);
  $('abrirSeparador').addEventListener('click', abrirSeparador);
  $('analisarRef').addEventListener('click', analisar);
  $('limparRef').addEventListener('click', () => clearReference(false));
  $('refFile').addEventListener('change', (ev) => loadRefFile(ev.target.files?.[0] || null));
  if ($('fidelidade')) {
    $('fidelidade').addEventListener('input', updateFidelidadeHint);
    updateFidelidadeHint();
  }
  if (window.APSMaestroQuota && window.APSMaestroQuota.renderBalance) window.APSMaestroQuota.renderBalance();
}

init();
