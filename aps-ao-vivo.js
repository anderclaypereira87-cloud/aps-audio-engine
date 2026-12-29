/* APS Audio Engine · Modo Ao Vivo v1 — instrumentos primeiro (desenho do dono, 29/12/2026).
 * Voz/AutoPitch ao vivo NÃO entra nesta frente: é a próxima etapa.
 *
 * Nada de motor novo: este módulo LIGA o que o APS já tem —
 *  · APSFxCore.buildChain: a MESMA cadeia de efeitos do canal da DAW
 *    (catálogo, parâmetros e som idênticos), agora em tempo real na entrada;
 *  · APSDrumKitMap: os kits próprios do APS (aps-acustico + aps-studio),
 *    com as camadas de velocity e o round-robin da bateria por peça;
 *  · APSLive: microfone sem processamento (mic), detecção de nota (yin),
 *    cromagrama e reconhecimento de acorde (chromaFromAnalyser/matchChord),
 *    transposição de cifra (transposeText) e wake lock — os mesmos motores
 *    da Cifra ao vivo e do Palco.
 *
 * O núcleo (presets, latência, tracker de acorde, pads, rolagem da cifra) é
 * puro e testável em node; a ligação com a página fica no boot() ao final,
 * que só roda no navegador quando a página tem #liveRoot.
 */
