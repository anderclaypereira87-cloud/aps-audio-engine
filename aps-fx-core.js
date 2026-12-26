/**
 * APS — núcleo do rack de efeitos por pista (catálogo próprio do APS;
 * a lista de referência do que existe veio do catálogo do BandLab, mas
 * nomes, organização e implementação são do APS).
 * Sem DOM: catálogo, DSP (Web Audio), sanitização, prompt->cadeia e detector de tom.
 * Usado pela DAW (daw.html) e pelos testes em Node.
 */
(function (root) {
  'use strict';

  // ---------------------------------------------------------------- utilidades
  function clamp(v, lo, hi) { const n = Number(v); if (!Number.isFinite(n)) return lo; return Math.min(hi, Math.max(lo, n)); }
  function db2lin(db) { return Math.pow(10, Number(db) / 20); }
  function lin2db(x) { return 20 * Math.log10(Math.max(1e-6, x)); }
  // ruído determinístico (para IRs iguais em qualquer contexto)
  function rng(seed) { let s = (seed >>> 0) || 1; return () => { s = (Math.imul(1664525, s) + 1013904223) | 0; return ((s >>> 0) / 4294967296) * 2 - 1; }; }

  // ------------------------------------------------- respostas ao impulso (IR)
  const irCache = new Map();
  function makeIR(audio, kind, decayS) {
    const key = kind + ':' + decayS + ':' + audio.sampleRate;
    if (irCache.has(key)) return irCache.get(key);
    const sr = audio.sampleRate, len = Math.max(256, Math.round(decayS * sr));
    const buf = audio.createBuffer(2, len, sr), rnd = rng(1234567 + len);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c); let lp = 0, bp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / len, n = rnd();
        let v;
        if (kind === 'spring') { // dispersão de mola: chirps ressonantes decaindo
          const f = 900 + 2600 * Math.pow(1 - t, 1.6);
          v = n * 0.35 + Math.sin(2 * Math.PI * f * (i / sr)) * Math.exp(-3.2 * t) * 0.5;
          v *= Math.pow(1 - t, 1.4);
        } else if (kind === 'cab') { // gabinete: burst curto filtrado (feito curto pelo chamador)
          lp += 0.24 * (n - lp); bp += 0.10 * (lp - bp); v = (lp * 0.8 + bp * 0.5) * Math.pow(1 - t, 2.2);
        } else { // sala/hall/plate: ruído com damping progressivo (perde agudos)
          const a = 0.06 + 0.5 * t; lp += a * (n - lp); v = lp * 2.4 * Math.pow(1 - t, 2.0) * Math.exp(-1.1 * t);
        }
        d[i] = v;
      }
    }
    if (irCache.size > 24) irCache.clear();
    irCache.set(key, buf); return buf;
  }

  // ------------------------------------------------------------------- curvas
  function curveSoft(k) { const n = 256, c = new Float32Array(n); for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; c[i] = Math.tanh(k * x); } return c; }
  function curveHard(k) { const n = 256, c = new Float32Array(n); const th = 1 / Math.max(1, k); for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; c[i] = clamp(x * k, -1, 1) * th * Math.min(1, k); if (c[i] > 1) c[i] = 1; if (c[i] < -1) c[i] = -1; } return c; }
  function curveFuzz(k) { const n = 256, c = new Float32Array(n); for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; const y = x >= 0 ? Math.tanh(k * x * 1.6) : Math.tanh(k * x * 0.55); c[i] = y; } return c; }
  function curveBits(bits) { const n = 256, c = new Float32Array(n), steps = Math.pow(2, clamp(bits, 2, 16)); for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; c[i] = Math.round(x * steps) / steps; } return c; }
  function curveGate(thLin, floorLin) { const n = 256, c = new Float32Array(n); for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1, a = Math.abs(x); c[i] = a < thLin ? x * floorLin : x; } return c; }
  function distCurve(type, k) { return type === 'hard' ? curveHard(k) : type === 'fuzz' ? curveFuzz(k) : curveSoft(k); }

  // ------------------------------------------------------------- esquema de parâmetros
  // P = parâmetro numérico; S = seleção (valor string); T = liga/desliga (0/1)
  const P = (k, label, min, max, def, step, unit) => ({ k, label, min, max, def, step: step == null ? (max - min) / 100 : step, unit: unit || '', type: 'range' });
  const S = (k, label, options, def) => ({ k, label, type: 'select', options: options.map(o => Array.isArray(o) ? { v: o[0], label: o[1] } : { v: o, label: o }), def });

  const COMP_PARAMS = [P('th', 'Threshold', -48, 0, -18, 0.5, ' dB'), P('ratio', 'Ratio', 1, 20, 3, 0.1, ':1'), P('knee', 'Knee', 0, 40, 12, 0.5, ' dB'), P('attack', 'Attack', 0, 250, 12, 0.5, ' ms'), P('release', 'Release', 10, 1000, 180, 1, ' ms'), P('makeup', 'Makeup', 0, 24, 2, 0.1, ' dB')];
  const withDefs = (params, defs) => params.map(p => defs && defs[p.k] != null ? { ...p, def: defs[p.k] } : p);

  // ------------------------------------------------------------------ catálogo
  // Cada efeito: id, nome exibido, categorias, engine e parâmetros (com defaults do preset).
  const E = (id, name, cats, engine, params, extra) => Object.assign({ id, name, cats, engine, params: params || [] }, extra || {});
  const CATS = [
    ['favorites', 'Favoritos'], ['recommended', 'Essenciais APS'], ['oneknobs', 'Um Toque'], ['polish', 'Polimento'],
    ['amps', 'Amplificadores'], ['pitch', 'Pitch e Harmonias'], ['compressor', 'Compressores'], ['limiter', 'Limitadores'],
    ['rhythmic', 'Ritmo'], ['eq', 'Equalizadores'], ['delay', 'Delays e Ecos'], ['modulation', 'Modulação'],
    ['distortion', 'Distorções'], ['saturation', 'Saturação e Calor'], ['reverb', 'Reverbs e Espaços'], ['utility', 'Utilidades'], ['legacy', 'Clássicos APS']
  ];

  const EFFECTS = [
    // Favorites (o mecanismo é dinâmico; Gain já vem favoritado)
    E('gain', 'Ganho', ['favorites', 'utility'], 'gain', [P('gain', 'Gain', -24, 24, 0, 0.1, ' dB')]),
    // Recommended
    E('vocal-verb', 'Reverb de Voz', ['recommended', 'reverb'], 'reverb', [P('decay', 'Tamanho', 0.3, 6, 2.2, 0.05, ' s'), P('mix', 'Mix', 0, 100, 32, 1, '%'), P('predelay', 'Pré-delay', 0, 120, 24, 1, ' ms'), P('damp', 'Damping', 800, 16000, 7500, 50, ' Hz')], { ir: 'plate' }),
    E('shimmer', 'Reverb Cintilante', ['recommended', 'reverb'], 'reverb', [P('decay', 'Tamanho', 0.5, 8, 3.6, 0.05, ' s'), P('mix', 'Mix', 0, 100, 38, 1, '%'), P('predelay', 'Pré-delay', 0, 120, 10, 1, ' ms'), P('damp', 'Damping', 800, 18000, 11000, 50, ' Hz')], { ir: 'hall', shimmer: true }),
    E('visual-eq', 'EQ Visual', ['recommended', 'eq'], 'eqbands', [], { bands: [100, 400, 1200, 3500, 9000] }),
    E('multiband-comp', 'Compressor Multibanda', ['recommended', 'compressor'], 'multiband', [P('th', 'Threshold', -42, 0, -20, 0.5, ' dB'), P('ratio', 'Ratio', 1, 10, 3, 0.1, ':1'), P('attack', 'Attack', 1, 200, 25, 1, ' ms'), P('release', 'Release', 20, 800, 200, 1, ' ms'), P('low', 'Graves', -12, 12, 0, 0.1, ' dB'), P('mid', 'Médios', -12, 12, 0, 0.1, ' dB'), P('high', 'Agudos', -12, 12, 0, 0.1, ' dB'), P('makeup', 'Makeup', 0, 18, 1, 0.1, ' dB')]),
    E('clean-limiter', 'Limitador Transparente', ['recommended', 'limiter'], 'limiter', [P('ceiling', 'Teto', -12, 0, -1, 0.1, ' dB'), P('release', 'Release', 20, 600, 120, 1, ' ms'), P('drive', 'Entrada', 0, 18, 0, 0.1, ' dB')]),
    E('eq3-m', 'EQ Paramétrico 3', ['recommended', 'eq'], 'eq3', [P('low', 'Graves', -15, 15, 0, 0.1, ' dB'), P('mid', 'Médios', -15, 15, 0, 0.1, ' dB'), P('midFreq', 'Freq. médios', 200, 6000, 1000, 10, ' Hz'), P('high', 'Agudos', -15, 15, 0, 0.1, ' dB')]),
    E('filter-echo-plus', 'Eco Filtrado +', ['recommended', 'delay'], 'delay', [P('time', 'Tempo', 20, 1500, 340, 1, ' ms'), P('feedback', 'Feedback', 0, 85, 38, 1, '%'), P('mix', 'Mix', 0, 100, 30, 1, '%'), P('damp', 'Filtro no retorno', 400, 16000, 3200, 50, ' Hz')]),
    E('graphic-eq', 'EQ Gráfico 10', ['recommended', 'eq'], 'eqbands', [], { bands: [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] }),
    E('gater', 'Corte Rítmico', ['recommended', 'rhythmic'], 'gater', [P('rate', 'Velocidade', 0.5, 16, 4, 0.1, ' Hz'), P('depth', 'Profundidade', 0, 100, 80, 1, '%'), S('shape', 'Forma', [['square', 'Quadrada'], ['pulse', 'Pulso'], ['sine', 'Senoidal']], 'square')]),
    E('st-chorus', 'Chorus Estéreo', ['recommended', 'modulation'], 'chorus', [P('rate', 'Rate', 0.05, 8, 0.9, 0.01, ' Hz'), P('depth', 'Depth', 0, 12, 4.5, 0.1, ' ms'), P('mix', 'Mix', 0, 100, 42, 1, '%'), P('feedback', 'Feedback', 0, 60, 8, 1, '%')], { taps: 2, stereo: true }),
    E('studio-reverb', 'Reverb de Estúdio', ['recommended', 'reverb'], 'reverb', [P('decay', 'Tamanho', 0.3, 6, 1.8, 0.05, ' s'), P('mix', 'Mix', 0, 100, 26, 1, '%'), P('predelay', 'Pré-delay', 0, 120, 8, 1, ' ms'), P('damp', 'Damping', 800, 16000, 9000, 50, ' Hz')], { ir: 'hall' }),
    E('teclab-ba2a', 'Compressor Óptico APS', ['recommended', 'compressor', 'limiter'], 'comp', withDefs(COMP_PARAMS, { th: -26, ratio: 3, knee: 24, attack: 90, release: 420, makeup: 3 }), { opto: true }),
    E('vocal-enhancer', 'Realce de Voz', ['recommended', 'saturation'], 'enhancer', [P('clarity', 'Clareza', 0, 12, 4, 0.1, ' dB'), P('body', 'Corpo', 0, 12, 2, 0.1, ' dB'), P('air', 'Ar', 0, 12, 3, 0.1, ' dB'), P('amount', 'Quantidade', 0, 100, 60, 1, '%')]),
    E('shaper', 'Modelador de Som', ['recommended', 'compressor'], 'shaper', [P('shape', 'Shape', 0, 100, 35, 1, '%'), P('attack', 'Ataque', 0, 100, 30, 1, '%'), P('mix', 'Mix', 0, 100, 80, 1, '%')]),
    // One Knobs
    E('brighter', 'Mais Brilho', ['oneknobs', 'eq'], 'oneknob', [P('amount', 'Quantidade', 0, 100, 50, 1, '%')], { knob: 'bright' }),
    E('echo', 'Eco Rápido', ['oneknobs', 'delay'], 'oneknob', [P('amount', 'Quantidade', 0, 100, 40, 1, '%')], { knob: 'echo' }),
    E('punchy', 'Mais Punch', ['oneknobs'], 'oneknob', [P('amount', 'Quantidade', 0, 100, 55, 1, '%')], { knob: 'punch' }),
    E('room', 'Sala Pequena', ['oneknobs', 'reverb'], 'oneknob', [P('amount', 'Quantidade', 0, 100, 40, 1, '%')], { knob: 'room' }),
    E('bassy', 'Mais Grave', ['oneknobs', 'eq'], 'oneknob', [P('amount', 'Quantidade', 0, 100, 50, 1, '%')], { knob: 'bass' }),
    E('leveller', 'Nivelador Rápido', ['oneknobs'], 'oneknob', [P('amount', 'Quantidade', 0, 100, 55, 1, '%')], { knob: 'level' }),
    E('dirty', 'Sujeira Boa', ['oneknobs', 'saturation'], 'oneknob', [P('amount', 'Quantidade', 0, 100, 45, 1, '%')], { knob: 'dirty' }),
    E('toasty', 'Calor Analógico', ['oneknobs', 'saturation'], 'oneknob', [P('amount', 'Quantidade', 0, 100, 45, 1, '%')], { knob: 'toast' }),
    // Polish
    E('feedback-killer', 'Anti-Microfonia', ['polish', 'utility'], 'notch', [P('depth', 'Corte', 0, 24, 12, 0.5, ' dB'), P('shift', 'Deslocar freq.', 0.5, 2, 1, 0.01, 'x')]),
    E('deesser', 'Domador de Sibilância', ['polish'], 'deesser', [P('freq', 'Frequência', 2000, 12000, 6500, 50, ' Hz'), P('amount', 'Redução', 0, 18, 6, 0.1, ' dB'), P('q', 'Largura', 0.5, 8, 2.5, 0.1, '')]),
    E('noise-gate', 'Portão de Ruído', ['polish'], 'gate', [P('th', 'Threshold', -70, -5, -42, 0.5, ' dB'), P('floor', 'Piso', -60, 0, -48, 1, ' dB')]),
    // Amps & Cabs
    E('guitar-amp', 'Amplificador de Guitarra', ['amps'], 'amp', [P('drive', 'Drive', 0, 100, 40, 1, '%'), P('bass', 'Graves', -12, 12, 1, 0.1, ' dB'), P('mid', 'Médios', -12, 12, 0, 0.1, ' dB'), P('treble', 'Agudos', -12, 12, 1, 0.1, ' dB'), P('presence', 'Presença', -12, 12, 0, 0.1, ' dB'), P('master', 'Master', -12, 12, 0, 0.1, ' dB'), P('cab', 'Gabinete', 0, 100, 80, 1, '%')]),
    E('guitar-cab', 'Gabinete de Guitarra', ['amps'], 'cab', [P('mic', 'Posição do mic', 0, 100, 40, 1, '%'), P('mix', 'Mix', 0, 100, 100, 1, '%')]),
    E('multi-amp-pro', 'Amplificador Pro', ['amps'], 'amp', [P('drive', 'Drive', 0, 100, 55, 1, '%'), P('bass', 'Graves', -12, 12, 2, 0.1, ' dB'), P('mid', 'Médios', -12, 12, 1, 0.1, ' dB'), P('treble', 'Agudos', -12, 12, 2, 0.1, ' dB'), P('presence', 'Presença', -12, 12, 2, 0.1, ' dB'), P('master', 'Master', -12, 12, 1, 0.1, ' dB'), P('cab', 'Gabinete', 0, 100, 90, 1, '%')], { pro: true }),
    E('multi-cab-pro', 'Gabinete Pro', ['amps'], 'cab', [P('mic', 'Posição do mic', 0, 100, 50, 1, '%'), P('mix', 'Mix', 0, 100, 100, 1, '%'), P('room', 'Sala', 0, 100, 15, 1, '%')], { pro: true }),
    // Pitch Shift
    E('multi-shifter', 'Harmonizador Duplo', ['pitch'], 'multishift', [P('semi1', 'Voz 1 (semitons)', -12, 12, 4, 1, ''), P('gain1', 'Vol. voz 1', 0, 100, 60, 1, '%'), P('semi2', 'Voz 2 (semitons)', -12, 12, 7, 1, ''), P('gain2', 'Vol. voz 2', 0, 100, 45, 1, '%'), P('dry', 'Voz original', 0, 100, 80, 1, '%')]),
    E('pitch-shifter', 'Transpositor', ['pitch'], 'pitch', [P('semi', 'Semitons', -12, 12, 0, 0.5, ''), P('mix', 'Mix', 0, 100, 100, 1, '%'), P('dry', 'Dry', 0, 100, 0, 1, '%')]),
    E('dual-octaver', 'Oitavador Duplo', ['pitch'], 'multishift', [P('semi1', 'Oitava abaixo', -12, -12, -12, 1, ''), P('gain1', 'Vol. -8va', 0, 100, 55, 1, '%'), P('semi2', 'Oitava acima', 12, 12, 12, 1, ''), P('gain2', 'Vol. +8va', 0, 100, 35, 1, '%'), P('dry', 'Voz original', 0, 100, 90, 1, '%')], { fixedPitch: true }),
    // Compressor
    E('comp-leveller', 'Nivelador', ['compressor'], 'comp', withDefs(COMP_PARAMS, { th: -24, ratio: 2.5, knee: 18, attack: 40, release: 300, makeup: 3 })),
    E('comp-punchy', 'Compressor Punch', ['compressor'], 'comp', withDefs(COMP_PARAMS, { th: -20, ratio: 4, knee: 8, attack: 3, release: 120, makeup: 3 })),
    E('compander', 'Compansor', ['compressor'], 'compander', [P('th', 'Threshold', -48, 0, -22, 0.5, ' dB'), P('ratio', 'Ratio', 1, 10, 2.5, 0.1, ':1'), P('gate', 'Expansor/Gate', -70, -10, -48, 1, ' dB'), P('makeup', 'Makeup', 0, 18, 2, 0.1, ' dB')]),
    E('digi-comp', 'Compressor Digital', ['compressor'], 'comp', withDefs(COMP_PARAMS, { th: -18, ratio: 5, knee: 0, attack: 1, release: 90, makeup: 2 })),
    E('fbk-compressor', 'Compressor Feedback', ['compressor'], 'comp', withDefs(COMP_PARAMS, { th: -22, ratio: 3.5, knee: 14, attack: 25, release: 260, makeup: 2.5 }), { feedback: true }),
    E('gtr-squeeze', 'Compressão de Guitarra', ['compressor'], 'comp', withDefs(COMP_PARAMS, { th: -24, ratio: 3, knee: 16, attack: 18, release: 200, makeup: 4 })),
    // Limiter
    E('bl-1176', 'Limitador FET Rápido', ['limiter'], 'limiter', [P('ceiling', 'Saída', -12, 0, -2, 0.1, ' dB'), P('release', 'Release', 20, 400, 60, 1, ' ms'), P('drive', 'Entrada', 0, 24, 8, 0.1, ' dB')], { fet: true }),
    E('vintage-limiter', 'Limitador Vintage', ['limiter'], 'limiter', [P('ceiling', 'Teto', -12, 0, -1.5, 0.1, ' dB'), P('release', 'Release', 60, 900, 320, 1, ' ms'), P('drive', 'Entrada', 0, 18, 3, 0.1, ' dB')], { vintage: true }),
    // Rhythmic
    E('pumper', 'Pulsar Rítmico', ['rhythmic'], 'gater', [P('rate', 'Velocidade', 0.25, 8, 2, 0.05, ' Hz'), P('depth', 'Profundidade', 0, 100, 55, 1, '%'), S('shape', 'Forma', [['sine', 'Senoidal'], ['pulse', 'Pulso'], ['square', 'Quadrada']], 'sine')]),
    // EQ
    E('ez-eq', 'EQ Fácil 3', ['eq'], 'eq3', [P('low', 'Graves', -15, 15, 0, 0.1, ' dB'), P('mid', 'Médios', -15, 15, 0, 0.1, ' dB'), P('midFreq', 'Freq. médios', 300, 4000, 900, 10, ' Hz'), P('high', 'Agudos', -15, 15, 0, 0.1, ' dB')]),
    E('multi-filter', 'Multifiltro', ['eq'], 'multifilter', [P('hp', 'Corta graves', 20, 1000, 30, 1, ' Hz'), P('lp', 'Corta agudos', 1000, 20000, 16000, 50, ' Hz'), P('peakFreq', 'Pico: freq.', 100, 10000, 1000, 10, ' Hz'), P('peakGain', 'Pico: ganho', -15, 15, 0, 0.1, ' dB'), P('peakQ', 'Pico: largura', 0.3, 10, 1, 0.1, '')]),
    // Delay
    E('d-delay-plus', 'Delay Preciso +', ['delay'], 'delay', [P('time', 'Tempo', 20, 2000, 375, 1, ' ms'), P('feedback', 'Feedback', 0, 88, 32, 1, '%'), P('mix', 'Mix', 0, 100, 26, 1, '%'), P('damp', 'Damping', 0, 18000, 0, 50, ' Hz')]),
    E('ping-pong-delay', 'Eco Alternado', ['delay'], 'pingpong', [P('time', 'Tempo', 40, 1500, 375, 1, ' ms'), P('feedback', 'Feedback', 0, 85, 36, 1, '%'), P('mix', 'Mix', 0, 100, 30, 1, '%')]),
    // Modulation
    E('auto-filter', 'Filtro Automático', ['modulation'], 'autofilter', [P('rate', 'Rate', 0.05, 10, 0.8, 0.01, ' Hz'), P('depth', 'Depth', 0, 100, 60, 1, '%'), P('base', 'Freq. base', 100, 6000, 700, 10, ' Hz'), P('q', 'Ressonância', 0.5, 12, 4, 0.1, '')], { ftype: 'lowpass' }),
    E('auto-pan', 'Pan Automático', ['modulation'], 'autopan', [P('rate', 'Rate', 0.05, 10, 1.2, 0.01, ' Hz'), P('depth', 'Depth', 0, 100, 70, 1, '%')]),
    E('auto-wah', 'Wah Automático', ['modulation'], 'autofilter', [P('rate', 'Rate', 0.1, 10, 2.2, 0.01, ' Hz'), P('depth', 'Depth', 0, 100, 75, 1, '%'), P('base', 'Freq. base', 200, 3000, 500, 10, ' Hz'), P('q', 'Ressonância', 1, 16, 8, 0.1, '')], { ftype: 'bandpass' }),
    E('chorus-ensemble', 'Chorus Conjunto', ['modulation'], 'chorus', [P('rate', 'Rate', 0.05, 6, 0.6, 0.01, ' Hz'), P('depth', 'Depth', 0, 12, 5.5, 0.1, ' ms'), P('mix', 'Mix', 0, 100, 50, 1, '%'), P('feedback', 'Feedback', 0, 60, 0, 1, '%')], { taps: 3, stereo: true }),
    E('dimension-b', 'Chorus Espacial', ['modulation'], 'chorus', [P('rate', 'Rate', 0.05, 3, 0.45, 0.01, ' Hz'), P('depth', 'Depth', 0, 8, 2.2, 0.1, ' ms'), P('mix', 'Mix', 0, 100, 55, 1, '%'), P('feedback', 'Feedback', 0, 40, 0, 1, '%')], { taps: 2, stereo: true, subtle: true }),
    E('little-rock', 'Phaser Leve', ['modulation'], 'phaser', [P('rate', 'Rate', 0.05, 6, 0.7, 0.01, ' Hz'), P('depth', 'Depth', 0, 100, 65, 1, '%'), P('mix', 'Mix', 0, 100, 50, 1, '%'), P('feedback', 'Feedback', 0, 80, 30, 1, '%')], { stages: 2 }),
    E('phase-45', 'Phaser Clássico', ['modulation'], 'phaser', [P('rate', 'Rate', 0.05, 8, 1.1, 0.01, ' Hz'), P('depth', 'Depth', 0, 100, 70, 1, '%'), P('mix', 'Mix', 0, 100, 50, 1, '%'), P('feedback', 'Feedback', 0, 80, 10, 1, '%')], { stages: 2 }),
    E('phase-72', 'Phaser Profundo', ['modulation'], 'phaser', [P('rate', 'Rate', 0.05, 8, 0.9, 0.01, ' Hz'), P('depth', 'Depth', 0, 100, 75, 1, '%'), P('mix', 'Mix', 0, 100, 50, 1, '%'), P('feedback', 'Feedback', 0, 85, 35, 1, '%')], { stages: 3 }),
    E('st-tremolo', 'Tremolo Estéreo', ['modulation'], 'tremolo', [P('rate', 'Rate', 0.1, 14, 5, 0.05, ' Hz'), P('depth', 'Depth', 0, 100, 55, 1, '%')], { stereo: true }),
    E('vibetoo', 'Vibe APS', ['modulation'], 'chorus', [P('rate', 'Rate', 0.1, 9, 4.5, 0.01, ' Hz'), P('depth', 'Depth', 0, 14, 8, 0.1, ' ms'), P('mix', 'Mix', 0, 100, 65, 1, '%'), P('feedback', 'Feedback', 0, 60, 18, 1, '%')], { taps: 1, vibrato: true }),
    E('vocal-doubler', 'Voz Dobrada', ['modulation'], 'doubler', [P('delay', 'Atraso', 5, 40, 16, 0.5, ' ms'), P('detune', 'Detune', 0, 25, 9, 0.5, ' cents'), P('mix', 'Mix', 0, 100, 45, 1, '%')]),
    // Distortion
    E('bit-bandit', 'Destruidor de Bits', ['distortion'], 'bitcrush', [P('bits', 'Bits', 2, 14, 7, 1, ''), P('alias', 'Aliasing', 800, 18000, 5200, 50, ' Hz'), P('mix', 'Mix', 0, 100, 70, 1, '%'), P('drive', 'Drive', 0, 24, 6, 0.1, ' dB')]),
    E('bitcrusher', 'Redutor de Bits', ['distortion'], 'bitcrush', [P('bits', 'Bits', 2, 16, 10, 1, ''), P('alias', 'Aliasing', 800, 20000, 12000, 50, ' Hz'), P('mix', 'Mix', 0, 100, 60, 1, '%'), P('drive', 'Drive', 0, 24, 0, 0.1, ' dB')]),
    E('bl-driver', 'Drive Macio', ['distortion'], 'dist', [P('drive', 'Drive', 0, 100, 45, 1, '%'), P('tone', 'Tone', 800, 12000, 5200, 50, ' Hz'), P('mix', 'Mix', 0, 100, 100, 1, '%'), P('level', 'Level', -18, 18, 0, 0.1, ' dB')], { curve: 'soft', pre: 2 }),
    E('buzz-face', 'Fuzz Redondo', ['distortion'], 'dist', [P('drive', 'Fuzz', 0, 100, 65, 1, '%'), P('tone', 'Tone', 800, 10000, 3400, 50, ' Hz'), P('mix', 'Mix', 0, 100, 100, 1, '%'), P('level', 'Level', -18, 18, 0, 0.1, ' dB')], { curve: 'fuzz' }),
    E('delta-driver', 'Drive Cortante', ['distortion'], 'dist', [P('drive', 'Drive', 0, 100, 55, 1, '%'), P('tone', 'Tone', 800, 12000, 6100, 50, ' Hz'), P('mix', 'Mix', 0, 100, 100, 1, '%'), P('level', 'Level', -18, 18, 0, 0.1, ' dB')], { curve: 'hard', pre: 3 }),
    E('distortion-plus', 'Distorção Extrema', ['distortion'], 'dist', [P('drive', 'Drive', 0, 100, 70, 1, '%'), P('tone', 'Tone', 800, 14000, 7000, 50, ' Hz'), P('mix', 'Mix', 0, 100, 100, 1, '%'), P('level', 'Level', -18, 18, -1, 0.1, ' dB')], { curve: 'hard', pre: 5 }),
    E('fuzz-screamer', 'Fuzz Berrante', ['distortion'], 'dist', [P('drive', 'Drive', 0, 100, 55, 1, '%'), P('tone', 'Tone', 800, 12000, 4800, 50, ' Hz'), P('mix', 'Mix', 0, 100, 100, 1, '%'), P('level', 'Level', -18, 18, 0, 0.1, ' dB')], { curve: 'fuzz', midHump: 4 }),
    E('house-of-metal', 'Metal Pesado', ['distortion'], 'dist', [P('drive', 'Drive', 0, 100, 85, 1, '%'), P('tone', 'Tone', 1000, 14000, 8200, 50, ' Hz'), P('mix', 'Mix', 0, 100, 100, 1, '%'), P('level', 'Level', -18, 18, -2, 0.1, ' dB')], { curve: 'hard', pre: 8, scoop: -5 }),
    E('mouse-pro', 'Distorção Afiada', ['distortion'], 'dist', [P('drive', 'Distortion', 0, 100, 60, 1, '%'), P('tone', 'Filter', 800, 16000, 9000, 50, ' Hz'), P('mix', 'Mix', 0, 100, 100, 1, '%'), P('level', 'Volume', -18, 18, 0, 0.1, ' dB')], { curve: 'hard', pre: 4 }),
    E('puff-pie', 'Fuzz Aveludado', ['distortion'], 'dist', [P('drive', 'Fuzz', 0, 100, 60, 1, '%'), P('tone', 'Tone', 800, 10000, 4200, 50, ' Hz'), P('mix', 'Mix', 0, 100, 100, 1, '%'), P('level', 'Level', -18, 18, 1, 0.1, ' dB')], { curve: 'fuzz', pre: 3 }),
    E('valve-screamer', 'Drive de Válvula', ['distortion'], 'dist', [P('drive', 'Drive', 0, 100, 40, 1, '%'), P('tone', 'Tone', 800, 12000, 5600, 50, ' Hz'), P('mix', 'Mix', 0, 100, 100, 1, '%'), P('level', 'Level', -18, 18, 1, 0.1, ' dB')], { curve: 'soft', midHump: 5 }),
    // Saturation
    E('exciter', 'Excitador de Harmônicos', ['saturation'], 'exciter', [P('amount', 'Quantidade', 0, 100, 40, 1, '%'), P('freq', 'Frequência', 2000, 12000, 6500, 50, ' Hz')]),
    E('tape-simulator', 'Simulador de Fita', ['saturation'], 'tape', [P('drive', 'Saturação', 0, 100, 35, 1, '%'), P('wow', 'Wow/Flutter', 0, 100, 18, 1, '%'), P('tone', 'Tone', 3000, 18000, 11000, 50, ' Hz'), P('level', 'Level', -12, 12, 0, 0.1, ' dB')]),
    // Reverb
    E('space-maker', 'Espaço Infinito', ['reverb'], 'reverb', [P('decay', 'Tamanho', 0.5, 10, 4.8, 0.05, ' s'), P('mix', 'Mix', 0, 100, 34, 1, '%'), P('predelay', 'Pré-delay', 0, 200, 40, 1, ' ms'), P('damp', 'Damping', 800, 16000, 6800, 50, ' Hz')], { ir: 'hall' }),
    E('spring-reverb', 'Reverb de Mola', ['reverb'], 'reverb', [P('decay', 'Tamanho', 0.4, 5, 2.4, 0.05, ' s'), P('mix', 'Mix', 0, 100, 30, 1, '%'), P('predelay', 'Pré-delay', 0, 60, 0, 1, ' ms'), P('damp', 'Damping', 800, 14000, 5200, 50, ' Hz')], { ir: 'spring' }),
    E('univerb', 'Reverb Total', ['reverb'], 'reverb', [P('decay', 'Tamanho', 0.4, 8, 3.1, 0.05, ' s'), P('mix', 'Mix', 0, 100, 30, 1, '%'), P('predelay', 'Pré-delay', 0, 150, 18, 1, ' ms'), P('damp', 'Damping', 800, 17000, 9800, 50, ' Hz')], { ir: 'hall', mod: true }),
    // Utility
    E('reverser', 'Reverso', ['utility'], 'reverser', [P('chunk', 'Trecho', 80, 1200, 420, 10, ' ms'), P('mix', 'Mix', 0, 100, 65, 1, '%')]),
    E('stereowise', 'Largura Estéreo', ['utility'], 'stereo', [P('width', 'Largura', 0, 200, 130, 1, '%'), P('bass', 'Graves mono até', 0, 400, 120, 5, ' Hz')]),
    // Legacy
    E('d-delay', 'Delay Clássico', ['legacy'], 'delay', [P('time', 'Tempo', 20, 1500, 300, 1, ' ms'), P('feedback', 'Feedback', 0, 85, 30, 1, '%'), P('mix', 'Mix', 0, 100, 25, 1, '%'), P('damp', 'Damping', 0, 18000, 0, 50, ' Hz')])
  ];
  const BY_ID = {}; EFFECTS.forEach(fx => { BY_ID[fx.id] = fx; });
  // bandas de EQ viram parâmetros g0..gN
  EFFECTS.forEach(fx => {
    if (fx.engine === 'eqbands') fx.params = fx.bands.map((f, i) => P('g' + i, f >= 1000 ? (f / 1000) + ' kHz' : f + ' Hz', -15, 15, 0, 0.5, ' dB'));
  });

  function defaultParams(fx) { const o = {}; fx.params.forEach(p => { o[p.k] = p.def; }); return o; }
  function sanitizeParams(fx, src) {
    const o = defaultParams(fx);
    if (src && typeof src === 'object') for (const p of fx.params) {
      if (p.type === 'select') { if (p.options.some(x => x.v === src[p.k])) o[p.k] = src[p.k]; }
      else if (Number.isFinite(Number(src[p.k]))) o[p.k] = clamp(src[p.k], p.min, p.max);
    }
    return o;
  }
  let uidSeq = 1;
  function makeItem(fxId, params) { const fx = BY_ID[fxId]; if (!fx) return null; return { uid: 'fx' + (uidSeq++) + '_' + fxId, fx: fxId, on: true, params: sanitizeParams(fx, params || defaultParams(fx)) }; }
  function sanitizeRack(r) {
    const out = { bypass: !!(r && r.bypass), items: [] };
    if (r && Array.isArray(r.items)) for (const it of r.items.slice(0, 16)) {
      if (!it || !BY_ID[it.fx]) continue;
      out.items.push({ uid: typeof it.uid === 'string' && it.uid.length < 60 ? it.uid : 'fx' + (uidSeq++) + '_' + it.fx, fx: it.fx, on: it.on !== false, params: sanitizeParams(BY_ID[it.fx], it.params) });
    }
    return out;
  }
  function categoryEffects(catId, favorites) {
    if (catId === 'favorites') return (favorites || []).map(id => BY_ID[id]).filter(Boolean);
    return EFFECTS.filter(fx => fx.cats.includes(catId));
  }
  function entryCount() { // entradas do catálogo (com repetições entre categorias, como no BandLab)
    let n = 0; for (const [id] of CATS) { if (id === 'favorites') continue; n += EFFECTS.filter(fx => fx.cats.includes(id)).length; }
    return n + 1; // + Gain nos Favorites
  }

  // --------------------------------------------------------------------- DSP
  // Cada builder recebe (audio, def, params) e devolve {input, output, nodes, set(k,v)}.
  // Funciona em AudioContext e OfflineAudioContext (só nós padrão + ScriptProcessor).
  function ctxNodes(audio) {
    const nodes = [];
    const mk = (m, ...a) => { const n = audio[m](...a); nodes.push(n); return n; };
    return { nodes, mk };
  }
  function dryWet(audio, mk, mixParam) { // devolve {input, dry, wetIn, out, setMix}
    const input = mk('createGain'), out = mk('createGain'), dry = mk('createGain'), wet = mk('createGain');
    input.connect(dry); dry.connect(out); wet.connect(out);
    const setMix = m => { const w = clamp(m, 0, 100) / 100; wet.gain.value = w; dry.gain.value = 1 - w * 0.55; };
    setMix(mixParam);
    return { input, out, dry, wet, wetIn: wet, setMix };
  }
  function biquad(mk, type, f, q, g) { const n = mk('createBiquadFilter'); n.type = type; n.frequency.value = f; if (q != null) n.Q.value = q; if (g != null) n.gain.value = g; return n; }

  const BUILDERS = {
    gain(audio, def, p) { const { nodes, mk } = ctxNodes(audio); const g = mk('createGain'); g.gain.value = db2lin(p.gain); return { input: g, output: g, nodes, set(k, v) { if (k === 'gain') g.gain.value = db2lin(v); } }; },

    eq3(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const lo = biquad(mk, 'lowshelf', 160, null, p.low), mid = biquad(mk, 'peaking', p.midFreq, 0.9, p.mid), hi = biquad(mk, 'highshelf', 3600, null, p.high);
      lo.connect(mid); mid.connect(hi);
      return { input: lo, output: hi, nodes, set(k, v) { if (k === 'low') lo.gain.value = v; if (k === 'mid') mid.gain.value = v; if (k === 'high') hi.gain.value = v; if (k === 'midFreq') mid.frequency.value = v; } };
    },

    eqbands(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio); const filters = []; let prev = null, first = null;
      def.bands.forEach((f, i) => { const n = biquad(mk, i === 0 ? 'lowshelf' : i === def.bands.length - 1 ? 'highshelf' : 'peaking', f, 1, p['g' + i] || 0); if (prev) prev.connect(n); else first = n; prev = n; filters.push(n); });
      return { input: first, output: prev, nodes, set(k, v) { const i = Number(k.slice(1)); if (filters[i]) filters[i].gain.value = v; } };
    },

    multifilter(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const hp = biquad(mk, 'highpass', p.hp, 0.7), pk = biquad(mk, 'peaking', p.peakFreq, p.peakQ, p.peakGain), lp = biquad(mk, 'lowpass', p.lp, 0.7);
      hp.connect(pk); pk.connect(lp);
      return { input: hp, output: lp, nodes, set(k, v) { if (k === 'hp') hp.frequency.value = v; if (k === 'lp') lp.frequency.value = v; if (k === 'peakFreq') pk.frequency.value = v; if (k === 'peakGain') pk.gain.value = v; if (k === 'peakQ') pk.Q.value = v; } };
    },

    comp(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const pre = mk('createGain'); if (def.opto) { const s = mk('createWaveShaper'); s.curve = curveSoft(1.15); pre.connect(s); s.connect ? null : 0; var midNode = s; }
      const c = mk('createDynamicsCompressor'), mkup = mk('createGain');
      const apply = () => { c.threshold.value = p.th; c.ratio.value = p.ratio; c.knee.value = p.knee; c.attack.value = p.attack / 1000; c.release.value = p.release / 1000; mkup.gain.value = db2lin(p.makeup); };
      apply();
      (midNode || pre).connect(c); c.connect(mkup);
      return { input: pre, output: mkup, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    compander(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const c = mk('createDynamicsCompressor'); c.threshold.value = p.th; c.ratio.value = p.ratio; c.knee.value = 10; c.attack.value = 0.012; c.release.value = 0.22;
      const gate = mk('createWaveShaper'); const setGate = () => { gate.curve = curveGate(db2lin(p.gate), db2lin(-42)); }; setGate();
      const mkup = mk('createGain'); mkup.gain.value = db2lin(p.makeup);
      c.connect(gate); gate.connect(mkup);
      return { input: c, output: mkup, nodes, set(k, v) { p[k] = v; c.threshold.value = p.th; c.ratio.value = p.ratio; mkup.gain.value = db2lin(p.makeup); setGate(); } };
    },

    multiband(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const input = mk('createGain'), out = mk('createGain');
      const mkup = mk('createGain'); mkup.connect(out);
      const bands = [
        { f: 250, key: 'low' }, { f: 250, key: 'mid', hi: 4000 }, { key: 'high', f: 4000 }
      ];
      const comps = [], gains = {};
      bands.forEach((b, i) => {
        let node = input;
        if (i === 0) { node = biquad(mk, 'lowpass', b.f, 0.7); input.connect(node); }
        if (i === 1) { const hp = biquad(mk, 'highpass', b.f, 0.7), lp = biquad(mk, 'lowpass', b.hi, 0.7); input.connect(hp); hp.connect(lp); node = lp; }
        if (i === 2) { node = biquad(mk, 'highpass', b.f, 0.7); input.connect(node); }
        const c = mk('createDynamicsCompressor'); const g = mk('createGain');
        node.connect(c); c.connect(g); g.connect(mkup); comps.push(c); gains[b.key] = g;
      });
      const apply = () => { comps.forEach(c => { c.threshold.value = p.th; c.ratio.value = p.ratio; c.knee.value = 12; c.attack.value = p.attack / 1000; c.release.value = p.release / 1000; }); gains.low.gain.value = db2lin(p.low); gains.mid.gain.value = db2lin(p.mid); gains.high.gain.value = db2lin(p.high); mkup.gain.value = db2lin(p.makeup); };
      apply();
      return { input, output: out, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    limiter(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const input = mk('createGain'), drv = mk('createGain'); let head = drv;
      input.connect(drv);
      if (def.vintage) { const s = mk('createWaveShaper'); s.curve = curveSoft(1.3); drv.connect(s); head = s; }
      if (def.fet) { const s = mk('createWaveShaper'); s.curve = curveSoft(1.8); drv.connect(s); head = s; }
      const c = mk('createDynamicsCompressor'); c.knee.value = def.vintage ? 6 : 0; c.ratio.value = 20; c.attack.value = def.fet ? 0.0002 : 0.001;
      const ceil = mk('createGain');
      head.connect(c); c.connect(ceil);
      const apply = () => { c.threshold.value = p.ceiling - 1; c.release.value = p.release / 1000; drv.gain.value = db2lin(p.drive); ceil.gain.value = db2lin(p.ceiling) / db2lin(p.ceiling - 1) * 0.99; };
      apply();
      return { input, output: ceil, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    gate(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const g = mk('createWaveShaper'); const apply = () => { g.curve = curveGate(db2lin(p.th), db2lin(p.floor)); }; apply();
      return { input: g, output: g, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    deesser(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      // de-esser dinâmico simplificado: banda da sibilância passa por compressor
      // e é SUBTRAÍDA do sinal (ducking de banda em tempo real, sem worklet).
      const input = mk('createGain'), out = mk('createGain');
      const dry = mk('createGain'); input.connect(dry); dry.connect(out);
      const bp = biquad(mk, 'bandpass', p.freq, 0.9), comp = mk('createDynamicsCompressor'), inv = mk('createGain');
      comp.threshold.value = -30; comp.ratio.value = 8; comp.knee.value = 6; comp.attack.value = 0.001; comp.release.value = 0.06;
      inv.gain.value = -0.9;
      input.connect(bp); bp.connect(comp); comp.connect(inv); inv.connect(out);
      const shelf = biquad(mk, 'peaking', p.freq, p.q, 0); dry.disconnect(); input.disconnect(shelf);
      input.connect(shelf); shelf.connect(out);
      const apply = () => { bp.frequency.value = p.freq; shelf.frequency.value = p.freq; shelf.Q.value = p.q; shelf.gain.value = -p.amount * 0.35; };
      apply();
      return { input, output: out, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    notch(audio, def, p) { // Feedback Killer: banco de notches estreitos
      const { nodes, mk } = ctxNodes(audio);
      const freqs = [1250, 2500, 4000, 6300, 9000, 12500]; const filters = []; let prev = null, first = null;
      freqs.forEach(f => { const n = biquad(mk, 'peaking', f, 14, 0); if (prev) prev.connect(n); else first = n; prev = n; filters.push(n); });
      const apply = () => filters.forEach((n, i) => { n.frequency.value = freqs[i] * p.shift; n.gain.value = -p.depth; });
      apply();
      return { input: first, output: prev, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    delay(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const dw = dryWet(audio, mk, p.mix);
      const d = mk('createDelay', 2.5), fb = mk('createGain'); fb.gain.value = p.feedback / 100;
      let loopNode = d;
      if (p.damp > 0 || def.id === 'filter-echo-plus') { const lp = biquad(mk, 'lowpass', Math.max(400, p.damp || 3200), 0.5); d.connect(lp); lp.connect(fb); loopNode = lp; }
      else d.connect(fb);
      fb.connect(d);
      dw.input.connect(d); d.connect(dw.wet);
      const apply = () => { d.delayTime.value = p.time / 1000; fb.gain.value = p.feedback / 100; dw.setMix(p.mix); };
      apply();
      return { input: dw.input, output: dw.out, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    pingpong(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const dw = dryWet(audio, mk, p.mix);
      const dL = mk('createDelay', 2), dR = mk('createDelay', 2), fbL = mk('createGain'), fbR = mk('createGain');
      const panL = audio.createStereoPanner ? mk('createStereoPanner') : mk('createGain');
      const panR = audio.createStereoPanner ? mk('createStereoPanner') : mk('createGain');
      if (panL.pan) { panL.pan.value = -0.8; panR.pan.value = 0.8; }
      dw.input.connect(dL); dL.connect(panL); panL.connect(dw.wet);
      dL.connect(fbR); fbR.connect(dR); dR.connect(panR); panR.connect(dw.wet); dR.connect(fbL); fbL.connect(dL);
      const apply = () => { dL.delayTime.value = p.time / 1000; dR.delayTime.value = p.time / 1000 * 0.75; fbL.gain.value = fbR.gain.value = p.feedback / 100; dw.setMix(p.mix); };
      apply();
      return { input: dw.input, output: dw.out, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    reverb(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const dw = dryWet(audio, mk, p.mix);
      const pre = mk('createDelay', 0.5), dampF = biquad(mk, 'lowpass', p.damp, 0.5), conv = mk('createConvolver');
      let convOut = conv;
      dw.input.connect(pre); pre.connect(dampF); dampF.connect(conv);
      if (def.shimmer) { // brilho: retorno com delay curto + highpass (aproxima o shimmer com oitava)
        const shimD = mk('createDelay', 0.2); shimD.delayTime.value = 0.031;
        const hp = biquad(mk, 'highpass', 2400, 0.7); const sg = mk('createGain'); sg.gain.value = 0.35;
        conv.connect(shimD); shimD.connect(hp); hp.connect(sg); sg.connect(dw.wet);
      }
      if (def.mod) { const ch = mk('createDelay', 0.05); ch.delayTime.value = 0.012; const lfo = mk('createOscillator'); lfo.frequency.value = 0.35; const lg = mk('createGain'); lg.gain.value = 0.004; lfo.connect(lg); lg.connect(ch.delayTime); lfo.start(); conv.connect(ch); convOut = ch; }
      convOut.connect(dw.wet);
      const apply = () => { conv.buffer = makeIR(audio, def.ir || 'hall', p.decay); pre.delayTime.value = p.predelay / 1000; dampF.frequency.value = p.damp; dw.setMix(p.mix); };
      apply();
      return { input: dw.input, output: dw.out, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    chorus(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const dw = dryWet(audio, mk, p.mix);
      const taps = def.taps || 2, delays = [];
      for (let i = 0; i < taps; i++) {
        const d = mk('createDelay', 0.1); d.delayTime.value = 0.016 + i * 0.005;
        const lfo = mk('createOscillator'); lfo.type = 'sine'; lfo.frequency.value = p.rate * (1 + i * 0.13);
        const lg = mk('createGain'); lg.gain.value = p.depth / 1000 * 0.6;
        lfo.connect(lg); lg.connect(d.delayTime); lfo.start();
        let tapOut = d;
        if (def.stereo && audio.createStereoPanner) { const pan = mk('createStereoPanner'); pan.pan.value = taps === 1 ? 0 : (i / (taps - 1)) * 1.6 - 0.8; d.connect(pan); tapOut = pan; }
        dw.input.connect(d); tapOut.connect(dw.wet);
        if (p.feedback > 0 || true) { const fb = mk('createGain'); fb.gain.value = p.feedback / 100; d.connect(fb); fb.connect(d); delays.push({ d, lfo, lg, fb }); }
        else delays.push({ d, lfo, lg });
      }
      const apply = () => { delays.forEach((t, i) => { t.lfo.frequency.value = p.rate * (1 + i * 0.13); t.lg.gain.value = (def.vibrato ? p.depth : p.depth * 0.6) / 1000; if (t.fb) t.fb.gain.value = p.feedback / 100; }); dw.setMix(def.vibrato ? Math.max(p.mix, 85) : p.mix); };
      apply();
      return { input: dw.input, output: dw.out, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    phaser(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const dw = dryWet(audio, mk, p.mix);
      const stages = []; const N = (def.stages || 2) * 2; let prev = dw.input, first = null;
      const fb = mk('createGain'); fb.gain.value = p.feedback / 100 * 0.7;
      for (let i = 0; i < N; i++) { const ap = biquad(mk, 'allpass', 400 * Math.pow(2.2, i), 1.2); prev.connect(ap); prev = ap; stages.push(ap); if (!first) first = ap; }
      prev.connect(dw.wet); prev.connect(fb); fb.connect(first);
      const lfo = mk('createOscillator'); lfo.type = 'sine'; lfo.frequency.value = p.rate;
      const lg = mk('createGain'); lfo.connect(lg); stages.forEach(ap => lg.connect(ap.frequency)); lfo.start();
      const apply = () => { lfo.frequency.value = p.rate; lg.gain.value = 300 * (p.depth / 100) * 3; stages.forEach((ap, i) => { ap.frequency.value = (300 + i * 260) * (0.6 + p.depth / 130); }); fb.gain.value = p.feedback / 100 * 0.7; dw.setMix(p.mix); };
      apply();
      return { input: dw.input, output: dw.out, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    tremolo(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const g = mk('createGain'); const lfo = mk('createOscillator'); lfo.type = 'sine';
      const lg = mk('createGain'); lfo.connect(lg); lg.connect(g.gain); lfo.start();
      const apply = () => { lfo.frequency.value = p.rate; const d = p.depth / 100; g.gain.value = 1 - d * 0.5; lg.gain.value = d * 0.5; };
      apply();
      return { input: g, output: g, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    autopan(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const input = mk('createGain');
      if (!audio.createStereoPanner) return { input, output: input, nodes, set() {} };
      const pan = mk('createStereoPanner'); const lfo = mk('createOscillator'); lfo.type = 'sine';
      const lg = mk('createGain'); lfo.connect(lg); lg.connect(pan.pan); lfo.start();
      input.connect(pan);
      const apply = () => { lfo.frequency.value = p.rate; lg.gain.value = p.depth / 100; };
      apply();
      return { input, output: pan, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    autofilter(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const f = biquad(mk, def.ftype || 'lowpass', p.base, p.q);
      const lfo = mk('createOscillator'); lfo.type = 'sine'; const lg = mk('createGain');
      lfo.connect(lg); lg.connect(f.frequency); lfo.start();
      const apply = () => { lfo.frequency.value = p.rate; f.frequency.value = p.base; f.Q.value = p.q; lg.gain.value = p.base * (p.depth / 100) * 1.6; };
      apply();
      return { input: f, output: f, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    doubler(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const dw = dryWet(audio, mk, p.mix);
      [-1, 1].forEach(side => {
        const d = mk('createDelay', 0.1); d.delayTime.value = p.delay / 1000 * (side < 0 ? 0.92 : 1.08);
        const lfo = mk('createOscillator'); lfo.frequency.value = 0.4 + (side > 0 ? 0.13 : 0);
        const lg = mk('createGain'); lg.gain.value = p.detune / 100 * 0.0012; lfo.connect(lg); lg.connect(d.delayTime); lfo.start();
        let out = d;
        if (audio.createStereoPanner) { const pan = mk('createStereoPanner'); pan.pan.value = side * 0.75; d.connect(pan); out = pan; }
        dw.input.connect(d); out.connect(dw.wet);
        d._aps = { lfo, lg };
      });
      const apply = () => { dw.setMix(p.mix); };
      apply();
      return { input: dw.input, output: dw.out, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    dist(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const dw = dryWet(audio, mk, p.mix);
      const pre = mk('createGain'); const sh = mk('createWaveShaper'); sh.oversample = '2x';
      const tone = biquad(mk, 'lowpass', p.tone, 0.5); const lvl = mk('createGain');
      let head = pre;
      if (def.midHump) { const mh = biquad(mk, 'peaking', 800, 0.8, def.midHump); pre.connect(mh); head = mh; }
      if (def.scoop) { const sc = biquad(mk, 'peaking', 480, 0.7, def.scoop); head.connect(sc); head = sc; }
      head.connect(sh); sh.connect(tone); tone.connect(lvl); lvl.connect(dw.wet); dw.input.connect(pre);
      const apply = () => { const k = 1 + (p.drive / 100) * (def.pre || 2) * 8; sh.curve = distCurve(def.curve || 'soft', k); pre.gain.value = 1 + p.drive / 100 * (def.pre || 2); tone.frequency.value = p.tone; lvl.gain.value = db2lin(p.level); dw.setMix(p.mix); };
      apply();
      return { input: dw.input, output: dw.out, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    bitcrush(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const dw = dryWet(audio, mk, p.mix);
      const pre = mk('createGain'); const sh = mk('createWaveShaper'); const lp = biquad(mk, 'lowpass', p.alias, 0.5);
      dw.input.connect(pre); pre.connect(sh); sh.connect(lp); lp.connect(dw.wet);
      const apply = () => { sh.curve = curveBits(p.bits); lp.frequency.value = p.alias; pre.gain.value = db2lin(p.drive); dw.setMix(p.mix); };
      apply();
      return { input: dw.input, output: dw.out, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    shaper(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const dw = dryWet(audio, mk, p.mix);
      const c = mk('createDynamicsCompressor'); c.threshold.value = -16; c.ratio.value = 3; c.knee.value = 4;
      const sh = mk('createWaveShaper'); sh.oversample = '2x';
      dw.input.connect(c); c.connect(sh); sh.connect(dw.wet);
      const apply = () => { c.attack.value = 0.001 + (1 - p.attack / 100) * 0.03; c.release.value = 0.08; sh.curve = curveSoft(1 + p.shape / 100 * 3); dw.setMix(p.mix); };
      apply();
      return { input: dw.input, output: dw.out, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    exciter(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const input = mk('createGain'), out = mk('createGain'); input.connect(out);
      const hp = biquad(mk, 'highpass', p.freq, 0.7); const sh = mk('createWaveShaper'); sh.curve = curveSoft(2.2);
      const g = mk('createGain'); input.connect(hp); hp.connect(sh); sh.connect(g); g.connect(out);
      const apply = () => { hp.frequency.value = p.freq; g.gain.value = p.amount / 100 * 0.8; };
      apply();
      return { input, output: out, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    tape(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const input = mk('createGain');
      const d = mk('createDelay', 0.05); d.delayTime.value = 0.004;
      const lfo = mk('createOscillator'); lfo.frequency.value = 0.7; const lg = mk('createGain');
      lfo.connect(lg); lg.connect(d.delayTime); lfo.start();
      const sh = mk('createWaveShaper'); sh.oversample = '2x';
      const lp = biquad(mk, 'lowpass', p.tone, 0.5); const lvl = mk('createGain');
      input.connect(d); d.connect(sh); sh.connect(lp); lp.connect(lvl);
      const apply = () => { sh.curve = curveSoft(1 + p.drive / 100 * 2.4); lg.gain.value = p.wow / 100 * 0.0022; lp.frequency.value = p.tone; lvl.gain.value = db2lin(p.level); };
      apply();
      return { input, output: lvl, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    enhancer(audio, def, p) { // Vocal Enhancer: HP + corpo + clareza + ar + compressão leve
      const { nodes, mk } = ctxNodes(audio);
      const hp = biquad(mk, 'highpass', 75, 0.7);
      const body = biquad(mk, 'lowshelf', 220, null, p.body), clar = biquad(mk, 'peaking', 4800, 0.8, p.clarity), air = biquad(mk, 'highshelf', 10500, null, p.air);
      const c = mk('createDynamicsCompressor'); c.threshold.value = -20; c.ratio.value = 2; c.knee.value = 18; c.attack.value = 0.012; c.release.value = 0.16;
      hp.connect(body); body.connect(clar); clar.connect(air); air.connect(c);
      const apply = () => { const a = p.amount / 100; body.gain.value = p.body * a; clar.gain.value = p.clarity * a; air.gain.value = p.air * a; };
      apply();
      return { input: hp, output: c, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    amp(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const pre = mk('createGain'); const sh1 = mk('createWaveShaper'); sh1.oversample = '4x';
      const lo = biquad(mk, 'lowshelf', 140, null, p.bass), mid = biquad(mk, 'peaking', 750, 0.7, p.mid), hi = biquad(mk, 'highshelf', 3200, null, p.treble), pres = biquad(mk, 'peaking', 4200, 1, p.presence);
      const sh2 = mk('createWaveShaper'); sh2.oversample = '2x';
      const cabConv = mk('createConvolver'); cabConv.buffer = makeIR(audio, 'cab', def.pro ? 0.055 : 0.045);
      const cabDry = mk('createGain'), cabWet = mk('createGain'), master = mk('createGain');
      pre.connect(sh1); sh1.connect(lo); lo.connect(mid); mid.connect(hi); hi.connect(pres); pres.connect(sh2);
      sh2.connect(cabDry); sh2.connect(cabConv); cabConv.connect(cabWet); cabDry.connect(master); cabWet.connect(master);
      const apply = () => { pre.gain.value = 1 + p.drive / 100 * 6; sh1.curve = curveSoft(1 + p.drive / 100 * 5); sh2.curve = curveSoft(1 + p.drive / 100 * 1.6); lo.gain.value = p.bass; mid.gain.value = p.mid; hi.gain.value = p.treble; pres.gain.value = p.presence; master.gain.value = db2lin(p.master); const w = p.cab / 100; cabWet.gain.value = w; cabDry.gain.value = 1 - w * 0.7; };
      apply();
      return { input: pre, output: master, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    cab(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const dw = dryWet(audio, mk, p.mix);
      const conv = mk('createConvolver'); conv.buffer = makeIR(audio, 'cab', def.pro ? 0.06 : 0.045);
      const tilt = biquad(mk, 'peaking', 3000, 0.6, 0);
      dw.input.connect(conv); conv.connect(tilt); tilt.connect(dw.wet);
      let roomConv = null;
      if (def.pro) { roomConv = mk('createConvolver'); roomConv.buffer = makeIR(audio, 'hall', 0.7); const rg = mk('createGain'); rg.gain.value = (p.room || 0) / 100 * 0.4; tilt.connect(roomConv); roomConv.connect(rg); rg.connect(dw.wet); roomConv._g = rg; }
      const apply = () => { tilt.frequency.value = 1800 + p.mic / 100 * 3600; tilt.gain.value = (p.mic - 50) / 50 * 3; dw.setMix(p.mix); if (roomConv) roomConv._g.gain.value = (p.room || 0) / 100 * 0.4; };
      apply();
      return { input: dw.input, output: dw.out, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    pitch(audio, def, p) { return buildPitchVoice(audio, mk2(audio), p.semi, p.mix, p.dry); },
    multishift(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const input = mk('createGain'), out = mk('createGain');
      const dry = mk('createGain'); dry.gain.value = p.dry / 100; input.connect(dry); dry.connect(out);
      const v1 = buildPitchVoice(audio, mk, p.semi1, 100, 0); input.connect(v1.input); const g1 = mk('createGain'); g1.gain.value = p.gain1 / 100; v1.output.connect(g1); g1.connect(out); nodes.push(...v1.nodes);
      const v2 = buildPitchVoice(audio, mk, p.semi2, 100, 0); input.connect(v2.input); const g2 = mk('createGain'); g2.gain.value = p.gain2 / 100; v2.output.connect(g2); g2.connect(out); nodes.push(...v2.nodes);
      return { input, output: out, nodes, set(k, v) { p[k] = v; if (k === 'semi1') v1.setSemi(v); if (k === 'semi2') v2.setSemi(v); if (k === 'gain1') g1.gain.value = v / 100; if (k === 'gain2') g2.gain.value = v / 100; if (k === 'dry') dry.gain.value = v / 100; } };
    },

    gater(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const g = mk('createGain'); const lfo = mk('createOscillator'); lfo.type = p.shape === 'sine' ? 'sine' : 'square';
      const sh = mk('createWaveShaper'); const lg = mk('createGain');
      lfo.connect(sh); sh.connect(lg); lg.connect(g.gain); lfo.start();
      const apply = () => { lfo.frequency.value = p.rate; lfo.type = p.shape === 'sine' ? 'sine' : 'square'; const d = p.depth / 100; g.gain.value = 1 - d * 0.5; lg.gain.value = d * 0.5; sh.curve = p.shape === 'pulse' ? curvePulse() : null; };
      apply();
      return { input: g, output: g, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    reverser(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const dw = dryWet(audio, mk, p.mix);
      const node = reverseNode(audio, Math.round(audio.sampleRate * p.chunk / 1000));
      nodes.push(node);
      dw.input.connect(node); node.connect(dw.wet);
      return { input: dw.input, output: dw.out, nodes, set(k, v) { p[k] = v; if (k === 'mix') dw.setMix(v); if (k === 'chunk' && node._apsSetChunk) node._apsSetChunk(Math.round(audio.sampleRate * v / 1000)); } };
    },

    stereo(audio, def, p) {
      const { nodes, mk } = ctxNodes(audio);
      const input = mk('createGain'), out = mk('createGain');
      if (!audio.createChannelSplitter) { input.connect(out); return { input, output: out, nodes, set() {} }; }
      const split = mk('createChannelSplitter', 2), merge = mk('createChannelMerger', 2);
      const mid = mk('createGain'), side = mk('createGain');
      const l2m = mk('createGain'), r2m = mk('createGain'), l2s = mk('createGain'), r2s = mk('createGain');
      l2m.gain.value = r2m.gain.value = 0.5; l2s.gain.value = 0.5; r2s.gain.value = -0.5;
      const m2l = mk('createGain'), s2l = mk('createGain'), m2r = mk('createGain'), s2r = mk('createGain');
      s2r.gain.value = -1;
      // graves em mono: side passa por highpass
      const sideHp = biquad(mk, 'highpass', p.bass, 0.5);
      input.connect(split);
      split.connect(l2m, 0); split.connect(r2m, 1); split.connect(l2s, 0); split.connect(r2s, 1);
      l2m.connect(mid); r2m.connect(mid); l2s.connect(sideHp); r2s.connect(sideHp); sideHp.connect(side);
      mid.connect(m2l); side.connect(s2l); m2l.connect(merge, 0, 0); s2l.connect(merge, 0, 0);
      mid.connect(m2r); side.connect(s2r); m2r.connect(merge, 0, 1); s2r.connect(merge, 0, 1);
      merge.connect(out);
      const apply = () => { const w = p.width / 100; s2l.gain.value = w; s2r.gain.value = -w; sideHp.frequency.value = Math.max(0, p.bass); };
      apply();
      return { input, output: out, nodes, set(k, v) { p[k] = v; apply(); } };
    },

    oneknob(audio, def, p) { return buildOneKnob(audio, def.knob, p); }
  };
  function mk2(audio) { const arr = []; const f = (m, ...a) => { const n = audio[m](...a); arr.push(n); return n; }; f._nodes = arr; return f; }
  function curvePulse() { const n = 256, c = new Float32Array(n); for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; c[i] = x > 0.35 ? 1 : x < -0.35 ? -1 : x * 0.4; } return c; }

  // Pitch shift granular por linha de delay (2 taps com crossfade senoidal via curvas)
  function buildPitchVoice(audio, mk, semi, mixPct, dryPct) {
    const nodes = mk._nodes || [];
    const input = mk('createGain'), out = mk('createGain');
    const dry = mk('createGain'); dry.gain.value = (dryPct || 0) / 100; input.connect(dry); dry.connect(out);
    const W = 0.046; // janela granular (s)
    const taps = [];
    for (let i = 0; i < 2; i++) {
      const d = mk('createDelay', 0.2); d.delayTime.value = W / 2;
      const g = mk('createGain'); g.gain.value = 0;
      input.connect(d); d.connect(g); g.connect(out); taps.push({ d, g });
    }
    const osc = mk('createOscillator'); osc.type = 'sawtooth';
    // curvas: fase p em [0,1]; tap i usa fase deslocada de i/2
    const N = 1024, curveDelay = [], curveGain = [];
    for (let i = 0; i < 2; i++) {
      const cd = new Float32Array(N), cg = new Float32Array(N);
      for (let j = 0; j < N; j++) { const x = j / (N - 1) * 2 - 1; let ph = (x + 1) / 2 + i * 0.5; ph = ph - Math.floor(ph); cd[j] = ph * 2 - 1; cg[j] = Math.sin(Math.PI * ph); }
      curveDelay.push(cd); curveGain.push(cg);
    }
    const shapersD = taps.map((t, i) => { const s = mk('createWaveShaper'); s.curve = curveDelay[i]; const sc = mk('createGain'); sc.gain.value = W / 2; osc.connect(s); s.connect(sc); sc.connect(t.d.delayTime); return s; });
    const shapersG = taps.map((t, i) => { const s = mk('createWaveShaper'); s.curve = curveGain[i]; const sc = mk('createGain'); sc.gain.value = 0.5; osc.connect(s); s.connect(sc); sc.connect(t.g.gain); return s; });
    const wet = mk('createGain'); wet.gain.value = mixPct / 100;
    // redireciona taps -> wet -> out
    taps.forEach(t => { t.g.disconnect(); t.g.connect(wet); }); wet.connect(out);
    let curSemi = semi;
    const apply = () => {
      const r = Math.pow(2, curSemi / 12);
      if (Math.abs(r - 1) < 0.001) { osc.frequency.value = 0.0001; taps.forEach(t => { t.g.gain.value = 0; }); wet.gain.value = 0; dry.gain.value = Math.max(dry.gain.value, (dryPct || 0) / 100); return; }
      wet.gain.value = mixPct / 100;
      const v = r > 1 ? (1 - 1 / r) : (1 / r - 1); // taxa de varredura da janela
      osc.frequency.value = clamp(v / W, 0.1, 60);
      taps.forEach((t, i) => { t.g.gain.value = 0; });
    };
    try { osc.start(); } catch (e) {}
    apply();
    return { input, output: out, nodes, setSemi(v) { curSemi = v; apply(); }, set(k, v) { if (k === 'semi') { curSemi = v; apply(); } if (k === 'mix') wet.gain.value = v / 100; if (k === 'dry') dry.gain.value = v / 100; } };
  }

  // Reverser por trechos (ScriptProcessor: grava um trecho e toca invertido)
  function reverseNode(audio, chunkSamples) {
    const node = audio.createScriptProcessor ? audio.createScriptProcessor(4096, 2, 2) : audio.createGain();
    if (!node.onaudioprocess && !audio.createScriptProcessor) return node;
    let chunk = Math.max(1024, chunkSamples | 0);
    let bufL = new Float32Array(chunk), bufR = new Float32Array(chunk), playL = new Float32Array(chunk), playR = new Float32Array(chunk), pos = 0;
    node.onaudioprocess = e => {
      const inL = e.inputBuffer.getChannelData(0), inR = e.inputBuffer.numberOfChannels > 1 ? e.inputBuffer.getChannelData(1) : inL;
      const outL = e.outputBuffer.getChannelData(0), outR = e.outputBuffer.numberOfChannels > 1 ? e.outputBuffer.getChannelData(1) : outL;
      for (let i = 0; i < inL.length; i++) {
        bufL[pos] = inL[i]; bufR[pos] = inR[i];
        outL[i] = playL[chunk - 1 - pos]; outR[i] = playR[chunk - 1 - pos];
        pos++;
        if (pos >= chunk) { pos = 0; const tL = playL, tR = playR; playL = bufL; playR = bufR; bufL = tL; bufR = tR; }
      }
    };
    node._apsSetChunk = n => { chunk = Math.max(1024, n | 0); bufL = new Float32Array(chunk); bufR = new Float32Array(chunk); playL = new Float32Array(chunk); playR = new Float32Array(chunk); pos = 0; };
    return node;
  }

  function buildOneKnob(audio, knob, p) {
    const { nodes, mk } = ctxNodes(audio);
    const input = mk('createGain'), out = mk('createGain');
    const parts = {};
    const chain = (...ns) => { let prev = input; ns.forEach(n => { prev.connect(n); prev = n; }); prev.connect(out); return ns; };
    if (knob === 'bright' || knob === 'bass') {
      const f = biquad(mk, knob === 'bright' ? 'highshelf' : 'lowshelf', knob === 'bright' ? 4200 : 150, null, 0);
      const f2 = biquad(mk, 'peaking', knob === 'bright' ? 7500 : 90, 0.8, 0);
      chain(f, f2); parts.f = f; parts.f2 = f2;
    } else if (knob === 'echo') {
      const dw = dryWet(audio, mk, 0); input.connect(dw.input); dw.out.connect(out); nodes.push(...[]);
      const d = mk('createDelay', 1.5); d.delayTime.value = 0.32; const fb = mk('createGain'); fb.gain.value = 0.3;
      dw.input.connect(d); d.connect(fb); fb.connect(d); d.connect(dw.wet); parts.dw = dw; parts.fb = fb;
      parts.setMix = v => dw.setMix(v);
    } else if (knob === 'punch' || knob === 'level') {
      const c = mk('createDynamicsCompressor'); const g = mk('createGain'); chain(c, g); parts.c = c; parts.g = g;
    } else if (knob === 'room') {
      const conv = mk('createConvolver'); conv.buffer = makeIR(audio, 'hall', 0.55);
      const wet = mk('createGain'); const dry = mk('createGain');
      input.connect(dry); dry.connect(out); input.connect(conv); conv.connect(wet); wet.connect(out);
      parts.wet = wet; parts.dry = dry;
    } else { // dirty / toast
      const sh = mk('createWaveShaper'); sh.oversample = '2x'; const lp = biquad(mk, 'lowpass', knob === 'toast' ? 5200 : 8000, 0.5);
      const warm = biquad(mk, 'lowshelf', 200, null, knob === 'toast' ? 2.5 : 0);
      chain(sh, lp, warm); parts.sh = sh;
    }
    const apply = () => {
      const a = p.amount / 100;
      if (knob === 'bright') { parts.f.gain.value = a * 9; parts.f2.gain.value = a * 4; }
      if (knob === 'bass') { parts.f.gain.value = a * 9; parts.f2.gain.value = a * 5; }
      if (knob === 'echo') { parts.setMix(a * 45); parts.fb.gain.value = a * 0.5; }
      if (knob === 'punch') { parts.c.threshold.value = -8 - a * 16; parts.c.ratio.value = 2 + a * 4; parts.c.knee.value = 8; parts.c.attack.value = 0.003; parts.c.release.value = 0.1; parts.g.gain.value = db2lin(a * 5); }
      if (knob === 'level') { parts.c.threshold.value = -10 - a * 20; parts.c.ratio.value = 2 + a * 2; parts.c.knee.value = 20; parts.c.attack.value = 0.04; parts.c.release.value = 0.3; parts.g.gain.value = db2lin(a * 7); }
      if (knob === 'room') { parts.wet.gain.value = a * 0.55; parts.dry.gain.value = 1; }
      if (knob === 'dirty') { parts.sh.curve = curveSoft(1 + a * 5); }
      if (knob === 'toast') { parts.sh.curve = curveSoft(1 + a * 2.6); }
    };
    apply();
    return { input, output: out, nodes, set(k, v) { p[k] = v; apply(); } };
  }

  // Monta a cadeia inteira do rack. Devolve {input, output, handles, dispose}
  function buildChain(audio, rack, opts) {
    opts = opts || {};
    const input = audio.createGain(), output = audio.createGain();
    const allNodes = [input, output], handles = [];
    let prev = input;
    const items = rack && !rack.bypass && Array.isArray(rack.items) ? rack.items : [];
    for (const item of items) {
      if (item.on === false) continue;
      const def = BY_ID[item.fx]; if (!def) continue;
      const builder = BUILDERS[def.engine]; if (!builder) continue;
      try {
        const h = builder(audio, def, { ...item.params });
        h._uid = item.uid; h._fx = item.fx;
        prev.connect(h.input); prev = h.output;
        if (h.nodes) allNodes.push(...h.nodes);
        handles.push(h);
      } catch (e) { /* efeito com problema não derruba a cadeia */ }
    }
    prev.connect(output);
    return {
      input, output, handles, nodes: allNodes,
      setParam(uid, k, v) { const h = handles.find(x => x._uid === uid); if (h && h.set) try { h.set(k, v); } catch (e) {} },
      dispose() { allNodes.forEach(n => { try { n.disconnect(); } catch (e) {} try { if (n.stop) n.stop(); } catch (e) {} }); }
    };
  }

  // ------------------------------------------------------- prompt -> cadeia (local, por regras)
  // Determinístico: palavras-chave em PT-BR viram efeitos do catálogo com parâmetros.
  function norm(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }
  const INTENS = [ // modificadores de intensidade
    { re: /\b(muito|muita|bastante|forte|pesado|pesada|exagerado|exagerada)\b/, f: 1.45 },
    { re: /\b(um pouco|pouco|leve|levemente|suave|suavemente|discreto|discreta|de leve)\b/, f: 0.55 }
  ];
  function intensityNear(text, idx) { // procura modificador perto da posição idx
    let f = 1; for (const m of INTENS) { const mm = text.match(m.re); if (mm && Math.abs(text.indexOf(mm[0]) - idx) < 26) f = m.f; }
    return f;
  }
  // regra: {match: [palavras], fx, params: fn(intensidade)->objeto, label}
  const PROMPT_RULES = [
    { match: ['reverb de sala', 'sala pequena', 'ambiente de sala'], fx: 'room', label: 'reverb de sala (Sala Pequena)', params: f => ({ amount: clamp(35 * f, 5, 100) }) },
    { match: ['reverb', 'ambience', 'ambiencia', 'ambiente', 'eco de sala', 'hall', 'igreja', 'catedral'], fx: 'studio-reverb', label: 'reverb (Reverb de Estúdio)', params: f => ({ decay: clamp(1.8 * f, 0.4, 6), mix: clamp(26 * f, 3, 70) }) },
    { match: ['reverb brilhante', 'brilho no reverb', 'shimmer'], fx: 'shimmer', label: 'reverb cintilante', params: f => ({ mix: clamp(38 * f, 5, 75) }) },
    { match: ['reverb de mola', 'spring', 'mola'], fx: 'spring-reverb', label: 'reverb de mola', params: f => ({ mix: clamp(30 * f, 3, 70) }) },
    { match: ['reverb grande', 'espaco', 'espaço', 'universo'], fx: 'space-maker', label: 'reverb grande (Espaço Infinito)', params: f => ({ mix: clamp(34 * f, 5, 75) }) },
    { match: ['delay', 'eco', 'ecos', 'repeticao', 'repetição', 'repete'], fx: 'd-delay-plus', label: 'delay (Delay Preciso +)', params: f => ({ mix: clamp(26 * f, 3, 65), feedback: clamp(32 * f, 0, 80) }) },
    { match: ['ping pong', 'pingpong', 'eco alternado'], fx: 'ping-pong-delay', label: 'eco alternado', excludes: ['d-delay-plus'], params: f => ({ mix: clamp(30 * f, 3, 65) }) },
    { match: ['delay filtrado', 'eco filtrado'], fx: 'filter-echo-plus', label: 'eco filtrado (Eco Filtrado +)', params: f => ({ mix: clamp(30 * f, 3, 65) }) },
    { match: ['compressor', 'compressao', 'compressão', 'comprime', 'nivelar', 'nivelado'], fx: 'comp-leveller', label: 'compressor (Nivelador)', params: f => ({ th: clamp(-24 - 6 * (f - 1), -42, -8), makeup: clamp(3 * f, 0, 12) }) },
    { match: ['punch', 'impacto', 'ataque forte', 'porrada'], fx: 'comp-punchy', label: 'compressor com punch', params: f => ({ th: clamp(-20 - 5 * (f - 1), -40, -8) }) },
    { match: ['limitador', 'limiter', 'limitar', 'teto'], fx: 'clean-limiter', label: 'limitador (Limitador Transparente)', params: () => ({}) },
    { match: ['gate', 'portao', 'portão', 'cortar ruido', 'tirar ruido de fundo'], fx: 'noise-gate', label: 'noise gate', params: f => ({ th: clamp(-42 + 8 * (f - 1), -65, -15) }) },
    { match: ['deesser', 'sibilancia', 'sibilância', 'chiado do s', 'esses fortes'], fx: 'deesser', label: 'de-esser', params: f => ({ amount: clamp(6 * f, 1, 16) }) },
    { match: ['voz quente', 'quente', 'calor', 'aveludado', 'aveludada'], fx: 'toasty', label: 'calor (Calor Analógico)', params: f => ({ amount: clamp(50 * f, 5, 100) }) },
    { match: ['voz clara', 'clareza', 'definicao', 'definição', 'presenca', 'presença', 'voz na frente'], fx: 'vocal-enhancer', label: 'clareza/presença (Realce de Voz)', params: f => ({ clarity: clamp(4 * f, 0, 11), air: clamp(3 * f, 0, 11), amount: clamp(65 * f, 10, 100) }) },
    { match: ['brilho', 'brilhante', 'cristalino'], fx: 'brighter', label: 'brilho (Mais Brilho)', params: f => ({ amount: clamp(50 * f, 5, 100) }) },
    { match: ['grave', 'graves', 'encorpado', 'encorpada', 'corpo', 'peso'], fx: 'bassy', label: 'graves/corpo (Mais Grave)', params: f => ({ amount: clamp(50 * f, 5, 100) }) },
    { match: ['sujo', 'suja', 'distorcao leve', 'drive leve'], fx: 'dirty', label: 'sujeira/drive (Sujeira Boa)', params: f => ({ amount: clamp(45 * f, 5, 100) }) },
    { match: ['distorcao', 'distorção', 'distortion', 'overdrive', 'drive'], fx: 'bl-driver', label: 'distorção (Drive Macio)', params: f => ({ drive: clamp(45 * f, 3, 100) }) },
    { match: ['fuzz'], fx: 'fuzz-screamer', label: 'fuzz (Fuzz Berrante)', params: f => ({ drive: clamp(55 * f, 5, 100) }) },
    { match: ['metal', 'pesadao', 'pesadão'], fx: 'house-of-metal', label: 'distorção metal (Metal Pesado)', params: f => ({ drive: clamp(85 * f, 10, 100) }) },
    { match: ['chorus', 'coro', 'dobrada', 'dobrado', 'duplicada'], fx: 'st-chorus', label: 'chorus (Chorus Estéreo)', params: f => ({ mix: clamp(42 * f, 5, 80) }) },
    { match: ['dobrar a voz', 'voz dobrada', 'doubler'], fx: 'vocal-doubler', label: 'voz dobrada', params: f => ({ mix: clamp(45 * f, 5, 85) }) },
    { match: ['phaser', 'fase'], fx: 'phase-72', label: 'phaser (Phaser Profundo)', params: f => ({ mix: clamp(50 * f, 5, 85) }) },
    { match: ['tremolo', 'tremulo', 'trêmulo'], fx: 'st-tremolo', label: 'tremolo (Tremolo Estéreo)', params: f => ({ depth: clamp(55 * f, 5, 100) }) },
    { match: ['wah', 'auto wah'], fx: 'auto-wah', label: 'auto wah', params: f => ({ depth: clamp(75 * f, 5, 100) }) },
    { match: ['fita', 'tape', 'vinil', 'vintage', 'analogico', 'analógico', 'antigo'], fx: 'tape-simulator', label: 'fita/vintage (Simulador de Fita)', params: f => ({ drive: clamp(35 * f, 3, 95), wow: clamp(18 * f, 0, 80) }) },
    { match: ['excitacao', 'exciter', 'harmonicos', 'harmônicos'], fx: 'exciter', label: 'exciter', params: f => ({ amount: clamp(40 * f, 3, 95) }) },
    { match: ['amplificador', 'amp', 'ampli', 'guitarra eletrica'], fx: 'guitar-amp', label: 'amplificador (Amplificador de Guitarra)', params: f => ({ drive: clamp(40 * f, 3, 100) }) },
    { match: ['gabinete', 'cab', 'caixa de som simulada'], fx: 'guitar-cab', label: 'gabinete (Gabinete de Guitarra)', params: () => ({}) },
    { match: ['oitava', 'octave', 'octaver'], fx: 'dual-octaver', label: 'oitavas (Oitavador Duplo)', params: f => ({ gain1: clamp(55 * f, 0, 100), gain2: clamp(35 * f, 0, 100) }) },
    { match: ['pitch', 'transpor', 'afinar a voz'], fx: 'pitch-shifter', label: 'pitch shifter', params: () => ({}) },
    { match: ['estereo', 'estéreo', 'largura', 'abrir o som', 'espacial'], fx: 'stereowise', label: 'largura estéreo', params: f => ({ width: clamp(130 * f, 100, 200) }) },
    { match: ['reverso', 'reverse', 'ao contrario', 'ao contrário'], fx: 'reverser', label: 'reverso', params: f => ({ mix: clamp(65 * f, 5, 100) }) },
    { match: ['microfonia', 'feedback', 'apito'], fx: 'feedback-killer', label: 'anti-microfonia', params: f => ({ depth: clamp(12 * f, 2, 24) }) },
    { match: ['eq', 'equalizador', 'equalizacao', 'equalização'], fx: 'eq3-m', label: 'EQ (EQ Paramétrico 3)', params: () => ({}) },
    { match: ['bombeando', 'pumping', 'pumper', 'respirando'], fx: 'pumper', label: 'pumper', params: f => ({ depth: clamp(55 * f, 5, 100) }) },
    { match: ['gater', 'cortando ritmico', 'efeito ritmico'], fx: 'gater', label: 'gater', params: f => ({ depth: clamp(80 * f, 5, 100) }) },
    { match: ['volume', 'mais alto', 'ganhar volume'], fx: 'gain', label: 'ganho', params: f => ({ gain: clamp(4 * f, 0, 20) }) }
  ];
  const ORDER = ['noise-gate', 'feedback-killer', 'deesser', 'eq3-m', 'graphic-eq', 'visual-eq', 'comp-leveller', 'comp-punchy', 'multiband-comp', 'guitar-amp', 'guitar-cab', 'bl-driver', 'toasty', 'dirty', 'tape-simulator', 'vocal-enhancer', 'brighter', 'bassy', 'exciter', 'st-chorus', 'vocal-doubler', 'phase-72', 'st-tremolo', 'auto-wah', 'dual-octaver', 'pitch-shifter', 'd-delay-plus', 'filter-echo-plus', 'ping-pong-delay', 'room', 'studio-reverb', 'shimmer', 'spring-reverb', 'space-maker', 'stereowise', 'reverser', 'clean-limiter', 'gain'];
  function orderOf(fxId) { const i = ORDER.indexOf(fxId); return i < 0 ? 50 : i; }

  function parsePrompt(text) {
    const t = norm(text), raw = [];
    for (const rule of PROMPT_RULES) {
      let best = -1, bestLen = 0;
      for (const kw of rule.match) { const nk = norm(kw), i = t.indexOf(nk); if (i >= 0 && (best < 0 || nk.length > bestLen)) { best = i; bestLen = nk.length; } }
      if (best >= 0) raw.push({ rule, idx: best, len: bestLen, f: intensityNear(t, best) });
    }
    // a palavra-chave mais específica vence: "reverb de sala" suprime o "reverb" genérico no mesmo trecho
    let hits = raw.filter(h => !raw.some(o => o !== h && o.idx <= h.idx && (o.idx + o.len) >= (h.idx + h.len) && o.len > h.len));
    // exclusões explícitas perto do termo (ex.: "delay ping pong" não é "delay" comum)
    hits = hits.filter(h => !hits.some(o => o !== h && o.rule.excludes && o.rule.excludes.includes(h.rule.fx) && Math.abs(o.idx - h.idx) < 26));
    hits.sort((a, b) => a.idx - b.idx);
    hits.sort((a, b) => orderOf(a.rule.fx) - orderOf(b.rule.fx));
    const seen = new Set(), items = [], notes = [];
    for (const h of hits) {
      if (seen.has(h.rule.fx)) continue; seen.add(h.rule.fx);
      const fx = BY_ID[h.rule.fx]; if (!fx) continue;
      items.push(makeItem(fx.id, { ...defaultParams(fx), ...h.rule.params(h.f) }));
      notes.push(h.rule.label + (h.f > 1 ? ' (forte)' : h.f < 1 ? ' (suave)' : ''));
    }
    return { items, notes };
  }
  function generateFromPrompt(text) {
    const { items, notes } = parsePrompt(text);
    return { rack: { bypass: false, items }, notes, empty: items.length === 0 };
  }
  // Refinar: parte da cadeia atual; "mais X" aumenta, "menos/tirar X" reduz ou remove.
  function refineFromPrompt(text, rack) {
    const cur = sanitizeRack(rack || { items: [] });
    const notesOut = [];
    const clauses = String(text || '').split(/\s+e\s+|,/).map(s => s.trim()).filter(Boolean);
    for (const clause of clauses.length ? clauses : [text]) {
      const c = norm(clause);
      const remove = /\b(tirar|tira|remover|remove|sem)\b/.test(c);
      const less = !remove && /\b(menos|diminui|diminuir|reduz|reduzir|abaixa|abaixar)\b/.test(c);
      const more = /\b(mais|aumenta|aumentar|reforca|forte|aumentar)\b/.test(c);
      const { items: wanted } = parsePrompt(clause);
      for (const w of wanted) {
        const i = cur.items.findIndex(x => x.fx === w.fx);
        if (remove) {
          if (i >= 0) { cur.items.splice(i, 1); notesOut.push('removido: ' + BY_ID[w.fx].name); }
          else notesOut.push(BY_ID[w.fx].name + ' não estava na cadeia.');
        } else if (less) {
          if (i >= 0) { scaleItemParams(cur.items[i], 0.55); notesOut.push('reduzido: ' + BY_ID[w.fx].name); }
          else notesOut.push(BY_ID[w.fx].name + ' não estava na cadeia.');
        } else if (i >= 0) {
          scaleItemParams(cur.items[i], more ? 1.35 : 1.15); notesOut.push('reforçado: ' + BY_ID[w.fx].name);
        } else {
          cur.items.push(w); notesOut.push('adicionado: ' + BY_ID[w.fx].name);
        }
      }
    }
    cur.items.sort((a, b) => orderOf(a.fx) - orderOf(b.fx));
    if (cur.items.length > 16) cur.items = cur.items.slice(0, 16);
    return { rack: sanitizeRack(cur), notes: notesOut.length ? notesOut : ['não entendi o ajuste; tente citar o efeito (ex.: "mais reverb", "menos delay", "tira o chorus").'] };
  }
  function scaleItemParams(item, f) {
    const fx = BY_ID[item.fx]; if (!fx) return;
    for (const p of fx.params) {
      if (p.type !== 'range') continue;
      const v = item.params[p.k];
      if (/mix|amount|depth|feedback|width/.test(p.k)) item.params[p.k] = clamp(v * f, p.min, p.max);
      else if (p.k === 'th') item.params[p.k] = clamp(v - 3 * (f - 1) * 3, p.min, p.max);
      else if (p.k === 'drive' || p.k === 'shape') item.params[p.k] = clamp(v * f, p.min, p.max);
    }
    item.params = sanitizeParams(fx, item.params);
  }

  // ---------------------------------------------------------- detector de tom (AutoDetect Key)
  // Autocorrelação por quadros -> histograma de classes de altura -> perfis maior/menor.
  function autocorrFreq(frame, sr) { // devolve {f, conf} ou 0
    let rms = 0; for (let i = 0; i < frame.length; i++) rms += frame[i] * frame[i];
    rms = Math.sqrt(rms / frame.length); if (rms < 0.012) return 0;
    const minP = Math.floor(sr / 1200), maxP = Math.min(frame.length - 2, Math.floor(sr / 55));
    let e0 = 0; for (let i = 0; i < frame.length; i += 2) e0 += frame[i] * frame[i];
    let best = 0, bestCorr = 0;
    for (let lag = minP; lag <= maxP; lag++) {
      let corr = 0; for (let i = 0; i < frame.length - lag; i += 2) corr += frame[i] * frame[i + lag];
      if (corr > bestCorr) { bestCorr = corr; best = lag; }
    }
    if (!best || !e0) return 0;
    const conf = bestCorr / e0;
    if (conf < 0.42) return 0; // quadro sem altura clara (ruído/transição) não vota
    return { f: sr / best, conf };
  }
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  function detectKeyFromSamples(samples, sr) {
    const win = 2048, hop = 4096, hist = new Float64Array(12);
    const frame = new Float32Array(win);
    const maxFrames = 900;
    let frames = 0, firstPc = -1, lastPc = -1;
    for (let start = 0; start + win <= samples.length && frames < maxFrames; start += hop, frames++) {
      for (let i = 0; i < win; i++) frame[i] = samples[start + i];
      const det = autocorrFreq(frame, sr);
      if (det && det.f > 50 && det.f < 1300) {
        const midi = 69 + 12 * Math.log2(det.f / 440);
        const pc = ((Math.round(midi) % 12) + 12) % 12;
        hist[pc] += det.conf;
        if (firstPc < 0) firstPc = pc;
        lastPc = pc;
      }
    }
    let total = 0; for (let i = 0; i < 12; i++) total += hist[i];
    if (total < 8) return null;
    const scores = [];
    for (let root = 0; root < 12; root++) for (const [mode, prof] of [['major', MAJOR_PROFILE], ['minor', MINOR_PROFILE]]) {
      let score = 0; for (let i = 0; i < 12; i++) score += hist[(root + i) % 12] * prof[i];
      scores.push({ root, mode, score: score / total });
    }
    scores.sort((a, b) => b.score - a.score);
    let best = scores[0];
    // desempate tônica: entre candidatos quase empatados (ex.: Dó maior x Mi menor),
    // vence o tom cuja raiz é a última (ou a primeira) nota detectada da melodia.
    const near = scores.filter(s => s.score >= best.score * 0.94);
    const byLast = near.find(s => s.root === lastPc), byFirst = near.find(s => s.root === firstPc);
    if (byLast && byLast !== best) best = byLast; else if (byFirst && byFirst !== best) best = byFirst;
    // confiança: margem sobre a média dos demais
    return { root: best.root, rootName: NOTE_NAMES[best.root], mode: best.mode, scale: best.mode === 'major' ? 'major' : 'minor', confidence: clamp((best.score - 3.2) / 2.4, 0, 1), frames: total };
  }
  function detectKey(buffer) {
    if (!buffer || !buffer.getChannelData) return null;
    const ch0 = buffer.getChannelData(0);
    let samples = ch0;
    if (buffer.numberOfChannels > 1) { const ch1 = buffer.getChannelData(1); samples = new Float32Array(ch0.length); for (let i = 0; i < ch0.length; i++) samples[i] = (ch0[i] + ch1[i]) / 2; }
    const maxLen = Math.min(samples.length, buffer.sampleRate * 90);
    return detectKeyFromSamples(samples.subarray ? samples.subarray(0, maxLen) : samples, buffer.sampleRate);
  }

  // ------------------------------------------------------------------ escalas (AutoPitch usa também)
  const SCALES = {
    chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    major: [0, 2, 4, 5, 7, 9, 11],
    minor: [0, 2, 3, 5, 7, 8, 10],
    majorPent: [0, 2, 4, 7, 9],
    minorPent: [0, 3, 5, 7, 10]
  };
  function quantizeMidi(midi, rootPc, scaleIntervals) {
    const m = Math.round(midi);
    if (!scaleIntervals || scaleIntervals.length >= 12) return m;
    let best = m, bd = 1e9;
    for (let cand = m - 12; cand <= m + 12; cand++) {
      const pc = ((cand % 12) + 12) % 12;
      const rel = ((pc - rootPc) % 12 + 12) % 12;
      if (scaleIntervals.includes(rel)) { const d = Math.abs(cand - midi); if (d < bd) { bd = d; best = cand; } }
    }
    return best;
  }
  function scaleStepMidi(midi, rootPc, scaleIntervals, steps) {
    // sobe/desce N graus da escala a partir da nota quantizada
    let cur = quantizeMidi(midi, rootPc, scaleIntervals);
    const dir = steps >= 0 ? 1 : -1; let left = Math.abs(steps);
    while (left > 0) {
      cur += dir;
      const pc = ((cur % 12) + 12) % 12, rel = ((pc - rootPc) % 12 + 12) % 12;
      if (scaleIntervals.includes(rel)) left--;
      if (cur < 0 || cur > 140) break;
    }
    return cur;
  }

  const api = {
    CATEGORIES: CATS, EFFECTS, BY_ID, clamp, db2lin, makeIR,
    defaultParams, sanitizeParams, sanitizeRack, makeItem, categoryEffects, entryCount,
    buildChain, BUILDERS, generateFromPrompt, refineFromPrompt, parsePrompt,
    detectKey, detectKeyFromSamples, autocorrFreq, NOTE_NAMES, SCALES, quantizeMidi, scaleStepMidi,
    _internals: { curveSoft, curveHard, curveBits, curveGate, distCurve }
  };
  root.APSFxCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
