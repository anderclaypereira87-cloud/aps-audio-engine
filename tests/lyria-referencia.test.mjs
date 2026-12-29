import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAX_AUDIO,
  MAX_DURATION_SEC,
  REF_DAILY,
  REF_PER_IP_HOUR,
  DAILY_GLOBAL,
  NOTICE,
  REF_NOTICE,
  normalizeMime,
  sanitizeDesc,
  composeReferenceUserPrompt,
  parseFidelidade,
  parseDireitos,
  buildPrompt,
  wavDurationSeconds,
  referenceReady,
  extractJsonText,
  recifeStamp
} from '../workers/aps-lyria/lib.js';
import worker from '../workers/aps-lyria/index.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'musica-ia.html'), 'utf8');
const client = readFileSync(join(root, 'aps-lyria.js'), 'utf8');

function pcmWav(seconds = 1, sampleRate = 8000) {
  const samples = sampleRate * seconds;
  const dataSize = samples * 2;
  const buf = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  const write = (i, s) => { for (let n = 0; n < s.length; n++) bytes[i + n] = s.charCodeAt(n); };
  write(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  write(8, 'WAVE');
  write(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, 'data');
  view.setUint32(40, dataSize, true);
  return bytes;
}

test('limites de tamanho e duração permanecem apertados', () => {
  assert.equal(MAX_AUDIO, 10 * 1024 * 1024);
  assert.equal(MAX_DURATION_SEC, 120);
  assert.equal(REF_DAILY, 15);
  assert.equal(REF_PER_IP_HOUR, 3);
  assert.equal(DAILY_GLOBAL, 20);
});

test('normalizeMime aceita tipos comuns de exportação do estúdio', () => {
  assert.equal(normalizeMime('audio/mpeg', 'mix.mp3'), 'audio/mp3');
  assert.equal(normalizeMime('audio/x-wav', 'mix.wav'), 'audio/wav');
  assert.equal(normalizeMime('', 'export.m4a'), 'audio/m4a');
  assert.equal(normalizeMime('audio/ogg; codecs=opus', 'loop.ogg'), 'audio/ogg');
  assert.equal(normalizeMime('application/octet-stream', 'song.flac'), 'audio/flac');
  assert.equal(normalizeMime('text/plain', 'notes.txt'), '');
});

test('wavDurationSeconds lê um WAV PCM curto', () => {
  const dur = wavDurationSeconds(pcmWav(2, 8000));
  assert.ok(Math.abs(dur - 2) < 0.01);
  assert.equal(wavDurationSeconds(new Uint8Array([1, 2, 3])), null);
});

test('sanitizeDesc limpa campos e ignora letra se vier na resposta', () => {
  const desc = sanitizeDesc({
    genero: '  Forró pé de serra  ',
    bpm: 98.4,
    tom: 'Dó maior',
    clima: 'alegre',
    instrumentos: ['sanfona', 'zabumba', 'triângulo', '', 12],
    estrutura: 'intro 0:00-0:08 e refrão',
    acordes: 'I-V-vi-IV',
    groove: 'xote marcado no 2 e no 4',
    contornoMelodia: 'frases curtas ascendentes',
    caracterMix: 'sanfona na frente, grave da zabumba presente',
    resumo: 'Forró instrumental com sanfona e zabumba, andamento dançante.',
    eMusica: true,
    letra: 'não deve aparecer',
    lyrics: 'também não'
  });
  assert.equal(desc.genero, 'Forró pé de serra');
  assert.equal(desc.bpm, 98);
  assert.deepEqual(desc.instrumentos, ['sanfona', 'zabumba', 'triângulo']);
  assert.equal(desc.acordes, 'I-V-vi-IV');
  assert.equal(desc.groove, 'xote marcado no 2 e no 4');
  assert.equal(desc.caracterMix, 'sanfona na frente, grave da zabumba presente');
  assert.equal(desc.eMusica, true);
  assert.equal('letra' in desc, false);
  assert.equal('lyrics' in desc, false);
});

test('sanitizeDesc rejeita bpm impossível e marca áudio que não é música', () => {
  const desc = sanitizeDesc({ bpm: 12, resumo: 'sirene', eMusica: false });
  assert.equal(desc.bpm, null);
  assert.equal(desc.eMusica, false);
  assert.equal(referenceReady(desc), 'Este áudio não parece uma música que dê para usar de referência. Envie uma gravação musical.');
  assert.ok(referenceReady(sanitizeDesc({ eMusica: true, resumo: 'curto' })));
  assert.equal(referenceReady(sanitizeDesc({ eMusica: true, resumo: 'Forró instrumental com sanfona e zabumba bem marcados.' })), null);
});

test('o pedido para o Lyria deixa claro que é uma música nova, não uma edição', () => {
  const prompt = composeReferenceUserPrompt({
    genero: 'forró',
    bpm: 100,
    tom: 'Dó',
    clima: 'festeiro',
    instrumentos: ['sanfona', 'zabumba'],
    estrutura: 'intro e refrão',
    resumo: 'Forró pé de serra instrumental, dançante, com sanfona na frente.',
    eMusica: true
  }, 'quero um pouco mais de triângulo');
  assert.match(prompt, /música original nova/i);
  assert.match(prompt, /não é uma edição/i);
  assert.match(prompt, /sanfona/);
  assert.match(prompt, /triângulo/);
  assert.match(prompt, /100 BPM/);
  const built = buildPrompt(prompt, 'forró', '', 'clip');
  assert.match(built, /30 segundos/);
  assert.match(built, /Do not imitate/);
});

test('extractJsonText aceita JSON puro ou em bloco', () => {
  assert.equal(extractJsonText({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] }), '{"ok":true}');
  assert.equal(extractJsonText({ candidates: [{ content: { parts: [{ text: '```json\n{"ok":1}\n```' }] } }] }), '{"ok":1}');
});

