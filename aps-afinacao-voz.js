/* APS Afinação de voz — evolução do AutoPitch dentro da DAW.
 * O AutoPitch (aps-autopitch.js) continua como o modo rápido ao vivo do canal.
 * Aqui, a voz é afinada DENTRO DA HARMONIA: os acordes das outras pistas do
 * projeto são lidos ao longo do tempo (APSChords, cromagrama no aparelho) e a
 * nota-alvo de cada trecho cantado é uma nota do acorde daquele momento —
 * não só a nota mais próxima de uma escala fixa. O editor é o
 * APSElasticTuneUI (o mesmo da página afinacao.html), com:
 *   - a curva ORIGINAL numa faixa em cima do gráfico, para comparar;
 *   - blocos verdes onde o alvo veio da harmonia, dourados pela escala e
 *     rosas quando a pessoa puxa a nota à mão (arrastar continua valendo);
 *   - A/B (original × afinada) e ✓ Aplicar, que renderiza na pista pelo
 *     TD-PSOLA do motor elástico, sem deslocar nada no tempo.
 * Sem outras pistas no projeto, não há harmonia para ler: o editor usa o
 * tom/escala detectados da própria voz, como já fazia — e a tela diz isso.
 * A parte pura (segmentos, escolhas) é exportada para testes em Node. */
