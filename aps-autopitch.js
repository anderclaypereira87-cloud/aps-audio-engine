/**
 * APS AutoPitch — correção de pitch por faixa, com categorias brasileiras.
 * >>> NOMES DAS CATEGORIAS E PRESETS: edite SOMENTE o objeto APS_AUTOPITCH_CONFIG abaixo. <<<
 * A correção roda no AudioWorklet aps-autopitch-worklet.js; sem worklet, cai para
 * harmonias por pitch-shifter granular (sem correção) — ver RELATORIO.md.
 */
(function (root) {
  'use strict';

  // ================= CONFIGURAÇÃO (ponto único de nomes) =================
  // Categorias = ESTILOS MUSICAIS. Presets = prática vocal de cada estilo
  // (solo natural/firme, dueto de terça, harmonia cheia, coral, efeito chip).
  // Para renomear um estilo ou preset, edite SOMENTE este objeto.
  const APS_AUTOPITCH_CONFIG = {
    categories: [
      {
        id: 'forro', name: 'Forró',
        desc: 'Voz presente, terça animada e coral de festa.',
        presets: {
          soloNatural: { name: 'Solo Natural', intensity: 0.5, retune: 0.6, harmonies: [] },
          soloFirme:   { name: 'Solo Firme', intensity: 0.85, retune: 0.35, harmonies: [] },
          dueto:       { name: 'Dueto de Terça', intensity: 0.8, retune: 0.4, harmonies: [{ steps: 2, gain: 0.55 }] },
          harmonia:    { name: 'Harmonia Cheia', intensity: 0.85, retune: 0.35, harmonies: [{ steps: 2, gain: 0.5 }, { steps: 4, gain: 0.42 }, { steps: 7, gain: 0.3 }] },
          coral:       { name: 'Coral de Festa', intensity: 0.75, retune: 0.45, harmonies: [{ steps: 2, gain: 0.5, detune: 6 }, { steps: 4, gain: 0.45, detune: -5 }, { steps: 7, gain: 0.35 }, { steps: -5, gain: 0.3, detune: 4 }] },
          chip:        { name: 'Efeito Chip', intensity: 1, retune: 0.1, harmonies: [], shift: 12 }
        }
      },
      {
        id: 'xote', name: 'Xote',
        desc: 'Correção suave e lenta, dueto romântico e coral leve.',
        presets: {
          soloNatural: { name: 'Solo Natural', intensity: 0.4, retune: 0.75, harmonies: [] },
          soloSuave:   { name: 'Solo Suave', intensity: 0.6, retune: 0.6, harmonies: [] },
          dueto:       { name: 'Dueto Romântico', intensity: 0.65, retune: 0.55, harmonies: [{ steps: 2, gain: 0.45 }] },
          coral:       { name: 'Coral Leve', intensity: 0.6, retune: 0.6, harmonies: [{ steps: 2, gain: 0.42, detune: 6 }, { steps: 4, gain: 0.36, detune: -5 }, { steps: 7, gain: 0.26 }] }
        }
      },
      {
        id: 'sertanejo', name: 'Sertanejo',
        desc: 'Dupla sertaneja: terça forte e presente, correção segura.',
        presets: {
          soloFirme:   { name: 'Solo Firme', intensity: 0.85, retune: 0.3, harmonies: [] },
          soloNatural: { name: 'Solo Natural', intensity: 0.55, retune: 0.5, harmonies: [] },
          dueto:       { name: 'Dueto de Terça', intensity: 0.85, retune: 0.3, harmonies: [{ steps: 2, gain: 0.72 }] },
          tercaSo:     { name: 'Só a Terça', intensity: 0.85, retune: 0.3, harmonies: [{ steps: 2, gain: 0.9 }] },
          harmonia:    { name: 'Harmonia de Dupla', intensity: 0.85, retune: 0.3, harmonies: [{ steps: 2, gain: 0.6 }, { steps: 4, gain: 0.45 }, { steps: 7, gain: 0.32 }] },
          coral:       { name: 'Coral Sertanejo', intensity: 0.8, retune: 0.35, harmonies: [{ steps: 2, gain: 0.55, detune: 6 }, { steps: 4, gain: 0.48, detune: -5 }, { steps: 7, gain: 0.36 }, { steps: -5, gain: 0.3, detune: 4 }] },
          chip:        { name: 'Efeito Chip', intensity: 1, retune: 0.1, harmonies: [], shift: 12 }
        }
      },
      {
        id: 'rock', name: 'Rock',
        desc: 'Voz crua e seca, correção rápida; harmonia e coral de palco.',
        presets: {
          soloCru:     { name: 'Solo Cru', intensity: 0.55, retune: 0.5, harmonies: [] },
          soloPotente: { name: 'Solo Potente', intensity: 0.95, retune: 0.2, harmonies: [] },
          dueto:       { name: 'Dueto de Palco', intensity: 0.85, retune: 0.3, harmonies: [{ steps: 2, gain: 0.5 }] },
          harmonia:    { name: 'Harmonia de Palco', intensity: 0.9, retune: 0.25, harmonies: [{ steps: 2, gain: 0.5 }, { steps: 4, gain: 0.4 }, { steps: 7, gain: 0.34 }] },
          coral:       { name: 'Coral de Arena', intensity: 0.85, retune: 0.3, harmonies: [{ steps: 2, gain: 0.52, detune: 7 }, { steps: 4, gain: 0.46, detune: -6 }, { steps: 7, gain: 0.38 }, { steps: -5, gain: 0.3, detune: 5 }] }
        }
      },
      {
        id: 'jazz', name: 'Jazz',
        desc: 'Correção mínima e elegante; dueto íntimo e coral de clube.',
        presets: {
          soloNatural:  { name: 'Solo Natural', intensity: 0.3, retune: 0.8, harmonies: [] },
          soloAveludado: { name: 'Solo Aveludado', intensity: 0.5, retune: 0.65, harmonies: [] },
          dueto:        { name: 'Dueto Íntimo', intensity: 0.5, retune: 0.6, harmonies: [{ steps: 2, gain: 0.4 }] },
          tercaSo:      { name: 'Terça de Jazz', intensity: 0.5, retune: 0.6, harmonies: [{ steps: 2, gain: 0.55 }] },
          coral:        { name: 'Coral de Clube', intensity: 0.5, retune: 0.6, harmonies: [{ steps: 2, gain: 0.4, detune: 5 }, { steps: 4, gain: 0.34, detune: -4 }, { steps: 7, gain: 0.26 }] }
        }
      },
      {
        id: 'rb-soul', name: 'R&B & Soul',
        desc: 'Voz expressiva com correção média; coral gospel é a assinatura.',
        presets: {
          soloNatural: { name: 'Solo Soul', intensity: 0.45, retune: 0.6, harmonies: [] },
          soloFirme:   { name: 'Solo Firme', intensity: 0.8, retune: 0.35, harmonies: [] },
          dueto:       { name: 'Dueto Soul', intensity: 0.75, retune: 0.4, harmonies: [{ steps: 2, gain: 0.55 }] },
          harmonia:    { name: 'Harmonia Cheia', intensity: 0.8, retune: 0.35, harmonies: [{ steps: 2, gain: 0.52 }, { steps: 4, gain: 0.44 }, { steps: 7, gain: 0.32 }] },
          coral:       { name: 'Coral Gospel', intensity: 0.8, retune: 0.4, harmonies: [{ steps: 2, gain: 0.55, detune: 6 }, { steps: 4, gain: 0.5, detune: -5 }, { steps: 7, gain: 0.4 }, { steps: -5, gain: 0.34, detune: 4 }] },
          chip:        { name: 'Efeito Chip', intensity: 1, retune: 0.1, harmonies: [], shift: 12 }
        }
      },
      {
        id: 'funk', name: 'Funk',
        desc: 'Voz seca e colada no groove; coral de baile e efeito chip.',
        presets: {
          soloSeco:  { name: 'Solo Seco', intensity: 0.85, retune: 0.2, harmonies: [] },
          soloFirme: { name: 'Solo Firme', intensity: 0.9, retune: 0.25, harmonies: [] },
          dueto:     { name: 'Dueto de Terça', intensity: 0.85, retune: 0.25, harmonies: [{ steps: 2, gain: 0.55 }] },
          coral:     { name: 'Coral de Baile', intensity: 0.85, retune: 0.3, harmonies: [{ steps: 2, gain: 0.52, detune: 6 }, { steps: 4, gain: 0.46, detune: -5 }, { steps: 7, gain: 0.36 }, { steps: -5, gain: 0.3, detune: 4 }] },
          chip:      { name: 'Efeito Chip', intensity: 1, retune: 0.08, harmonies: [], shift: 12 }
        }
      },
      {
        id: 'latin', name: 'Latin',
        desc: 'Voz quente e aberta; harmonias cheias e coral latino.',
        presets: {
          soloNatural: { name: 'Solo Natural', intensity: 0.5, retune: 0.55, harmonies: [] },
          soloFirme:   { name: 'Solo Firme', intensity: 0.85, retune: 0.35, harmonies: [] },
          dueto:       { name: 'Dueto de Terça', intensity: 0.8, retune: 0.4, harmonies: [{ steps: 2, gain: 0.58 }] },
          harmonia:    { name: 'Harmonia Cheia', intensity: 0.85, retune: 0.35, harmonies: [{ steps: 2, gain: 0.52 }, { steps: 4, gain: 0.44 }, { steps: 7, gain: 0.32 }] },
          coral:       { name: 'Coral Latino', intensity: 0.8, retune: 0.4, harmonies: [{ steps: 2, gain: 0.54, detune: 6 }, { steps: 4, gain: 0.48, detune: -5 }, { steps: 7, gain: 0.38 }, { steps: -5, gain: 0.32, detune: 4 }] }
        }
      }
    ],
    scales: [
      { id: 'chromatic', name: 'Chromatic' },
      { id: 'major', name: 'Major' },
      { id: 'minor', name: 'Minor' },
      { id: 'majorPent', name: 'Major Pentatonic' },
      { id: 'minorPent', name: 'Minor Pentatonic' },
      { id: 'custom', name: 'Custom' }
    ],
    intensities: [
      { id: 'light', name: 'Light', value: 0.35 },
      { id: 'medium', name: 'Medium', value: 0.6 },
      { id: 'heavy', name: 'Heavy', value: 0.85 },
      { id: 'heaviest', name: 'Heaviest', value: 1 }
    ]
  };
  // ===================== fim da configuração =====================

  const clamp = (v, lo, hi) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo; };
  function catById(id) { return APS_AUTOPITCH_CONFIG.categories.find(c => c.id === id) || APS_AUTOPITCH_CONFIG.categories[0]; }
  function firstPresetKey(cat) { return Object.keys(catById(cat).presets)[0]; }
  function presetOf(st) { const c = catById(st.cat); return c.presets[st.preset] || c.presets[firstPresetKey(st.cat)]; }

  function sanitize(st) {
    const o = { on: false, cat: 'forro', preset: 'soloNatural', intensity: 'heaviest', scale: 'chromatic', key: -1, custom: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], detected: null };
    if (!st || typeof st !== 'object') return o;
    o.on = !!st.on;
    if (APS_AUTOPITCH_CONFIG.categories.some(c => c.id === st.cat)) o.cat = st.cat;
    o.preset = catById(o.cat).presets[st.preset] ? st.preset : firstPresetKey(o.cat);
    if (APS_AUTOPITCH_CONFIG.intensities.some(i => i.id === st.intensity)) o.intensity = st.intensity;
    if (APS_AUTOPITCH_CONFIG.scales.some(s => s.id === st.scale)) o.scale = st.scale;
    if (Number.isFinite(Number(st.key))) o.key = clamp(Math.round(Number(st.key)), -1, 11);
    if (Array.isArray(st.custom)) { const c = st.custom.filter(x => Number.isInteger(x) && x >= 0 && x <= 11); if (c.length) o.custom = [...new Set(c)].sort((a, b) => a - b); }
    if (st.detected && Number.isFinite(Number(st.detected.root))) o.detected = { root: clamp(Math.round(st.detected.root), 0, 11), mode: st.detected.mode === 'minor' ? 'minor' : 'major' };
    return o;
  }
  function workletParams(st) {
    const p = presetOf(st);
    const inten = APS_AUTOPITCH_CONFIG.intensities.find(i => i.id === st.intensity) || APS_AUTOPITCH_CONFIG.intensities[3];
    const base = Math.min(1, inten.value * (p.intensity / 0.85 || 1));
    const harmonies = p.harmonies.map(h => ({ steps: h.steps, gain: h.gain, detune: h.detune || 0 }));
    const out = {
      on: !!st.on,
      intensity: p.shift ? 1 : base,
      retune: p.retune,
      key: st.key >= 0 ? st.key : (st.detected ? st.detected.root : 0),
      scale: p.shift ? 'chromatic' : st.scale,
      custom: st.custom,
      harmonies: p.shift ? [] : harmonies,
      leadGain: 1
    };
    out.shift = p.shift || 0; // Chip: voz principal deslocada (+12 semitons)
    if (p.shift) out.forcedShift = p.shift; // usado pelo fallback sem worklet
    return out;
  }

  // ------------------------------------------------------------- worklet
  const loadedFor = new WeakSet();
  function ensureWorklet(audio) {
    if (!audio || !audio.audioWorklet || typeof AudioWorkletNode === 'undefined') return Promise.resolve(false);
    if (loadedFor.has(audio)) return Promise.resolve(true);
    return audio.audioWorklet.addModule('./aps-autopitch-worklet.js').then(() => { loadedFor.add(audio); return true; }).catch(() => false);
  }
  // monta o nó do AutoPitch: {input, output, nodes, setParams, isWorklet}
  function build(audio, st) {
    const input = audio.createGain(), output = audio.createGain();
    const nodes = [input, output];
    const params = workletParams(st);
    if (loadedFor.has(audio) && typeof AudioWorkletNode !== 'undefined') {
      try {
        const node = new AudioWorkletNode(audio, 'aps-autopitch', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: params });
        nodes.push(node);
        input.connect(node); node.connect(output);
        return { input, output, nodes, isWorklet: true, setParams(next) { try { node.port.postMessage({ type: 'params', params: workletParams(next) }); } catch (e) {} }, dispose() { nodes.forEach(n => { try { n.disconnect(); } catch (e) {} }); } };
      } catch (e) { /* cai para o fallback */ }
    }
    // Fallback sem worklet: harmonias fixas por pitch-shifter granular do núcleo (sem correção).
    const core = root.APSFxCore;
    let chainIn = input, handles = [];
    if (params.forcedShift && core) {
      const v = core.BUILDERS.pitch(audio, core.BY_ID['pitch-shifter'], { semi: params.forcedShift, mix: 100, dry: 0 });
      input.connect(v.input); chainIn = v.output; handles.push(v); nodes.push(...v.nodes);
    }
    (params.harmonies || []).forEach(h => {
      if (!core) return;
      const semis = h.steps >= 0 ? [0, 4, 7, 12][Math.min(3, Math.round(h.steps / 2))] || 4 : -7;
      const v = core.BUILDERS.pitch(audio, core.BY_ID['pitch-shifter'], { semi: semis, mix: 100, dry: 0 });
      const g = audio.createGain(); g.gain.value = h.gain || 0.4;
      input.connect(v.input); v.output.connect(g); g.connect(output); handles.push(v); nodes.push(...v.nodes, g);
    });
    chainIn.connect(output);
    return { input, output, nodes, isWorklet: false, setParams() {}, dispose() { nodes.forEach(n => { try { n.disconnect(); } catch (e) {} }); } };
  }

  // ------------------------------------------------------------- interface
  function mount(container, track, hooks) {
    hooks = hooks || {};
    const onStruct = hooks.onStructure || (() => {});
    const onParam = hooks.onParam || (() => {});
    track.autoPitch = sanitize(track.autoPitch);
    const st = track.autoPitch;
    const wrap = document.createElement('section');
    wrap.className = 'aps-ap-wrap';
    wrap.innerHTML = '<div class="aps-ap-head"><h3>🎤 AutoPitch APS</h3></div>';
    const head = wrap.querySelector('.aps-ap-head');
    const onLabel = document.createElement('label'); onLabel.className = 'check';
    const onBox = document.createElement('input'); onBox.type = 'checkbox'; onBox.checked = st.on;
    onBox.onchange = () => { st.on = onBox.checked; onStruct(); };
    onLabel.append(onBox, document.createTextNode(' Ligado'));
    head.append(onLabel);
    const body = document.createElement('div'); body.className = 'aps-ap-body';
    wrap.append(body);

    const mkSelect = (label, values, current, cb) => {
      const l = document.createElement('label'); l.className = 'aps-ap-field'; l.append(document.createTextNode(label));
      const sel = document.createElement('select'); sel.className = 'text';
      values.forEach(([v, n]) => sel.add(new Option(n, v)));
      sel.value = current; sel.onchange = () => cb(sel.value);
      l.append(sel); body.append(l); return sel;
    };
    const catSel = mkSelect('Category (estilo)', APS_AUTOPITCH_CONFIG.categories.map(c => [c.id, c.name]), st.cat, v => { st.cat = v; st.preset = firstPresetKey(v); onStruct(); mountRefresh(); });
    const presetSel = mkSelect('Preset', [], st.preset, v => { st.preset = v; onParam(); });
    function fillPresets() {
      presetSel.replaceChildren();
      Object.entries(catById(st.cat).presets).forEach(([id, p]) => presetSel.add(new Option(p.name, id)));
      presetSel.value = st.preset;
      desc.textContent = catById(st.cat).desc || '';
    }
    const desc = document.createElement('p'); desc.className = 'sub'; body.append(desc);
    mkSelect('Pitch Correction Intensity', APS_AUTOPITCH_CONFIG.intensities.map(i => [i.id, i.name]), st.intensity, v => { st.intensity = v; onParam(); });
    mkSelect('Scale', APS_AUTOPITCH_CONFIG.scales.map(s => [s.id, s.name]), st.scale, v => { st.scale = v; customBox.style.display = v === 'custom' ? 'flex' : 'none'; onParam(); });
    const keySel = mkSelect('Key (tom)', [[-1, 'Auto (AutoDetect)'], ...((root.APSFxCore && root.APSFxCore.NOTE_NAMES) || ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']).map((n, i) => [i, n])], String(st.key), v => { st.key = Number(v); onParam(); });

    // notas da escala custom
    const customBox = document.createElement('div'); customBox.className = 'aps-ap-custom'; customBox.style.display = st.scale === 'custom' ? 'flex' : 'none';
    const NOTE_NAMES = (root.APSFxCore && root.APSFxCore.NOTE_NAMES) || ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    NOTE_NAMES.forEach((n, pc) => {
      const l = document.createElement('label'); l.className = 'aps-ap-note';
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = st.custom.includes(pc);
      cb.onchange = () => { st.custom = NOTE_NAMES.map((_, i) => i).filter(i => customBox.querySelectorAll('input')[i].checked); if (!st.custom.length) st.custom = [pc]; onParam(); };
      l.append(cb, document.createTextNode(n)); customBox.append(l);
    });
    body.append(customBox);

    // AutoDetect Key: detector de tom no buffer da faixa
    const detBtn = document.createElement('button'); detBtn.className = 'mini block accent'; detBtn.type = 'button';
    detBtn.textContent = '🎯 AutoDetect Key — detectar o tom desta faixa';
    const detMsg = document.createElement('p'); detMsg.className = 'sub';
    if (st.detected) detMsg.textContent = 'Tom detectado: ' + NOTE_NAMES[st.detected.root] + ' ' + (st.detected.mode === 'minor' ? 'menor' : 'maior') + '.';
    detBtn.onclick = () => {
      try {
        const core = root.APSFxCore; if (!core || !track.buf) throw Error('Sem áudio para analisar.');
        detMsg.textContent = 'Analisando a faixa…';
        setTimeout(() => {
          const k = core.detectKey(track.buf);
          if (!k) { detMsg.textContent = 'Não consegui detectar o tom (áudio curto ou sem altura clara). Escolha a Key manualmente.'; return; }
          st.detected = { root: k.root, mode: k.mode };
          st.key = -1; keySel.value = '-1';
          st.scale = k.mode === 'minor' ? 'minor' : 'major';
          detMsg.textContent = 'Tom detectado: ' + k.rootName + ' ' + (k.mode === 'minor' ? 'menor' : 'maior') + ' (confiança ' + Math.round(k.confidence * 100) + '%). AutoPitch ajustado para essa escala.';
          onParam();
        }, 30);
      } catch (e) { detMsg.textContent = String(e.message || e); }
    };
    body.append(detBtn, detMsg);

    // Volume / Pan / Reverb da faixa (mesmos campos do painel principal)
    const mkSlider = (label, min, max, step, get, set) => {
      const row = document.createElement('div'); row.className = 'fxrow';
      const l = document.createElement('label'); const b = document.createElement('b'); l.append(document.createTextNode(label), b);
      const inp = document.createElement('input'); inp.type = 'range'; inp.min = min; inp.max = max; inp.step = step; inp.value = get();
      const show = () => { b.textContent = ' ' + inp.value; }; show();
      inp.oninput = () => { set(Number(inp.value)); show(); onParam(); };
      row.append(l, inp); body.append(row);
    };
    if (typeof track.gain === 'number') mkSlider('Volume da faixa', 0, 150, 1, () => track.gain, v => { track.gain = v; });
    if (typeof track.pan === 'number') mkSlider('Pan', -100, 100, 1, () => track.pan, v => { track.pan = v; });
    if (typeof track.reverb === 'number') mkSlider('Reverb da faixa', 0, 40, 1, () => track.reverb, v => { track.reverb = v; });

    const note = document.createElement('p'); note.className = 'sub';
    note.textContent = 'Correção monofônica em tempo real (voz/instrumento solo). Presets mudam intensidade, velocidade e harmonias por graus da escala.';
    body.append(note);
    function mountRefresh() { fillPresets(); }
    fillPresets();
    container.append(wrap);
    return wrap;
  }

  const api = { CONFIG: APS_AUTOPITCH_CONFIG, sanitize, workletParams, ensureWorklet, build, mount, catById, presetOf };
  root.APSAutoPitch = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