test('avisos da página e do cliente nunca apresentam o resultado como a gravação original', () => {
  assert.match(html, /não edita/i);
  assert.match(html, /música <strong>nova<\/strong>/i);
  assert.match(html, /Plano premium/);
  assert.match(html, /APS Maestro/);
  assert.doesNotMatch(html, /Google Lyria|SynthID/i);
  assert.match(html, /id="baixar"/);
  assert.match(html, /id="abrirSeparador"/);
  assert.match(html, /id="abrirDaw"/);
  assert.doesNotMatch(html, /editar a sua gravação|gravação editada pela IA da sua música original/i);
  assert.match(REF_NOTICE, /criação nova inspirada/);
  assert.match(REF_NOTICE, /não uma edição do áudio original/);
  assert.match(NOTICE, /APS Maestro/);
  assert.match(NOTICE, /não a sua gravação original/);
  assert.match(client, /não a sua gravação editada/);
  assert.match(client, /API_BASE \+ '\/referencia'/);
  assert.match(html, /id="analisarRef"/);
  assert.match(client, /\$\('analisarRef'\)/);
  assert.equal(client.includes('index.html'), false);
});

test('avisos e limites do cliente coincidem com o servidor', () => {
  // MAX_AUDIO/MAX_DURATION_SEC são os limites do que é ENVIADO ao servidor;
  // a gravação escolhida pode ser longa (o cliente prepara um trecho dela).
  assert.match(client, /const MAX_AUDIO = 10 \* 1024 \* 1024/);
  assert.match(client, /const MAX_DURATION_SEC = 120/);
  assert.match(client, /const MAX_REF_INPUT = 100 \* 1024 \* 1024/);
  assert.match(client, /refClipWindow/);
  assert.match(client, /refSendFile/);
  assert.match(html, /pode ser a música inteira/);
  assert.match(html, /a IA analisa um trecho dela/);
  assert.match(html, /15 análises por dia/);
});

const DESC = {
  genero: 'forró',
  bpm: 100,
  tom: 'G major',
  clima: 'festeiro',
  instrumentos: ['sanfona', 'zabumba'],
  estrutura: 'intro 0:00-0:08 e refrão 0:08-0:30',
  acordes: 'I-V-vi-IV',
  groove: 'xote no 2 e no 4',
  contornoMelodia: 'frases curtas na sanfona',
  caracterMix: 'sanfona na frente',
  resumo: 'Forró pé de serra instrumental, dançante, com sanfona na frente.',
  eMusica: true
};

test('parseFidelidade e parseDireitos aceitam os valores da tela', () => {
  assert.equal(parseFidelidade(3), 'alta');
  assert.equal(parseFidelidade('parecido com o original'), 'alta');
  assert.equal(parseFidelidade(2), 'media');
  assert.equal(parseFidelidade('1'), 'baixa');
  assert.equal(parseFidelidade('bem livre'), 'baixa');
  assert.equal(parseFidelidade(''), 'media');
  assert.equal(parseFidelidade('xyz'), null);
  assert.equal(parseDireitos(true), true);
  assert.equal(parseDireitos('1'), true);
  assert.equal(parseDireitos('on'), true);
  assert.equal(parseDireitos('0'), false);
  assert.equal(parseDireitos(''), false);
});