(function (root) {
  'use strict';

  /* Peças na ordem dos pads; nomes = os mesmos de aps-drum-pieces.js (NAMES). */
  const PIECES = ['kick', 'snare', 'rim', 'hat', 'open', 'tom1', 'tom2', 'floor', 'ride', 'crash', 'splash'];
  const NAMES = { kick: 'Bumbo', snare: 'Caixa', rim: 'Rimshot', hat: 'Chimbal fechado', open: 'Chimbal aberto', tom1: 'Tom 1', tom2: 'Tom 2', floor: 'Surdo', ride: 'Ride', crash: 'Crash', splash: 'Splash' };
  /* Mesma convenção do separador na DAW (aps-daw-separator.js): Completo =
   * acústico principal + studio completando as peças que faltam. */
  const KIT_IDS = { completo: ['aps-acustico', 'aps-studio'], acustico: ['aps-acustico'], studio: ['aps-studio'] };
  const KIT_NAMES = { completo: 'APS Completo (Acústico + Studio)', acustico: 'APS Acústico', studio: 'APS Studio' };

  /* Presets da cadeia ao vivo. São itens do catálogo APSFxCore (makeItem
   * sanitiza os parâmetros), na ordem em que o som atravessa. O preset de
   * referência é o BAIXO (o dono é contrabaixista): compressor punch para
   * segurar o ataque, EQ de 3 bandas com grave presente e limitador
   * transparente no fim para não estourar a saída ao vivo. */
  const PRESETS = [
    { id: 'baixo', name: '🎸 Baixo APS', items: [
      { fx: 'comp-punchy' },
      { fx: 'eq3-m', params: { low: 3, mid: 1, midFreq: 700, high: 0 } },
      { fx: 'clean-limiter' } ] },
    { id: 'baixo-quente', name: '🔥 Baixo quente', items: [
      { fx: 'dirty', params: { amount: 32 } },
      { fx: 'comp-punchy' },
      { fx: 'eq3-m', params: { low: 2, mid: 0, midFreq: 700, high: -1 } },
      { fx: 'clean-limiter' } ] },
    { id: 'violao', name: '🎶 Violão / guitarra limpa', items: [
      { fx: 'guitar-amp', params: { drive: 12 } },
      { fx: 'eq3-m', params: { low: 1, mid: 0, midFreq: 1200, high: 2 } },
      { fx: 'studio-reverb', params: { mix: 14 } },
      { fx: 'clean-limiter' } ] },
    { id: 'direto', name: '➡ Direto (sem efeitos)', items: [] }
  ];

  /* Monta o rack de um preset usando o makeItem do próprio APSFxCore
   * (parâmetros nascem dos padrões do catálogo, com os ajustes do preset
   * por cima, sanitizados). Preset desconhecido cai no 'baixo'. */
  function buildLiveRack(presetId, Fx) {
    const p = PRESETS.find(x => x.id === presetId) || PRESETS[0];
    const items = [];
    for (const spec of p.items) {
      const it = Fx.makeItem(spec.fx, spec.params || {});
      if (it) items.push(it);
    }
    return { bypass: false, items };
  }

  /* O que o navegador informa de latência NESTE aparelho. baseLatency é o
   * atraso da saída do AudioContext e outputLatency o do dispositivo; a
   * entrada do microfone e o processamento somam mais um tanto que o
   * navegador NÃO expõe — por isso o texto fala em "a partir de", sem
   * prometer latência de palco. */
  function latencyReport(ctx) {
    const base = ctx && typeof ctx.baseLatency === 'number' ? ctx.baseLatency : null;
    const out = ctx && typeof ctx.outputLatency === 'number' ? ctx.outputLatency : null;
    const known = base != null || out != null;
    const totalMs = known ? Math.round(((base || 0) + (out || 0)) * 1000) : null;
    const sr = ctx && ctx.sampleRate ? ctx.sampleRate : null;
    let text;
    if (known) text = 'Neste aparelho, o navegador informa a partir de ~' + totalMs + ' ms de atraso na saída' + (sr ? ' (' + sr + ' Hz)' : '') + '. A entrada do microfone e os efeitos somam mais um pouco, e isso varia de aparelho para aparelho — é latência de navegador, não de pedaleira de palco.';
    else text = 'Este navegador não informa a latência da saída. O atraso existe e varia de aparelho para aparelho — é latência de navegador, não de pedaleira de palco.';
    return { known, baseMs: base != null ? Math.round(base * 1000) : null, outputMs: out != null ? Math.round(out * 1000) : null, totalMs, sampleRate: sr, text };
  }

  /* Curva de ganho por velocity — a MESMA do render da bateria por peça
   * (aps-drum-kit-map.js v1.1: expoente 1,15 no bumbo, 1,6 nas demais). */
  function velocityGain(piece, velocity) {
    const raw = velocity == null || isNaN(velocity) ? 96 : velocity;
    const vel = Math.max(1, Math.min(127, Math.round(raw)));
    return Math.pow(vel / 127, piece === 'kick' ? 1.15 : 1.6);
  }

  /* Pads a partir do mapa do kit: só as peças que têm sample no kit
   * escolhido, na ordem fixa de PIECES. */
  function padList(map) {
    const out = [];
    for (const piece of PIECES) if (map && map[piece] && map[piece].files && map[piece].files.length) out.push({ piece, name: NAMES[piece] || piece });
    return out;
  }

  /* Tracker de acorde estável — a mesma ideia da Cifra ao vivo: um acorde
   * só "entra" depois de `need` leituras iguais seguidas; some depois de
   * `clearAfter` leituras sem acorde claro. Trabalha com {root, q}. */
  function createChordTracker(opts) {
    const need = (opts && opts.need) || 3, clearAfter = (opts && opts.clearAfter) || 8;
    let cand = null, cn = 0, cur = null, miss = 0;
    const key = m => m ? m.root + '|' + m.q : '';
    return {
      push(m) {
        if (m) {
          miss = 0;
          if (key(m) === key(cand)) cn++; else { cand = m; cn = 1; }
          if (cn >= need) cur = cand;
        } else {
          cand = null; cn = 0;
          if (++miss >= clearAfter) cur = null;
        }
        return cur;
      },
      current() { return cur; }
    };
  }

  /* Rolagem da cifra para tocar junto — a mesma conta do Modo Palco:
   * cada linha da cifra dura `barsPerLine` compassos de 4 tempos. */
  function chartSecondsPerLine(bpm, barsPerLine) {
    if (!+bpm) return 0;
    const b = Math.max(40, Math.min(220, +bpm));
    return (Math.max(1, barsPerLine || 4)) * 4 * 60 / b;
  }
  function chartProgress(elapsedSec, bpm, barsPerLine, totalLines) {
    const spl = chartSecondsPerLine(bpm, barsPerLine);
    if (!spl || !totalLines) return 0;
    return Math.max(0, Math.min(1, (elapsedSec || 0) / (spl * totalLines)));
  }

  const api = { PIECES, NAMES, KIT_IDS, KIT_NAMES, PRESETS, buildLiveRack, latencyReport, velocityGain, padList, createChordTracker, chartSecondsPerLine, chartProgress };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.APSLiveMode = api;

  /* ============================ navegador ============================ */
  if (typeof document === 'undefined' || !document.getElementById || !document.getElementById('liveRoot')) return;
  const L = root.APSLive, Fx = root.APSFxCore, KM = root.APSDrumKitMap;
  const $ = id => document.getElementById(id);
  const say = (id, t) => { const e = $(id); if (e) e.textContent = t || ''; };

  let ctx = null, stream = null, srcNode = null, inGain = null, chain = null, analyser = null,
      master = null, safety = null, drumsBus = null, mon = null, raf = 0, iv = 0;
  let rack = null, kitMap = null, kitBuffers = {}, rrState = {}, kitBusy = false;
  const sm = new Float32Array(12);
  const tracker = createChordTracker({ need: 3, clearAfter: 8 });

  function ensureCtx() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return ctx; }
    const AC = root.AudioContext || root.webkitAudioContext;
    try { ctx = new AC({ latencyHint: 'interactive' }); } catch (e) { ctx = new AC(); }
    master = ctx.createGain(); master.gain.value = (+$('vol').value || 80) / 100;
    safety = ctx.createDynamicsCompressor();
    safety.threshold.value = -3; safety.knee.value = 0; safety.ratio.value = 20; safety.attack.value = 0.002; safety.release.value = 0.25;
    master.connect(safety); safety.connect(ctx.destination);
    drumsBus = ctx.createGain(); drumsBus.gain.value = 0.9; drumsBus.connect(master);
    return ctx;
  }

  function renderFxPanel() {
    const box = $('fxList'); box.innerHTML = '';
    if (!rack || !rack.items.length) { box.innerHTML = '<p class="mut">Cadeia vazia: o som passa direto, só com o limitador de proteção da saída.</p>'; return; }
    rack.items.forEach((item, ix) => {
      const def = Fx.BY_ID[item.fx]; if (!def) return;
      const det = document.createElement('details'); if (ix === 0) det.open = true;
      const sum = document.createElement('summary');
      sum.textContent = def.name;
      const tog = document.createElement('button');
      tog.type = 'button'; tog.className = 'mini' + (item.on === false ? '' : ' on');
      tog.textContent = item.on === false ? 'Desligado' : 'Ligado';
      tog.onclick = ev => { ev.preventDefault(); item.on = item.on === false ? true : false; rebuildChain(); renderFxPanel(); };
      sum.appendChild(document.createTextNode(' ')); sum.appendChild(tog);
      det.appendChild(sum);
      for (const p of def.params || []) {
        if (p.type === 'select') continue;
        const row = document.createElement('div'); row.className = 'prow';
        const lab = document.createElement('label');
        lab.textContent = p.label + ': ';
        const val = document.createElement('b'); val.textContent = item.params[p.k] + (p.unit || '');
        const rg = document.createElement('input');
        rg.type = 'range'; rg.min = p.min; rg.max = p.max; rg.step = p.step; rg.value = item.params[p.k];
        rg.oninput = () => { const v = +rg.value; item.params[p.k] = v; val.textContent = v + (p.unit || ''); if (chain) chain.setParam(item.uid, p.k, v); };
        lab.appendChild(val); row.appendChild(lab); row.appendChild(rg); det.appendChild(row);
      }
      box.appendChild(det);
    });
  }

  function rebuildChain() {
    if (!ctx || !inGain) return;
    if (chain) { try { chain.output.disconnect(); } catch (e) {} chain.dispose(); chain = null; }
    chain = Fx.buildChain(ctx, rack);
    inGain.connect(chain.input); chain.output.connect(analyser);
  }

  async function startMon() {
    if (!L || !Fx) { say('stIn', 'Os módulos do APS não carregaram. Recarregue a página.'); return; }
    ensureCtx();
    let s;
    try { s = await L.mic(); } catch (e) { say('stIn', 'Sem acesso ao microfone/entrada. Libere nas configurações do navegador.'); return; }
    stream = s;
    srcNode = ctx.createMediaStreamSource(s);
    inGain = ctx.createGain(); inGain.gain.value = (+$('inGain').value || 100) / 100;
    analyser = ctx.createAnalyser(); analyser.fftSize = 8192; analyser.smoothingTimeConstant = 0.5;
    analyser.connect(master);
    srcNode.connect(inGain);
    rack = buildLiveRack($('preset').value, Fx);
    rebuildChain(); renderFxPanel();
    mon = { fa: new Float32Array(analyser.frequencyBinCount), td: new Float32Array(2048) };
    iv = setInterval(tick, 100);
    $('goIn').textContent = '⏹ Parar de ouvir';
    say('lat', latencyReport(ctx).text);
    say('stIn', 'Ouvindo. Toque o instrumento — e use fone de ouvido: no viva-voz o som volta para a entrada e microfona.');
    L.wake(true);
  }
  function stopMon() {
    if (iv) { clearInterval(iv); iv = 0; }
    if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
    if (chain) { chain.dispose(); chain = null; }
    [srcNode, inGain, analyser].forEach(n => { if (n) try { n.disconnect(); } catch (e) {} });
    srcNode = inGain = analyser = null;
    $('goIn').textContent = '🎤 Começar a ouvir';
    $('lv').style.width = '0'; $('note').textContent = '—'; tracker.push(null);
    say('stIn', ''); L.wake(false);
  }
  function tick() {
    if (!analyser || !mon) return;
    analyser.getFloatTimeDomainData(mon.td);
    let rms = 0; for (let i = 0; i < mon.td.length; i++) rms += mon.td[i] * mon.td[i];
    rms = Math.sqrt(rms / mon.td.length);
    $('lv').style.width = Math.min(100, rms * 320) + '%';
    const f = rms > 0.01 ? L.yin(mon.td, ctx.sampleRate) : -1;
    $('note').textContent = f > 0 ? L.nm(L.midi(f)) + ' · ' + Math.round(f) + ' Hz' : '—';
    const { c, e } = L.chromaFromAnalyser(analyser, mon.fa);
    for (let i = 0; i < 12; i++) sm[i] = sm[i] * 0.6 + c[i] * 0.4;
    const cur = tracker.push(e > 0.003 ? L.matchChord(sm) : null);
    $('chBig').textContent = cur ? L.cname(cur.root, cur.q, +$('tr').value || 0) : '—';
    $('chCf').textContent = cur ? 'acorde que você está tocando' : 'toque um acorde para aparecer aqui';
  }

  /* ------------------------------ pads ------------------------------ */
  async function loadKit() {
    if (kitBusy) return; kitBusy = true;
    ensureCtx();
    say('stKit', 'Carregando os samples do kit…');
    try {
      const kits = await (await fetch('./kits/kits.json')).json();
      kitMap = KM.buildMap(kits, KIT_IDS[$('kitSel').value] || KIT_IDS.completo);
      const pads = padList(kitMap);
      const files = new Set();
      pads.forEach(p => kitMap[p.piece].files.forEach(f => files.add(f)));
      kitBuffers = {};
      let done = 0;
      for (const f of files) {
        const res = await fetch('./' + f);
        if (!res.ok) throw Error('sample ' + f + ' (HTTP ' + res.status + ')');
        kitBuffers[f] = await ctx.decodeAudioData(await res.arrayBuffer());
        say('stKit', 'Carregando os samples do kit… ' + (++done) + ' de ' + files.size);
      }
      const grid = $('pads'); grid.innerHTML = '';
      pads.forEach(p => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'pad'; b.textContent = p.name;
        b.addEventListener('pointerdown', ev => {
          ev.preventDefault();
          playPad(p.piece, ev.pressure > 0 ? Math.round(55 + ev.pressure * 72) : 104);
          b.classList.add('hit'); setTimeout(() => b.classList.remove('hit'), 120);
        });
        grid.appendChild(b);
      });
      const gaps = KM.gaps(kitMap).filter(g => g.kind === 'fallback-kit');
      say('stKit', 'Kit pronto: ' + pads.length + ' peças.' + (gaps.length ? ' (' + gaps.map(g => NAMES[g.piece] || g.piece).join(', ') + ' vêm do kit Studio, que completa o Acústico.)' : ''));
    } catch (e) {
      say('stKit', 'Não consegui carregar o kit: ' + (e && e.message ? e.message : e));
    }
    kitBusy = false;
  }
  function playPad(piece, vel) {
    if (!ctx || !kitMap) return;
    const pick = KM.choose(kitMap[piece], vel, rrState);
    if (!pick || !kitBuffers[pick.file]) return;
    const src = ctx.createBufferSource(); src.buffer = kitBuffers[pick.file];
    const g = ctx.createGain(); g.gain.value = velocityGain(piece, vel);
    src.connect(g); g.connect(drumsBus); src.start();
  }

  /* ------------------------------ cifra ------------------------------ */
  let chart = { playing: false, t0: 0, raf: 0 };
  function chartText() { return $('chart').value || ''; }
  function fillCharts() {
    const sel = $('chartSel'); sel.innerHTML = '';
    let list = [];
    try { list = JSON.parse(localStorage.getItem('aps-palco-setlist') || '[]'); } catch (e) {}
    list.forEach((s, i) => { const o = document.createElement('option'); o.value = 'palco:' + i; o.textContent = '🎤 Palco: ' + (s.t || 'Música'); sel.appendChild(o); });
    const o = document.createElement('option'); o.value = 'manual'; o.textContent = '✍ Escrita aqui'; sel.appendChild(o);
    sel.onchange = () => {
      const v = sel.value;
      if (v.startsWith('palco:')) { const s = list[+v.slice(6)]; if (s) { $('chart').value = s.c || ''; if (s.bpm) $('bpm').value = s.bpm; } }
      drawChart();
    };
    if (list.length) { sel.value = 'palco:0'; sel.onchange(); }
  }
  function drawChart() {
    const semi = +$('tr').value || 0;
    $('chartView').textContent = L ? L.transposeText(chartText(), semi) : chartText();
  }
  function chartFrame(ts) {
    if (!chart.playing) return;
    const view = $('chartView');
    const lines = (view.textContent.match(/\n/g) || []).length + 1;
    const p = chartProgress((ts - chart.t0) / 1000, +$('bpm').value || 0, +$('barsLine').value || 4, lines);
    const max = view.scrollHeight - view.clientHeight;
    view.scrollTop = max * p;
    if (p >= 1) { stopChart(); return; }
    chart.raf = requestAnimationFrame(chartFrame);
  }
  function stopChart() { chart.playing = false; cancelAnimationFrame(chart.raf); $('playChart').textContent = '▶ Rolar a cifra'; }
  function playChart() {
    if (!chartText().trim()) { say('stChart', 'Escolha uma música do repertório ou escreva a cifra.'); return; }
    chart.playing = true; chart.t0 = performance.now() - chartProgressInv();
    $('playChart').textContent = '⏸ Pausar';
    chart.raf = requestAnimationFrame(chartFrame);
  }
  function chartProgressInv() {
    const view = $('chartView');
    const lines = (view.textContent.match(/\n/g) || []).length + 1;
    const spl = chartSecondsPerLine(+$('bpm').value || 0, +$('barsLine').value || 4);
    const max = view.scrollHeight - view.clientHeight;
    if (!spl || !max) return 0;
    return (view.scrollTop / max) * spl * lines * 1000;
  }

  /* ------------------------------ boot ------------------------------ */
  $('preset').innerHTML = PRESETS.map(p => '<option value="' + p.id + '">' + p.name + '</option>').join('');
  $('kitSel').innerHTML = Object.keys(KIT_IDS).map(k => '<option value="' + k + '">' + KIT_NAMES[k] + '</option>').join('');
  $('tr').innerHTML = [...Array(13)].map((_, i) => i - 6).map(v => '<option value="' + v + '"' + (v ? '' : ' selected') + '>' + (v > 0 ? '+' : '') + v + '</option>').join('');
  $('goIn').onclick = () => (stream ? stopMon() : startMon());
  $('preset').onchange = () => { if (stream) { rack = buildLiveRack($('preset').value, Fx); rebuildChain(); renderFxPanel(); } };
  $('inGain').oninput = () => { if (inGain) inGain.gain.value = (+$('inGain').value || 100) / 100; };
  $('vol').oninput = () => { if (master) master.gain.value = (+$('vol').value || 0) / 100; };
  $('loadKit').onclick = loadKit;
  $('kitSel').onchange = () => { if (kitMap) loadKit(); };
  $('tr').onchange = drawChart;
  $('chart').oninput = drawChart;
  $('playChart').onclick = () => (chart.playing ? stopChart() : playChart());
  fillCharts(); drawChart();
})(typeof self !== 'undefined' ? self : this);