(function (root) {
'use strict';

const NOTE_EN = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
// classes do acorde a partir da fundamental (mesmas qualidades do APSChords)
const QUAL_PCS = { '': [0, 4, 7], m: [0, 3, 7], '7': [0, 4, 7, 10], m7: [0, 3, 7, 10], maj7: [0, 4, 7, 11] };

// Acordes do APSChords.analyze [{start,end,root,q}] -> segmentos do pitchPlan
// [{t0,t1,root,q,name,pcs}] no tempo LOCAL do buffer analisado. Trechos sem
// acorde (root < 0, "N.C.") ficam de fora: neles o plano cai para a escala.
function segmentsFromChords(chords) {
  const out = [];
  for (const c of chords || []) {
    if (!c || !Number.isFinite(c.root) || c.root < 0) continue;
    const iv = QUAL_PCS[c.q || ''] || QUAL_PCS[''];
    const rootPc = ((Math.round(c.root) % 12) + 12) % 12;
    const pcs = [...new Set(iv.map(d => (rootPc + d) % 12))].sort((a, b) => a - b);
    out.push({ t0: Math.max(0, Number(c.start) || 0), t1: Math.max(0, Number(c.end) || 0), root: rootPc, q: c.q || '', name: NOTE_EN[rootPc] + (c.q || ''), pcs });
  }
  return out.filter(s => s.t1 > s.t0).sort((a, b) => a.t0 - b.t0);
}

// Desloca os segmentos por dt (sessão -> tempo local da voz) e recorta em [0, dur].
function shiftSegments(segs, dt, dur) {
  const out = [];
  for (const s of segs || []) {
    const t0 = Math.min(dur, Math.max(0, s.t0 + dt)), t1 = Math.min(dur, Math.max(0, s.t1 + dt));
    if (t1 > t0) out.push({ ...s, t0, t1 });
  }
  return out;
}

// Posição na sessão do instante 0 do buffer da pista (o que soa em start é o trimIn).
function sessOff(t) { return (Number(t && t.start) || 0) - (Number(t && t.trimIn) || 0); }

// Pista com áudio de verdade (placeholder preguiçoso de 1 amostra não conta).
function isLoaded(t) { return !!(t && t.buf && t.buf.length > 32 && !(t.apsLazyPiece && !t.apsLazyLoaded)); }

// Quais pistas entram na leitura da harmonia: todas menos a voz, com áudio
// carregado, respeitando mudo/solo como na reprodução. Devolve também os
// motivos do que ficou de fora, para a tela ser honesta.
function pickHarmonyTracks(tracks, voiceId) {
  const others = (tracks || []).filter(t => t && t.id !== voiceId);
  const anySolo = others.some(t => t.solo);
  const use = [], skipped = [];
  for (const t of others) {
    if (!isLoaded(t)) { skipped.push({ id: t.id, name: t.name, why: 'ainda não carregada' }); continue; }
    if (t.mute || (anySolo && !t.solo)) { skipped.push({ id: t.id, name: t.name, why: anySolo && !t.solo ? 'fora do solo' : 'muda' }); continue; }
    use.push(t);
  }
  return { use, skipped };
}

// Assinatura do conjunto de pistas (para saber quando reler a harmonia).
function signature(tracks, voiceId) {
  return (tracks || []).map(t => [t.id, t.buf ? t.buf.length : 0, t.start || 0, t.trimIn || 0, t.gain || 0, t.mute ? 1 : 0, t.solo ? 1 : 0].join(':')).join('|') + '#' + voiceId;
}

const pure = { NOTE_EN, QUAL_PCS, segmentsFromChords, shiftSegments, sessOff, isLoaded, pickHarmonyTracks, signature };
root.APSAfinacaoVoz = Object.assign(pure, { mountButton, openFor });
if (typeof module !== 'undefined' && module.exports) module.exports = pure;

// ============================ parte do navegador ============================
const harmByVoice = new Map(); // voiceId -> {sig, segments, source:'chords'|'none', names:[], skipped:[]}
let tuneApi = null, harmMsgEl = null, harmChordsEl = null, openWanted = null;

function harmStatus(track) {
  if (!track) return 'Selecione a pista de voz.';
  const h = harmByVoice.get(track.id);
  if (!h) return 'A harmonia desta pista ainda não foi lida.';
  if (h.source === 'none') return 'Sem outras pistas no projeto: o editor usa o tom e a escala da própria voz.';
  return 'Harmonia lida: ' + h.segments.length + ' trecho(s) de acorde (' + h.names.slice(0, 8).join(', ') + (h.names.length > 8 ? '…' : '') + ') guiando os alvos.' + (h.skipped.length ? ' Ignorada(s): ' + h.skipped.map(s => '“' + (s.name || 'Pista') + '” (' + s.why + ')').join(', ') + '.' : '');
}

// Botão no canal da pista (seção Efeitos e AutoPitch), chamado pelo selectUI.
function mountButton(container, track) {
  if (!container || !track || typeof document === 'undefined') return;
  const wrap = document.createElement('section');
  wrap.className = 'aps-ap-wrap';
  const st = document.createElement('p'); st.className = 'sub'; st.textContent = harmStatus(track);
  wrap.innerHTML = '<div class="aps-ap-head"><h3>🎙 Afinação de voz</h3></div>';
  const body = document.createElement('div'); body.className = 'aps-ap-body';
  const desc = document.createElement('p'); desc.className = 'sub';
  desc.textContent = 'Afina a voz dentro da harmonia das outras pistas: o alvo de cada nota é a nota do acorde daquele momento. Gráfico com os pontos para puxar à mão e o original em cima para comparar. O AutoPitch acima continua como o modo rápido ao vivo.';
  const btn = document.createElement('button'); btn.className = 'mini block accent'; btn.type = 'button';
  btn.textContent = '🎙 Abrir o editor de afinação';
  btn.onclick = () => { openFor(track.id).catch(() => {}); };
  body.append(desc, st, btn); wrap.append(body); container.append(wrap);
}

// Abre o editor para a pista: carrega o áudio se estiver no modo leve, lê a
// harmonia (se ainda não leu neste conjunto de pistas) e rola até o editor.
async function openFor(trackId) {
  const B = root.APSMixBridge; if (!B) return;
  const t = (B.all() || []).find(x => x.id === trackId) || B.current();
  if (!t) return;
  if (B.focus) B.focus(t.id);
  if (!isLoaded(t) && B.ensureLazy) await B.ensureLazy(t.id);
  await computeHarmony(t).catch(() => {});
  const panel = document.getElementById('apsAfinacaoPanel');
  if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (tuneApi && tuneApi.replan) tuneApi.replan();
}

// Lê a harmonia das outras pistas e guarda os segmentos no tempo LOCAL da voz.
async function computeHarmony(voice) {
  const B = root.APSMixBridge; if (!B || !voice || !isLoaded(voice)) return null;
  const all = B.all() || [];
  const sig = signature(all, voice.id);
  const prev = harmByVoice.get(voice.id);
  if (prev && prev.sig === sig) return prev;
  const pick = pickHarmonyTracks(all, voice.id);
  if (!pick.use.length) {
    const h = { sig, segments: [], source: 'none', names: [], skipped: pick.skipped };
    harmByVoice.set(voice.id, h); sayHarm(voice); return h;
  }
  sayHarmText('🎼 Lendo a harmonia das outras pistas…');
  const sr = voice.buf.sampleRate, dur = voice.buf.duration, off0 = sessOff(voice);
  const OC = root.OfflineAudioContext || root.webkitOfflineAudioContext;
  const ctx = new OC(2, Math.max(1, Math.ceil(dur * sr)), sr);
  for (const t of pick.use) {
    const src = ctx.createBufferSource(); src.buffer = t.buf;
    const g = ctx.createGain(); g.gain.value = Math.max(0, Math.min(1.5, (Number(t.gain) || (t.gain === 0 ? 0 : 100)) / 100));
    const off = sessOff(t) - off0, trim = Number(t.trimIn) || 0;
    src.connect(g); g.connect(ctx.destination);
    if (off >= 0) { if (trim < t.buf.duration) src.start(off, trim); }
    else if (trim - off < t.buf.duration) src.start(0, trim - off);
  }
  const mix = await ctx.startRendering();
  if (!root.APSChords || !root.APSChords.analyze) throw Error('Leitor de acordes indisponível nesta página.');
  const res = await root.APSChords.analyze(mix);
  const segments = shiftSegments(segmentsFromChords(res.chords), 0, dur);
  const names = [...new Set(segments.map(s => s.name))];
  const h = { sig, segments, source: segments.length ? 'chords' : 'none', names, skipped: pick.skipped };
  harmByVoice.set(voice.id, h);
  sayHarm(voice);
  if (tuneApi && tuneApi.replan) tuneApi.replan();
  return h;
}
function sayHarmText(t) { if (harmMsgEl) harmMsgEl.textContent = t; if (harmChordsEl) harmChordsEl.textContent = ''; }
function sayHarm(voice) {
  if (!harmMsgEl) return;
  harmMsgEl.textContent = harmStatus(voice);
  const h = voice && harmByVoice.get(voice.id);
  if (harmChordsEl) harmChordsEl.textContent = h && h.segments.length ? 'Acordes: ' + h.segments.map(s => s.name).join(' · ') : '';
}

// Monta o painel do editor (fora do #fx: o selectUI reconstrói o canal a cada
// aplicar, e o editor guarda análise/edições — mesmo desenho do painel Quant).
function start() {
  const host = document.getElementById('apsAfinacaoPanel'), B = root.APSMixBridge;
  if (!host || !B || !root.APSElasticTuneUI) return;
  const originals = root.__apsAfinacaoOriginals || (root.__apsAfinacaoOriginals = new Map());
  const results = root.__apsAfinacaoResults || (root.__apsAfinacaoResults = new Map());
  host.innerHTML = '<div class="aps-av-head"><h3 style="margin:0;color:#f0cd8c;font-size:16px">🎙 Afinação de voz · dentro da harmonia</h3>'
    + '<p class="sub" style="font-size:12px;color:#bfc9db;margin:3px 0 8px">O alvo de cada nota é a nota do acorde que as outras pistas estão tocando naquele momento. Arraste os pontos para puxar à mão o que a correção não alcançar. Em cima do gráfico vai a curva original, para comparar.</p>'
    + '<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0"><button type="button" class="mini accent" id="apsAvHarmBtn">🎼 Ler a harmonia das outras pistas</button>'
    + '<button type="button" class="mini" id="apsAvLoadBtn">Carregar a pista selecionada</button>'
    + '<span id="apsAvHarmMsg" style="font-size:12px;color:#d4e1ed"></span></div>'
    + '<div id="apsAvChords" style="font-size:11px;color:#aebbd0;margin-bottom:6px"></div></div>'
    + '<div id="apsAvEditor"></div><div id="apsAvDeck"></div>';
  harmMsgEl = host.querySelector('#apsAvHarmMsg'); harmChordsEl = host.querySelector('#apsAvChords');
  const sharedCtx = () => root.__apsQuantCtx || (root.__apsQuantCtx = new (root.AudioContext || root.webkitAudioContext)());
  const gainOf = t => Math.max(0, Math.min(1.5, (Number(t.gain) || (t.gain === 0 ? 0 : 100)) / 100));
  function deckItems(a, buffer, scope) {
    const items = [{ buffer, start: sessOff(a), gain: gainOf(a) }];
    if (scope === 'all') {
      const all = (B.all() || []).filter(t => t && t.buf && t.id !== a.id), anySolo = all.some(t => t.solo) || a.solo;
      for (const t of all) if (!t.mute && (!anySolo || t.solo)) items.push({ buffer: t.buf, start: sessOff(t), gain: gainOf(t) });
    }
    return items;
  }
  tuneApi = root.APSElasticTuneUI.mount(host.querySelector('#apsAvEditor'), {
    idPrefix: 'apsAv',
    defaultAmount: 80,
    getSource: () => { const t = B.current(); return t ? { id: t.id, buffer: t.buf } : null; },
    originalOf: id => originals.get(id) || null,
    getChords: () => { const t = B.current(); const h = t && harmByVoice.get(t.id); return h && h.segments.length ? h.segments : undefined; },
    originalOnTop: true,
    deck: {
      host: host.querySelector('#apsAvDeck'), reusePreview: true, scopes: true,
      applyLabel: '✓ Aplicar afinação na música', appliedLabel: '✓ Afinação aplicada', playLabel: '▶ Ouvir afinação',
      targetName: () => { const t = B.current(); return t ? '“' + (t.name || 'Pista') + '”' : 'ativa'; },
      appliedText: n => `✓ Afinação aplicada na pista ${n} · Original guardado. Ouça no ▶ abaixo ou toque em ↶ Desfazer.`,
      toLocal: s => { const t = B.current(); return t ? s - sessOff(t) : s; },
      audio: ({ scope, buffer, viewStart }) => {
        const a = B.current(); if (!a) throw Error('Carregue uma pista na DAW primeiro.');
        if (B.stop) B.stop();
        const items = deckItems(a, buffer, scope);
        return { ctx: sharedCtx(), from: Math.max(0, sessOff(a) + (viewStart || 0)), items, label: `pista “${a.name || 'Pista'}”` + (items.length > 1 ? ` + ${items.length - 1} outra(s)` : '') };
      }
    },
    apply: (buf, info) => { if (!originals.has(info.id)) originals.set(info.id, info.original); if (!info.ab) results.set(info.id, buf); B.setBuffer(info.id, buf); },
    restore: (buf, info) => { B.setBuffer(info.id, buf); if (info.undo) { originals.delete(info.id); results.delete(info.id); } }
  });
  host.querySelector('#apsAvHarmBtn').addEventListener('click', async () => {
    const t = B.current(); if (!t) { sayHarmText('Selecione a pista de voz primeiro.'); return; }
    try {
      if (!isLoaded(t) && B.ensureLazy) await B.ensureLazy(t.id);
      harmByVoice.delete(t.id); // força reler neste conjunto de pistas
      const h = await computeHarmony(t);
      if (h && tuneApi && tuneApi.replan) tuneApi.replan();
    } catch (e) { sayHarmText('Não consegui ler a harmonia: ' + (e.message || e)); }
  });
  host.querySelector('#apsAvLoadBtn').addEventListener('click', async () => {
    const t = B.current(); if (!t) { sayHarmText('Selecione uma pista primeiro.'); return; }
    if (isLoaded(t)) { sayHarm(t); return; }
    if (B.ensureLazy) { await B.ensureLazy(t.id); sayHarm(t); }
  });
  sayHarm(B.current());
  // pista selecionada mudou -> o status passa a falar dela
  let lastId = null;
  setInterval(() => { if (host.offsetParent === null) return; const t = B.current(); const id = t ? t.id : null; if (id !== lastId) { lastId = id; sayHarm(t); } }, 1200);
  root.__apsAfinacaoDaw = { tune: tuneApi, computeHarmony, harmByVoice };
}
if (typeof document !== 'undefined') { if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start(); }
})(typeof window !== 'undefined' ? window : globalThis);