test('alta fidelidade trava BPM, tom, instrumentação e groove no pedido ao Lyria', () => {
  const alta = composeReferenceUserPrompt(DESC, 'quero manter a sanfona', 'alta');
  assert.match(alta, /bem parecida/i);
  assert.match(alta, /Andamento exato: 100 BPM/);
  assert.match(alta, /Tom ou escala \(mantenha\): G major/);
  assert.match(alta, /Instrumentação travada: sanfona, zabumba/);
  assert.match(alta, /Groove \(siga de perto\): xote no 2 e no 4/);
  assert.match(alta, /Harmonia: I-V-vi-IV/);
  assert.match(alta, /não deve ser apresentado como o áudio original/i);
  assert.match(alta, /Não é uma edição|NÃO é uma edição/i);
  assert.doesNotMatch(alta, /apenas inspirada nesta descrição de estilo/i);
  const baixa = composeReferenceUserPrompt(DESC, '', 'baixa');
  assert.match(baixa, /apenas inspirada nesta descrição de estilo/i);
  assert.match(baixa, /Andamento aproximado: 100 BPM/);
  assert.doesNotMatch(baixa, /Andamento exato/);
  assert.doesNotMatch(baixa, /Instrumentação travada/);
  const media = composeReferenceUserPrompt(DESC, '', 'media');
  assert.match(media, /pode variar o arranjo/i);
  assert.match(media, /Harmonia/);
});

test('a página tem o controle de fidelidade, o aviso de direitos e nunca trata o resultado como o original', () => {
  assert.match(html, /id="fidelidade"/);
  assert.match(html, /Parecido com o original/);
  assert.match(html, /Bem livre/);
  assert.match(html, /id="refDireitos"/);
  assert.match(html, /não substitui o original/);
  assert.match(html, /aps-lyria\.js\?v=458/);
  assert.match(client, /fidelidade/);
  assert.match(client, /direitos/);
  assert.match(client, /FIDELIDADE_LEVEL/);
  assert.match(client, /não a sua gravação editada/);
});

// ---------------------------------------------------------------------------
// Referência longa (> 2 min): o cliente prepara um trecho e a rota aceita.
// Antes da correção, a gravação longa era rejeitada no cliente (loadRefFile)
// e, se chegasse, na rota (MAX_DURATION_SEC). A guarda do servidor continua:
// quem manda a gravação longa inteira direto para a rota segue barrado.
// ---------------------------------------------------------------------------

const refclipMatch = client.match(/\/\/ \[refclip:inicio\]([\s\S]*?)\/\/ \[refclip:fim\]/);
assert.ok(refclipMatch, 'bloco [refclip] presente em aps-lyria.js');
const { REF_CLIP_SEC, REF_CLIP_RATE, refClipWindow, refClipSamples, encodeWavMono } =
  new Function(refclipMatch[1] + '\nreturn { REF_CLIP_SEC, REF_CLIP_RATE, refClipWindow, refClipSamples, encodeWavMono };')();

// "Música" falsa de 200 s, estéreo, 8 kHz: introdução barulhenta (0,9) nos
// primeiros 40 s e um tom calmo (0,4) de 40 s a 140 s — a janela certa.
function fakeSongBuffer() {
  const sr = 8000;
  const dur = 200;
  const frames = sr * dur;
  const mk = () => {
    const data = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      const t = i / sr;
      if (t < 40) data[i] = (i % 2 ? 0.9 : -0.9);
      else if (t < 140) data[i] = Math.sin((2 * Math.PI * 220 * i) / sr) * 0.4;
    }
    return data;
  };
  const channels = [mk(), mk()];
  return {
    sampleRate: sr,
    duration: dur,
    numberOfChannels: 2,
    getChannelData: (c) => channels[c]
  };
}

test('refClipWindow pula a introdução e respeita o fim da gravação', () => {
  assert.deepEqual(refClipWindow(200), { start: 40, length: 100 });
  assert.deepEqual(refClipWindow(130), { start: 26, length: 100 });
  assert.deepEqual(refClipWindow(121), { start: 21, length: 100 });
  assert.deepEqual(refClipWindow(90), { start: 0, length: 90 });
  assert.equal(REF_CLIP_SEC, 100);
});

