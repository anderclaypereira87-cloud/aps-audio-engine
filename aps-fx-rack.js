/**
 * APS — interface do rack de efeitos por pista (catálogo próprio do APS)
 * + "Gerar com prompt" / "Refinar com prompt" (regras locais, sem API externa).
 * Depende de window.APSFxCore (aps-fx-core.js).
 */
(function () {
  'use strict';
  const FAV_KEY = 'aps-fx-favorites';
  function loadFavs() {
    try { const f = JSON.parse(localStorage.getItem(FAV_KEY)); if (Array.isArray(f)) return f.filter(id => window.APSFxCore.BY_ID[id]); } catch (e) {}
    return ['gain']; // como no BandLab do dono: Gain já favoritado
  }
  function saveFavs(f) { try { localStorage.setItem(FAV_KEY, JSON.stringify(f)); } catch (e) {} }

  function injectCss() {
    if (document.getElementById('apsFxCss')) return;
    const l = document.createElement('link'); l.id = 'apsFxCss'; l.rel = 'stylesheet'; l.href = './aps-fx-rack.css?v=1';
    document.head.append(l);
  }

  function mount(container, track, hooks) {
    const core = window.APSFxCore; if (!core || !container || !track) return null;
    hooks = hooks || {};
    const onStruct = hooks.onStructure || (() => {});
    const onParam = hooks.onParam || (() => {});
    injectCss();
    track.fxRack = core.sanitizeRack(track.fxRack);
    const rack = track.fxRack;
    let favorites = loadFavs();
    let activeCat = 'recommended', query = '';

    const wrap = document.createElement('section'); wrap.className = 'aps-fx-wrap';
    wrap.innerHTML = '<div class="aps-fx-head"><h3>🎛️ Efeitos da faixa</h3></div>';
    const head = wrap.querySelector('.aps-fx-head');
    const bypLabel = document.createElement('label'); bypLabel.className = 'check';
    const byp = document.createElement('input'); byp.type = 'checkbox'; byp.checked = !rack.bypass;
    byp.onchange = () => { rack.bypass = !byp.checked; onStruct(); };
    bypLabel.append(byp, document.createTextNode(' Rack ligado'));
    head.append(bypLabel);
    container.append(wrap);

    // ---------- Gerar / Refinar com prompt ----------
    const promptBox = document.createElement('div'); promptBox.className = 'aps-fx-prompt';
    promptBox.innerHTML = '<label for="apsFxPrompt">✨ Gerar cadeia com prompt</label>';
    const ta = document.createElement('textarea'); ta.id = 'apsFxPrompt'; ta.className = 'text'; ta.rows = 2;
    ta.placeholder = 'Ex.: voz quente com reverb de sala e um pouco de delay';
    const btnRow = document.createElement('div'); btnRow.className = 'aps-fx-btnrow';
    const genBtn = document.createElement('button'); genBtn.type = 'button'; genBtn.className = 'mini accent'; genBtn.textContent = 'Gerar com prompt';
    const refBtn = document.createElement('button'); refBtn.type = 'button'; refBtn.className = 'mini'; refBtn.textContent = 'Refinar com prompt';
    const msg = document.createElement('p'); msg.className = 'sub aps-fx-msg';
    genBtn.onclick = () => {
      const r = core.generateFromPrompt(ta.value);
      if (r.empty) { msg.textContent = 'Não reconheci nenhum efeito nesse texto. Tente citar reverb, delay, compressor, chorus, distorção…'; return; }
      track.fxRack = r.rack; syncLocal(); renderChain(); onStruct();
      msg.textContent = 'Cadeia gerada: ' + r.notes.join(' · ');
    };
    refBtn.onclick = () => {
      const r = core.refineFromPrompt(ta.value, track.fxRack);
      track.fxRack = r.rack; syncLocal(); renderChain(); onStruct();
      msg.textContent = r.notes.join(' · ');
    };
    btnRow.append(genBtn, refBtn);
    promptBox.append(ta, btnRow, msg);
    wrap.append(promptBox);

    // ---------- cadeia atual ----------
    const chainBox = document.createElement('div'); chainBox.className = 'aps-fx-chain';
    wrap.append(chainBox);
    function syncLocal() { /* rack/track.fxRack podem ter sido substituídos pelo prompt */ }
    function renderChain() {
      const r = track.fxRack; chainBox.replaceChildren();
      const title = document.createElement('p'); title.className = 'mut';
      title.textContent = r.items.length ? 'Cadeia desta faixa (' + r.items.length + '):' : 'Nenhum efeito nesta faixa ainda. Adicione abaixo ou gere com um prompt.';
      chainBox.append(title);
      r.items.forEach((item, idx) => {
        const def = core.BY_ID[item.fx]; if (!def) return;
        const card = document.createElement('div'); card.className = 'aps-fx-item' + (item.on ? '' : ' off');
        const top = document.createElement('div'); top.className = 'aps-fx-itemtop';
        const nm = document.createElement('strong'); nm.textContent = def.name;
        const star = document.createElement('button'); star.type = 'button'; star.className = 'mini aps-fx-star'; star.title = 'Favoritar';
        star.textContent = favorites.includes(item.fx) ? '★' : '☆';
        star.onclick = () => { toggleFav(item.fx); renderChain(); renderBrowser(); };
        const onOff = document.createElement('button'); onOff.type = 'button'; onOff.className = 'mini'; onOff.textContent = item.on ? 'On' : 'Off';
        onOff.onclick = () => { item.on = !item.on; onStruct(); renderChain(); };
        const up = document.createElement('button'); up.type = 'button'; up.className = 'mini'; up.textContent = '↑'; up.disabled = idx === 0;
        up.onclick = () => { [r.items[idx - 1], r.items[idx]] = [r.items[idx], r.items[idx - 1]]; onStruct(); renderChain(); };
        const dn = document.createElement('button'); dn.type = 'button'; dn.className = 'mini'; dn.textContent = '↓'; dn.disabled = idx === r.items.length - 1;
        dn.onclick = () => { [r.items[idx + 1], r.items[idx]] = [r.items[idx], r.items[idx + 1]]; onStruct(); renderChain(); };
        const rm = document.createElement('button'); rm.type = 'button'; rm.className = 'mini'; rm.textContent = '✕';
        rm.onclick = () => { r.items.splice(idx, 1); onStruct(); renderChain(); };
        top.append(nm, star, onOff, up, dn, rm);
        card.append(top);
        // parâmetros
        def.params.forEach(prm => {
          const row = document.createElement('div'); row.className = 'fxrow';
          if (prm.type === 'select') {
            const l = document.createElement('label'); l.textContent = prm.label;
            const sel = document.createElement('select'); sel.className = 'text';
            prm.options.forEach(o => sel.add(new Option(o.label, o.v)));
            sel.value = item.params[prm.k];
            sel.onchange = () => { item.params[prm.k] = sel.value; onParam(item, prm.k); };
            row.append(l, sel);
          } else {
            const l = document.createElement('label'); const b = document.createElement('b');
            l.append(document.createTextNode(prm.label), b);
            const inp = document.createElement('input'); inp.type = 'range'; inp.min = prm.min; inp.max = prm.max; inp.step = prm.step; inp.value = item.params[prm.k];
            const show = () => { b.textContent = ' ' + inp.value + (prm.unit || ''); }; show();
            inp.oninput = () => { item.params[prm.k] = Number(inp.value); show(); onParam(item, prm.k); };
            row.append(l, inp);
          }
          card.append(row);
        });
        // curva real do EQ (Visual EQ / Graphic EQ / EQ3-M / EZ EQ)
        if (def.engine === 'eqbands' || def.engine === 'eq3') {
          const cv = document.createElement('canvas'); cv.className = 'aps-fx-eqcurve'; cv.width = 300; cv.height = 64;
          card.append(cv);
          requestAnimationFrame(() => drawEqCurve(cv, item));
          card.addEventListener('input', () => drawEqCurve(cv, item));
        }
        chainBox.append(card);
      });
    }
    function drawEqCurve(cv, item) {
      const g = cv.getContext('2d'); if (!g) return;
      const def = core.BY_ID[item.fx];
      const tmp = document.createElement('canvas'); // (não usado; mantido simples)
      g.clearRect(0, 0, cv.width, cv.height);
      g.fillStyle = '#12151d'; g.fillRect(0, 0, cv.width, cv.height);
      g.strokeStyle = '#3a4152'; g.beginPath(); g.moveTo(0, cv.height / 2); g.lineTo(cv.width, cv.height / 2); g.stroke();
      // monta biquads fantasmas com os mesmos parâmetros e soma a resposta real
      let AC = window.OfflineAudioContext || window.AudioContext; if (!AC) return;
      let ac; try { ac = drawEqCurve._ac || (drawEqCurve._ac = new AC(1, 128, 44100)); } catch (e) { return; }
      const filters = [];
      if (def.engine === 'eqbands') def.bands.forEach((f, i) => { const n = ac.createBiquadFilter(); n.type = i === 0 ? 'lowshelf' : i === def.bands.length - 1 ? 'highshelf' : 'peaking'; n.frequency.value = f; n.Q.value = 1; n.gain.value = item.params['g' + i] || 0; filters.push(n); });
      else { const lo = ac.createBiquadFilter(); lo.type = 'lowshelf'; lo.frequency.value = 160; lo.gain.value = item.params.low || 0; const mid = ac.createBiquadFilter(); mid.type = 'peaking'; mid.frequency.value = item.params.midFreq || 1000; mid.Q.value = 0.9; mid.gain.value = item.params.mid || 0; const hi = ac.createBiquadFilter(); hi.type = 'highshelf'; hi.frequency.value = 3600; hi.gain.value = item.params.high || 0; filters.push(lo, mid, hi); }
      const N = 96, freqs = new Float32Array(N), mags = new Float32Array(N), phases = new Float32Array(N);
      for (let i = 0; i < N; i++) freqs[i] = 20 * Math.pow(1000, i / (N - 1));
      const total = new Float64Array(N).fill(1);
      filters.forEach(f => { f.getFrequencyResponse(freqs, mags, phases); for (let i = 0; i < N; i++) total[i] *= mags[i]; });
      g.strokeStyle = '#e6b35b'; g.lineWidth = 2; g.beginPath();
      for (let i = 0; i < N; i++) { const db = 20 * Math.log10(Math.max(1e-4, total[i])); const y = cv.height / 2 - db * (cv.height / 36); i ? g.lineTo(i / (N - 1) * cv.width, y) : g.moveTo(0, y); }
      g.stroke();
    }

    // ---------- navegador de efeitos ----------
    const addBtn = document.createElement('button'); addBtn.type = 'button'; addBtn.className = 'mini block accent';
    addBtn.textContent = '＋ Adicionar efeito';
    const browser = document.createElement('div'); browser.className = 'aps-fx-browser'; browser.hidden = true;
    addBtn.onclick = () => { browser.hidden = !browser.hidden; if (!browser.hidden) renderBrowser(); };
    wrap.append(addBtn, browser);
    const search = document.createElement('input'); search.className = 'text'; search.type = 'search';
    search.placeholder = 'Buscar efeito… (ex.: reverb, chorus, metal)';
    search.oninput = () => { query = search.value.trim().toLowerCase(); renderBrowserList(); };
    const catBar = document.createElement('div'); catBar.className = 'aps-fx-cats';
    const listBox = document.createElement('div'); listBox.className = 'aps-fx-list';
    browser.append(search, catBar, listBox);
    function toggleFav(id) {
      favorites = favorites.includes(id) ? favorites.filter(x => x !== id) : [...favorites, id];
      saveFavs(favorites);
    }
    function renderBrowser() {
      catBar.replaceChildren();
      core.CATEGORIES.forEach(([id, name]) => {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'mini' + (id === activeCat ? ' accent' : '');
        b.textContent = name;
        b.onclick = () => { activeCat = id; renderBrowser(); };
        catBar.append(b);
      });
      renderBrowserList();
    }
    function renderBrowserList() {
      listBox.replaceChildren();
      let items = query ? core.EFFECTS.filter(fx => fx.name.toLowerCase().includes(query)) : core.categoryEffects(activeCat, favorites);
      if (query && !items.length) { listBox.innerHTML = '<p class="sub">Nada encontrado para essa busca.</p>'; return; }
      items.forEach(fx => {
        const row = document.createElement('div'); row.className = 'aps-fx-row';
        const nm = document.createElement('span'); nm.textContent = fx.name;
        const star = document.createElement('button'); star.type = 'button'; star.className = 'mini'; star.textContent = favorites.includes(fx.id) ? '★' : '☆';
        star.title = 'Favoritar'; star.onclick = () => { toggleFav(fx.id); renderBrowserList(); renderChain(); };
        const add = document.createElement('button'); add.type = 'button'; add.className = 'mini accent'; add.textContent = 'Adicionar';
        add.onclick = () => {
          if (track.fxRack.items.length >= 16) { msg.textContent = 'Limite de 16 efeitos por faixa.'; return; }
          track.fxRack.items.push(core.makeItem(fx.id));
          onStruct(); renderChain();
          msg.textContent = fx.name + ' adicionado à cadeia.';
        };
        row.append(nm, star, add);
        listBox.append(row);
      });
    }

    renderChain();
    return wrap;
  }

  window.APSFxRackUI = { mount, loadFavs };
})();
