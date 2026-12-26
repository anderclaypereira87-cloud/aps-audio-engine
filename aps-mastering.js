/**
 * APS — Masterização por caráter (painel dentro da DAW, seção Masterização).
 * Identidade própria do APS: 8 caráteres, intensidade deslizante, EQ de 3 bandas
 * do master, ganho de entrada e casamento com faixa de referência (local).
 * O processamento reusa o motor APSMaster (aps-master.js): LUFS BS.1770,
 * compressor, matchEQ e limitador true-peak. Nada sai do aparelho.
 */
(function (root) {
  'use strict';
  const clamp = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo; };
  const lin = d => Math.pow(10, d / 20);

  // ================= CONFIGURAÇÃO: caráteres do master (nomes do APS) =================
  const TYPES = {
    'som-grande': { name: 'Som Grande', desc: 'O caráter geral do APS: alto, cheio e pronto para streaming.', target: -11, eq: { low: 1, mid: 0.5, high: 1 }, comp: { th: -16, ratio: 3, attack: 0.02, release: 0.2 }, sat: 0.15, width: 0.1 },
    'cristal': { name: 'Cristal', desc: 'Brilho e clareza: presença e ar sem endurecer.', target: -13, eq: { low: 0, mid: 1, high: 3.5 }, comp: { th: -18, ratio: 2, attack: 0.015, release: 0.18 }, sat: 0.05, width: 0.15 },
    'brasa': { name: 'Brasa', desc: 'Agressivo e quente: empurra a mix para a frente.', target: -11.5, eq: { low: 2, mid: 0, high: 1.5 }, comp: { th: -15, ratio: 3.5, attack: 0.008, release: 0.12 }, sat: 0.35, width: 0.05 },
    'fita-quente': { name: 'Fita Quente', desc: 'Calor analógico de fita: agudos macios e saturação redonda.', target: -13.5, eq: { low: 1.5, mid: 0, high: -1 }, comp: { th: -19, ratio: 2, attack: 0.025, release: 0.25 }, sat: 0.5, width: 0 },
    'puro': { name: 'Puro', desc: 'Natural e transparente: mexe o mínimo, só acerta volume e pico.', target: -15, eq: { low: 0, mid: 0, high: 0 }, comp: { th: -22, ratio: 1.5, attack: 0.03, release: 0.3 }, sat: 0, width: 0 },
    'horizonte': { name: 'Horizonte', desc: 'Espaço aberto: largura estéreo e ar, som respirando.', target: -14, eq: { low: 0.5, mid: 0, high: 2 }, comp: { th: -19, ratio: 2, attack: 0.02, release: 0.22 }, sat: 0.08, width: 0.45 },
    'tela-grande': { name: 'Tela Grande', desc: 'Cinema: graves com peso, médios recuados e largura de tela.', target: -15.5, eq: { low: 2.5, mid: -0.5, high: 1 }, comp: { th: -17, ratio: 2.5, attack: 0.025, release: 0.28 }, sat: 0.12, width: 0.6 },
    'pancada': { name: 'Pancada', desc: 'Punch para dançar: ataque rápido, grave firme e volume alto.', target: -10.5, eq: { low: 2.5, mid: 1, high: 0 }, comp: { th: -14, ratio: 4, attack: 0.004, release: 0.1 }, sat: 0.2, width: 0.05 }
  };
  const DEFAULT_STATE = { type: 'som-grande', intensity: 50, inputGain: 0, eqOn: true, eq: { low: 0, mid: 0, high: 0 }, useRef: false };
  function sanitizeState(s) {
    const o = JSON.parse(JSON.stringify(DEFAULT_STATE));
    if (!s || typeof s !== 'object') return o;
    if (TYPES[s.type]) o.type = s.type;
    o.intensity = clamp(s.intensity, 0, 100);
    o.inputGain = clamp(s.inputGain, -12, 12);
    o.eqOn = s.eqOn !== false;
    if (s.eq) { o.eq.low = clamp(s.eq.low, -12, 12); o.eq.mid = clamp(s.eq.mid, -12, 12); o.eq.high = clamp(s.eq.high, -12, 12); }
    o.useRef = !!s.useRef;
    return o;
  }
  // intensidade: 0 = leve, 50 = normal, 100 = forte. Escala TODOS os processamentos.
  function intensityK(intensity) { return 0.3 + (clamp(intensity, 0, 100) / 100) * 1.3; }
  function effectiveParams(state) {
    const t = TYPES[state.type] || TYPES['som-grande'];
    const k = intensityK(state.intensity);
    return {
      target: state.useRef && state._refLufs != null ? state._refLufs : t.target + (state.intensity - 50) * 0.06,
      eq: { low: t.eq.low * k, mid: t.eq.mid * k, high: t.eq.high * k },
      comp: { th: t.comp.th - (k - 1) * 6, ratio: 1 + (t.comp.ratio - 1) * k, attack: t.comp.attack, release: t.comp.release },
      sat: clamp(t.sat * k, 0, 0.85),
      width: clamp(t.width * k, 0, 1)
    };
  }

  // ---------------------------------------------------------- processamento (offline, em arrays)
  function process(M, channels, fs, state, refEq) {
    const p = effectiveParams(state);
    const before = M.integratedLUFS(channels, fs), tpBefore = M.db(M.truePeak(channels));
    let ch = channels.map(c => new Float32Array(c));
    const g0 = lin(state.inputGain); if (g0 !== 1) for (const c of ch) for (let i = 0; i < c.length; i++) c[i] *= g0;
    // 1) casamento com a referência (EQ por faixas, calculado na análise)
    if (state.useRef && Array.isArray(refEq) && refEq.length) ch = M.matchEQ(ch, fs, refEq);
    // 2) EQ do caráter + EQ de 3 bandas do usuário
    const bands = [];
    const low = p.eq.low + (state.eqOn ? state.eq.low : 0), mid = p.eq.mid + (state.eqOn ? state.eq.mid : 0), high = p.eq.high + (state.eqOn ? state.eq.high : 0);
    if (Math.abs(low) > 0.05) bands.push({ type: 'lowshelf', f: 120, g: low, q: 0.8 });
    if (Math.abs(mid) > 0.05) bands.push({ type: 'peaking', f: 900, g: mid, q: 0.8 });
    if (Math.abs(high) > 0.05) bands.push({ type: 'highshelf', f: 9000, g: high, q: 0.8 });
    if (bands.length) ch = M.matchEQ(ch, fs, bands);
    // 3) saturação (tanh suave, paralela)
    if (p.sat > 0.01) {
      const drive = 1 + p.sat * 2.2, mixAmt = p.sat * 0.7;
      for (const c of ch) for (let i = 0; i < c.length; i++) { const x = c[i]; c[i] = x * (1 - mixAmt) + Math.tanh(x * drive) / drive * mixAmt * 1.4; }
    }
    // 4) largura estéreo (M/S)
    if (p.width > 0.01 && ch.length > 1) {
      const w = 1 + p.width * 0.9, L = ch[0], R = ch[1];
      for (let i = 0; i < L.length; i++) { const m = (L[i] + R[i]) / 2, s = (L[i] - R[i]) / 2 * w; L[i] = m + s; R[i] = m - s; }
    }
    // 5) compressor do caráter
    M.compress(ch, fs, { threshold: p.comp.th, ratio: p.comp.ratio, attack: p.comp.attack, release: p.comp.release });
    // 6) ganho até o alvo de loudness + limitador true-peak (-1 dBTP), como no APSMaster.master
    for (let pass = 0; pass < 3; pass++) {
      const now = M.integratedLUFS(ch, fs); if (!isFinite(now)) break;
      const g = lin(p.target - now); for (const c of ch) for (let i = 0; i < c.length; i++) c[i] *= g;
      M.limit(ch, fs, -1);
      if (Math.abs(M.integratedLUFS(ch, fs) - p.target) < 0.3) break;
    }
    return { channels: ch, before, after: M.integratedLUFS(ch, fs), tpBefore, tpAfter: M.db(M.truePeak(ch)), params: p };
  }

  // ---------------------------------------------------------- análise espectral (referência)
  const BANDS = [[20, 60], [60, 250], [250, 1000], [1000, 4000], [4000, 8000], [8000, 16000]];
  const EQF = [['lowshelf', 55], ['peaking', 150], ['peaking', 600], ['peaking', 2000], ['peaking', 6000], ['highshelf', 12000]];
  function fft(re, im) { const n = re.length; for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } } for (let l = 2; l <= n; l <<= 1) { const a = -2 * Math.PI / l, wr = Math.cos(a), wi = Math.sin(a); for (let i = 0; i < n; i += l) { let cr = 1, ci = 0; for (let k = 0; k < l / 2; k++) { const u = i + k, v = u + l / 2, tr = re[v] * cr - im[v] * ci, ti = re[v] * ci + im[v] * cr; re[v] = re[u] - tr; im[v] = im[u] - ti; re[u] += tr; im[u] += ti; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t; } } } }
  function analyzeSpectrum(M, channels, fs) {
    const ch = channels, N = 4096, L = ch[0].length, R = ch[1] || ch[0];
    const frames = Math.max(1, Math.min(240, Math.floor(L / N)));
    const pw = new Float64Array(6), win = new Float32Array(N);
    for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
    for (let f = 0; f < frames; f++) {
      const o = Math.floor(f * (L - N) / Math.max(1, frames - 1)) || 0;
      const re = new Float64Array(N), im = new Float64Array(N);
      for (let i = 0; i < N; i++) re[i] = (ch[0][o + i] + R[o + i]) * 0.5 * win[i];
      fft(re, im);
      for (let k = 1; k < N / 2; k++) { const hz = k * fs / N, p = re[k] * re[k] + im[k] * im[k]; for (let b = 0; b < 6; b++) if (hz >= BANDS[b][0] && hz < BANDS[b][1]) pw[b] += p; }
    }
    const tot = pw.reduce((a, b) => a + b, 0) || 1e-12;
    return { lufs: M.integratedLUFS(ch, fs), tp: M.db(M.truePeak(ch)), bands: [...pw].map(p => 10 * Math.log10(p / tot + 1e-12)) };
  }
  // EQ de casamento: diferença espectral referência − mix, limitada (como na página de referência)
  function buildMatchEq(mixBands, refBands, strength) {
    const k = clamp(strength == null ? 1 : strength, 0, 1);
    return EQF.map(([type, f], i) => ({ type, f, g: clamp((refBands[i] - mixBands[i]) * k, -5, 5), q: 0.8 })).filter(b => Math.abs(b.g) > 0.3);
  }

  // ---------------------------------------------------------- prévia de loudness / streaming
  // Alvos públicos de normalização de cada plataforma (LUFS integrado). Aproximação:
  // as plataformas usam o LUFS integrado do arquivo inteiro; valores de referência
  // publicados (Spotify/YouTube/Amazon/Tidal ≈ -14, Apple Music ≈ -16, Deezer ≈ -15).
  const PLATFORMS = [
    { id: 'spotify', name: 'Spotify', target: -14 },
    { id: 'youtube', name: 'YouTube', target: -14 },
    { id: 'apple', name: 'Apple Music', target: -16 },
    { id: 'amazon', name: 'Amazon Music', target: -14 },
    { id: 'tidal', name: 'Tidal', target: -14 },
    { id: 'deezer', name: 'Deezer', target: -15 }
  ];
  // reduction: quanto a plataforma ABAIXA (dB) por normalização; boost: quanto ela
  // poderia SUBIR, limitado pelo pico real (teto de -1 dBTP) — plataformas em geral
  // não sobem além do pico permitido, então o boost efetivo é o menor dos dois.
  function platformPreview(lufs, tpDb) {
    return PLATFORMS.map(p => {
      const reduction = Math.max(0, lufs - p.target);
      const room = Math.max(0, (-1) - (tpDb == null ? -1 : tpDb));
      const boost = Math.max(0, Math.min(p.target - lufs, room));
      return { id: p.id, name: p.name, target: p.target, reduction, boost };
    });
  }
  function loudnessZone(lufs, target) {
    if (!isFinite(lufs)) return 'sem-medicao';
    if (lufs < target - 2) return 'muito-baixo';
    if (lufs > target + 1) return 'muito-alto';
    return 'no-alvo';
  }

  const api = { TYPES, DEFAULT_STATE, sanitizeState, intensityK, effectiveParams, process, analyzeSpectrum, buildMatchEq, BANDS, PLATFORMS, platformPreview, loudnessZone };
  root.APSMastering = api;
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; return; }

  // ---------------------------------------------------------- interface (painel da DAW)
  function ui() {
    const panel = document.getElementById('apsMasterPanel');
    const M = root.APSMaster;
    if (!panel || !M) return;
    let state = sanitizeState(JSON.parse(localStorage.getItem('aps-mastering-v1') || 'null'));
    let refData = null, result = null, player = null, actx = null;
    const save = () => { try { localStorage.setItem('aps-mastering-v1', JSON.stringify(state)); } catch (e) {} };
    const box = document.createElement('div');
    box.className = 'aps-mst-box';
    box.innerHTML = '<h3 style="margin:10px 0 4px;color:#f4d89d">🎚️ Masterização por caráter APS</h3>' +
      '<p class="sub">Caráter, intensidade e EQ do master aplicados de verdade na exportação abaixo (motor APSMaster: LUFS, compressor e limitador de pico real). O botão 🏆 Masterizar antigo continua como está.</p>';
    const mk = html => { const d = document.createElement('div'); d.innerHTML = html; return d.firstElementChild; };
    // caráter
    const typeRow = mk('<label style="display:block;margin:6px 0">Caráter do master <select class="text" id="apsMstType"></select></label>');
    const typeSel = typeRow.querySelector('select');
    Object.entries(TYPES).forEach(([id, t]) => typeSel.add(new Option(t.name + ' — ' + t.desc, id)));
    typeSel.value = state.type;
    const typeDesc = mk('<p class="sub" id="apsMstDesc"></p>');
    const updDesc = () => { typeDesc.textContent = TYPES[state.type].name + ': alvo ≈ ' + effectiveParams(state).target.toFixed(1) + ' LUFS nesta intensidade.'; };
    typeSel.onchange = () => { state.type = typeSel.value; save(); updDesc(); };
    // intensidade
    const intRow = mk('<div class="fxrow"><label>Intensidade <b id="apsMstIntVal"></b></label><input type="range" id="apsMstInt" min="0" max="100" step="1"></div>');
    const intInp = intRow.querySelector('input'), intVal = intRow.querySelector('b');
    intInp.value = state.intensity;
    const updInt = () => { intVal.textContent = state.intensity + (state.intensity < 34 ? ' · Leve' : state.intensity < 67 ? ' · Normal' : ' · Forte'); updDesc(); };
    intInp.oninput = () => { state.intensity = Number(intInp.value); save(); updInt(); };
    // input gain
    const gainRow = mk('<div class="fxrow"><label>Input Gain <b id="apsMstGainVal"></b></label><input type="range" id="apsMstGain" min="-12" max="12" step="0.5"></div>');
    const gainInp = gainRow.querySelector('input'), gainVal = gainRow.querySelector('b');
    gainInp.value = state.inputGain;
    const updGain = () => { gainVal.textContent = (state.inputGain > 0 ? '+' : '') + state.inputGain + ' dB'; };
    gainInp.oninput = () => { state.inputGain = Number(gainInp.value); save(); updGain(); };
    // EQ 3 bandas + bypass
    const eqBox = document.createElement('div');
    const eqHead = mk('<label class="check" style="display:block;margin-top:8px"><input type="checkbox" id="apsMstEqOn"> EQ do master (3 bandas)</label>');
    const eqOn = eqHead.querySelector('input'); eqOn.checked = state.eqOn;
    eqOn.onchange = () => { state.eqOn = eqOn.checked; save(); };
    eqBox.append(eqHead);
    [['low', 'Grave'], ['mid', 'Médio'], ['high', 'Agudo']].forEach(([k, label]) => {
      const row = mk('<div class="fxrow"><label>' + label + ' <b></b></label><input type="range" min="-12" max="12" step="0.5"></div>');
      const inp = row.querySelector('input'), b = row.querySelector('b');
      inp.value = state.eq[k]; b.textContent = state.eq[k] + ' dB';
      inp.oninput = () => { state.eq[k] = Number(inp.value); b.textContent = inp.value + ' dB'; save(); };
      eqBox.append(row);
    });
    // referência
    const refBox = document.createElement('div');
    refBox.innerHTML = '<p class="sub" style="margin-top:10px"><b>Casar com uma referência:</b> escolha uma música pronta; o APS mede o volume (LUFS) e o equilíbrio de frequências dela e ajusta o master da sua mix para chegar perto — tudo local.</p>';
    const refFile = mk('<input type="file" accept="audio/*" class="text">');
    const refRow = document.createElement('div'); refRow.className = 'aps-fx-btnrow';
    const refBtn = mk('<button type="button" class="mini">Analisar referência</button>');
    const refUseLabel = mk('<label class="check"><input type="checkbox"> Usar referência (tom + volume)</label>');
    const refUse = refUseLabel.querySelector('input'); refUse.checked = state.useRef;
    refUse.onchange = () => { state.useRef = refUse.checked; save(); updDesc(); };
    const refMsg = mk('<p class="sub"></p>');
    refRow.append(refBtn, refUseLabel);
    refBox.append(refFile, refRow, refMsg);
    refBtn.onclick = async () => {
      const f = refFile.files && refFile.files[0];
      if (!f) { refMsg.textContent = 'Escolha primeiro o arquivo da referência.'; return; }
      try {
        refMsg.textContent = 'Analisando a referência…';
        actx = actx || new (window.AudioContext || window.webkitAudioContext)();
        const b = await actx.decodeAudioData(await f.arrayBuffer());
        const ch = [new Float32Array(b.getChannelData(0)), new Float32Array(b.getChannelData(b.numberOfChannels > 1 ? 1 : 0))];
        const an = analyzeSpectrum(M, ch, b.sampleRate);
        refData = { name: f.name, lufs: an.lufs, bands: an.bands, tp: an.tp };
        refMsg.textContent = 'Referência "' + f.name + '": ' + an.lufs.toFixed(1) + ' LUFS, pico ' + an.tp.toFixed(1) + ' dBTP. Com "Usar referência" ligado, o Aplicar casa o tom e o volume com ela.';
      } catch (e) { refMsg.textContent = 'Não consegui ler a referência: ' + (e.message || e); }
    };
    // ações
    const actRow = document.createElement('div'); actRow.className = 'aps-mix-actions';
    const applyBtn = mk('<button type="button" class="accent">✓ Aplicar caráter e masterizar</button>');
    const playBtn = mk('<button type="button" disabled>▶ Ouvir master</button>');
    const dlBtn = mk('<button type="button" disabled>↓ Baixar WAV</button>');
    const status = mk('<div class="aps-assist-output" role="status" aria-live="polite">Escolha o caráter e toque em Aplicar. A fonte é a mixagem do estúdio (ou o arquivo do painel acima, se escolhido).</div>');
    actRow.append(applyBtn, playBtn, dlBtn);
    // ---- Prévia de loudness e streaming (identidade APS) ----
    const prevBox = document.createElement('div');
    prevBox.innerHTML = '<h4 style="margin:12px 0 2px;color:#f4d89d">🔎 Prévia de volume e streaming</h4>' +
      '<p class="sub">Mede o volume integrado (LUFS) do master e mostra quanto cada plataforma deve abaixar pela normalização dela. Medição local, aproximada (LUFS BS.1770 simplificado do APSMaster).</p>';
    const prevRow = document.createElement('div'); prevRow.className = 'aps-fx-btnrow';
    const prevPlatLabel = mk('<label>Plataforma de referência <select class="text"></select></label>');
    const prevPlat = prevPlatLabel.querySelector('select');
    PLATFORMS.forEach(p => prevPlat.add(new Option(p.name + ' · alvo ' + p.target + ' LUFS', p.id)));
    const recalcBtn = mk('<button type="button" class="mini">↻ Recalcular</button>');
    prevRow.append(prevPlatLabel, recalcBtn);
    const prevOut = mk('<div class="aps-assist-output" role="status" aria-live="polite">Toque em Aplicar (ou Recalcular) para medir.</div>');
    const prevTable = document.createElement('div');
    prevBox.append(prevRow, prevOut, prevTable);
    function renderPreview(lufs, tpDb, origem) {
      const plat = PLATFORMS.find(p => p.id === prevPlat.value) || PLATFORMS[0];
      const zone = loudnessZone(lufs, plat.target);
      const zoneTxt = { 'muito-baixo': '🔵 Muito baixo para ' + plat.name + ' (abaixo do alvo ' + plat.target + ' LUFS)', 'no-alvo': '🟢 No alvo de ' + plat.name + ' (' + plat.target + ' LUFS)', 'muito-alto': '🔴 Muito alto: acima do alvo de ' + plat.name + ' (' + plat.target + ' LUFS) — a plataforma vai abaixar e o master pode perder impacto', 'sem-medicao': 'Sem medição' }[zone];
      prevOut.textContent = origem + ': ' + (isFinite(lufs) ? lufs.toFixed(1) : '—') + ' LUFS · pico real ' + (isFinite(tpDb) ? tpDb.toFixed(1) : '—') + ' dBTP · ' + zoneTxt;
      const rows = platformPreview(lufs, tpDb).map(p => '<tr><td>' + p.name + '</td><td>' + p.target + ' LUFS</td><td>' + (p.reduction > 0.05 ? 'abaixa ≈ ' + p.reduction.toFixed(1) + ' dB' : (p.boost > 0.05 ? 'pode subir ≈ ' + p.boost.toFixed(1) + ' dB (limitado pelo pico)' : 'sem ajuste')) + '</td></tr>').join('');
      prevTable.innerHTML = '<table class="aps-fx-table"><thead><tr><th>Plataforma</th><th>Alvo</th><th>Normalização estimada</th></tr></thead><tbody>' + rows + '</tbody></table>';
    }
    prevPlat.onchange = () => { if (lastMeasure) renderPreview(lastMeasure.lufs, lastMeasure.tp, lastMeasure.origem); };
    let lastMeasure = null;
    recalcBtn.onclick = async () => {
      recalcBtn.disabled = true;
      try {
        if (result) {
          const lufs = M.integratedLUFS(result.channels, result.rate), tp = M.db(M.truePeak(result.channels));
          lastMeasure = { lufs, tp, origem: 'Master atual' }; renderPreview(lufs, tp, 'Master atual');
        } else {
          const s = await getSource();
          const lufs = M.integratedLUFS(s.ch, s.rate), tp = M.db(M.truePeak(s.ch));
          lastMeasure = { lufs, tp, origem: 'Mixagem (antes do master)' }; renderPreview(lufs, tp, 'Mixagem (antes do master)');
        }
      } catch (e) { prevOut.textContent = 'Erro ao medir: ' + (e.message || e); }
      finally { recalcBtn.disabled = false; }
    };
    box.append(typeRow, typeDesc, intRow, gainRow, eqBox, refBox, actRow, status, prevBox);
    panel.append(box);
    updInt(); updGain(); updDesc();

    async function getSource() {
      const fileInp = document.getElementById('apsMasterFile');
      const f = fileInp && fileInp.files && fileInp.files[0];
      if (f) {
        actx = actx || new (window.AudioContext || window.webkitAudioContext)();
        const b = await actx.decodeAudioData(await f.arrayBuffer());
        return { rate: b.sampleRate, ch: [new Float32Array(b.getChannelData(0)), new Float32Array(b.getChannelData(b.numberOfChannels > 1 ? 1 : 0))], name: f.name.replace(/\.[^.]+$/, '') };
      }
      const br = root.APSMixBridge;
      if (!br || !br.renderMix) throw Error('Abra o estúdio para masterizar a mixagem.');
      if (!br.list().length) throw Error('Não há pistas na sessão. Importe pistas ou escolha um arquivo no painel.');
      status.textContent = 'Renderizando a mixagem…';
      const b = await br.renderMix();
      return { rate: b.sampleRate, ch: [new Float32Array(b.getChannelData(0)), new Float32Array(b.getChannelData(b.numberOfChannels > 1 ? 1 : 0))], name: 'mix' };
    }
    applyBtn.onclick = async () => {
      applyBtn.disabled = true;
      try {
        const s = await getSource();
        status.textContent = 'Masterizando… (pode levar alguns segundos)';
        await new Promise(r => setTimeout(r, 30));
        let refEq = null;
        const st = { ...state };
        if (state.useRef && refData) {
          const mixAn = analyzeSpectrum(M, s.ch, s.rate);
          refEq = buildMatchEq(mixAn.bands, refData.bands, 1);
          st._refLufs = refData.lufs;
        } else if (state.useRef && !refData) {
          status.textContent = 'Referência ligada, mas nenhuma referência analisada — seguindo sem ela. Analise uma referência ou desligue a opção.';
        }
        result = process(M, s.ch, s.rate, st, refEq);
        result.rate = s.rate; result.name = s.name;
        root.APSMasterLast = { sampleRate: s.rate, numberOfChannels: result.channels.length, length: result.channels[0].length, getChannelData: c => result.channels[c] };
        const set = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
        set('apsMasterBefore', result.before.toFixed(1)); set('apsMasterAfter', result.after.toFixed(1)); set('apsMasterTP', result.tpAfter.toFixed(1));
        playBtn.disabled = false; dlBtn.disabled = false;
        status.textContent = 'Pronto: ' + result.before.toFixed(1) + ' → ' + result.after.toFixed(1) + ' LUFS, pico real ' + result.tpAfter.toFixed(1) + ' dBTP · caráter ' + TYPES[state.type].name + ', intensidade ' + state.intensity + (refEq ? ' · referência aplicada em ' + refEq.length + ' faixas de EQ' : '') + '.';
        lastMeasure = { lufs: result.after, tp: result.tpAfter, origem: 'Master atual' }; renderPreview(result.after, result.tpAfter, 'Master atual');
      } catch (e) { status.textContent = 'Erro: ' + (e.message || e); }
      finally { applyBtn.disabled = false; }
    };
    playBtn.onclick = async () => {
      if (!result) return;
      if (player) { try { player.stop(); } catch (e) {} player = null; playBtn.textContent = '▶ Ouvir master'; return; }
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      await actx.resume();
      const b = actx.createBuffer(2, result.channels[0].length, result.rate);
      b.copyToChannel(result.channels[0], 0); b.copyToChannel(result.channels[1], 1);
      player = actx.createBufferSource(); player.buffer = b; player.connect(actx.destination);
      player.onended = () => { player = null; playBtn.textContent = '▶ Ouvir master'; };
      player.start(); playBtn.textContent = '■ Parar';
    };
    dlBtn.onclick = () => {
      if (!result) return;
      const url = URL.createObjectURL(new Blob([M.wav16(result.channels, result.rate)], { type: 'audio/wav' }));
      const a = document.createElement('a'); a.href = url; a.download = result.name + '_master_' + TYPES[state.type].name.replace(/\s+/g, '') + '_' + Math.round(result.after) + 'LUFS.wav';
      document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    };
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ui); else ui();
  }
})(typeof window !== 'undefined' ? window : globalThis);