test('o trecho preparado é WAV mono curto e leve, pronto para a rota', () => {
  const song = fakeSongBuffer();
  const win = refClipWindow(song.duration);
  const samples = refClipSamples(song, win);
  assert.ok(Math.abs(samples.length - REF_CLIP_SEC * REF_CLIP_RATE) <= 2);
  let peak = 0;
  for (const s of samples) peak = Math.max(peak, Math.abs(s));
  assert.ok(peak > 0.35 && peak < 0.45, 'o trecho veio da janela certa (tom de 0,4, sem a introdução de 0,9): pico ' + peak);
  const wav = encodeWavMono(samples, REF_CLIP_RATE);
  const dur = wavDurationSeconds(wav);
  assert.ok(Math.abs(dur - REF_CLIP_SEC) < 0.1, 'duração do trecho: ' + dur);
  assert.ok(wav.byteLength < MAX_AUDIO, 'trecho abaixo de 10 MB: ' + wav.byteLength);
  assert.ok(dur <= MAX_DURATION_SEC, 'trecho dentro do limite do servidor');
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  assert.equal(view.getUint16(22, true), 1, 'WAV mono');
  assert.equal(view.getUint32(24, true), REF_CLIP_RATE);
});

// --- Rota /referencia com Gemini e KV simulados -----------------------------
const realFetch = globalThis.fetch;
let geminiBodies = [];
before(() => {
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('generativelanguage.googleapis.com')) {
      geminiBodies.push(JSON.parse(opts.body));
      const desc = {
        genero: 'Forró pé de serra', bpm: 98, tom: 'Sol maior', clima: 'festeiro',
        instrumentos: ['sanfona', 'zabumba', 'triângulo'],
        estrutura: 'intro e refrão', acordes: 'I-V-vi-IV', groove: 'xote no 2 e no 4',
        contornoMelodia: 'frases curtas na sanfona', caracterMix: 'sanfona na frente',
        resumo: 'Forró pé de serra instrumental, dançante, com sanfona na frente.', eMusica: true
      };
      return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(desc) }] } }] });
    }
    throw new Error('fetch inesperado: ' + u);
  };
});
after(() => { globalThis.fetch = realFetch; });

function makeRefEnv(prefill) {
  const kv = new Map(prefill || []);
  return {
    GEMINI_API_KEY: 'teste',
    LIMITS: {
      async get(k) { return kv.has(k) ? kv.get(k) : null; },
      async put(k, v) { kv.set(k, String(v)); }
    }
  };
}

let ipSeq = 0;
function reqReferencia(wavBytes, duracao, nome) {
  const form = new FormData();
  form.append('audio', new Blob([wavBytes], { type: 'audio/wav' }), nome || 'musica.wav');
  form.append('prompt', '');
  form.append('estilo', 'livre');
  form.append('letra', '');
  form.append('modo', 'clip');
  form.append('fidelidade', 'alta');
  form.append('direitos', '1');
  form.append('duracao', String(duracao));
  form.append('gerar', '0');
  return new Request('https://aps-lyria.aps-audio.workers.dev/referencia', {
    method: 'POST',
    headers: { Origin: 'https://apsaudio.com.br', 'X-Forwarded-For': '10.1.0.' + (++ipSeq) },
    body: form
  });
}

test('rota: referência curta (30 s) segue analisando', async () => {
  const res = await worker.fetch(reqReferencia(pcmWav(30), 30), makeRefEnv());
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.equal(data.ok, true);
  assert.equal(data.descricao.genero, 'Forró pé de serra');
});

test('rota: a gravação longa inteira segue barrada (a guarda é do servidor)', async () => {
  const res = await worker.fetch(reqReferencia(pcmWav(180), 180), makeRefEnv());
  const data = await res.json();
  assert.equal(res.status, 400);
  assert.match(data.error, /no máximo 2 minutos/);
});

test('rota: o trecho que o cliente prepara da gravação longa é analisado', async () => {
  geminiBodies = [];
  const song = fakeSongBuffer();
  const samples = refClipSamples(song, refClipWindow(song.duration));
  const trecho = encodeWavMono(samples, REF_CLIP_RATE);
  const res = await worker.fetch(
    reqReferencia(trecho, samples.length / REF_CLIP_RATE, 'referencia-trecho.wav'),
    makeRefEnv()
  );
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.equal(data.ok, true);
  assert.equal(data.descricao.genero, 'Forró pé de serra');
  assert.equal(geminiBodies.length, 1);
  const inline = geminiBodies[0].contents[0].parts[0].inline_data;
  assert.equal(inline.mime_type, 'audio/wav');
  assert.ok(inline.data.length > 0);
});

test('rota: teto diário de 15 análises de referência continua valendo', async () => {
  const env = makeRefEnv([['ref:' + recifeStamp().day, '15']]);
  const res = await worker.fetch(reqReferencia(pcmWav(30), 30), env);
  const data = await res.json();
  assert.equal(res.status, 429);
  assert.match(data.error, /Limite diário de 15/);
});
