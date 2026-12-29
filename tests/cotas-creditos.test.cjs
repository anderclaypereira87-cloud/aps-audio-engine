// Teste da frente de 29/12/2026 — economia de créditos ligada de ponta a ponta.
// O Worker aps-pagamentos sempre concedeu as cotas mensais dos planos
// (Pro: 20 músicas + 8 separações; Estúdio: 60 + 25) e sempre teve as rotas
// GET /status e POST /consume — mas NENHUMA tela chamava o /consume: a
// separação na nuvem (separador.js → MVSEP) rodava sem conferir nem debitar.
// Correção: aps-quota.js (conferir ANTES de criar o pedido, debitar DEPOIS
// do uso bem-sucedido, dono nunca debitado/bloqueado, cota esgotada cai no
// APSPlan.deny → checkout do plano maior; Estúdio esgotado → pacote avulso
// sep_nuvem_10), ganchos em separador.js, saldo visível em
// separador/planos/conta e o produto avulso no catálogo do checkout.
// O Maestro tem o módulo PRÓPRIO dele (aps-maestro-quota.js): a decisão
// de "Maestro sem cobrança" foi REVOGADA pelo dono em 28/12/2026 e a cota
// 'musicas' ganhou o consumidor dela na frente do Maestro (suíte
// maestro-cobranca.test.cjs). Aqui o Maestro só entra no pino de fronteira
// entre os dois módulos.
// Rodar com: node tests/cotas-creditos.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
// Objetos criados dentro do vm têm outro protótipo: normaliza antes do deepEqual.
const plain = o => JSON.parse(JSON.stringify(o));

class FakeEl {
  constructor(tag) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.children = []; this.dataset = {}; this.style = {};
    this.textContent = ''; this.value = ''; this.disabled = false;
    this.listeners = {}; this.attrs = {};
    this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  }
  setAttribute(k, v) { this.attrs[k] = v; if (k === 'id') this.id = v; }
  appendChild(c) { this.children.push(c); return c; }
  addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
  remove() { this.removed = true; }
  click() { (this.listeners.click || []).forEach(fn => fn({ preventDefault() {} })); }
  findAll(pred, out = []) { if (pred(this)) out.push(this); this.children.forEach(c => c.findAll && c.findAll(pred, out)); return out; }
}

/* APSPay falso com o contrato REAL do Worker aps-pagamentos:
   GET /status → {plan, credits, expires_at, active, ...}
   POST /consume {type} → {ok, remaining} | erro 'sem créditos' (402) */
function fakePay({ email = null, token = 'tok', status = null, statusError = null, onConsume = null } = {}) {
  const calls = [];
  return {
    calls,
    async session() { return email ? { user: { email } } : null; },
    token() { return token; },
    async api(p, m, body) {
      calls.push({ p, m, body });
      if (p === '/status') { if (statusError) throw statusError; return status; }
      if (p === '/consume') { if (onConsume) return onConsume(body); return { ok: true, remaining: 0 }; }
      throw new Error('rota inesperada ' + p);
    }
  };
}

function quotaEnv({ pay, plan, checkout } = {}) {
  const created = [];
  const document = {
    readyState: 'complete',
    head: new FakeEl('head'), body: new FakeEl('body'),
    createElement(tag) { const el = new FakeEl(tag); created.push(el); return el; },
    getElementById() { return null; },
    querySelectorAll() { return []; }, querySelector() { return null; },
    addEventListener() {}
  };
  const location = { search: '', href: 'https://apsaudio.com.br/separador.html', assigned: null, assign(u) { this.assigned = u; } };
  const sandbox = { console, document, location, setTimeout, clearTimeout, APSPay: pay || null };
  sandbox.window = sandbox;
  sandbox.APSPlan = plan || { deny() {} };
  if (checkout) sandbox.APSCheckout = checkout;
  vm.createContext(sandbox);
  vm.runInContext(read('aps-quota.js'), sandbox, { filename: 'aps-quota.js' });
  return { sandbox, created, location, Q: sandbox.APSQuota };
}

const stPro = (sep, extra = {}) => ({ plan: 'pro', active: true, credits: { musicas: 20, separacoes: sep }, ...extra });

test('decide(): matriz dono/anon/indisponível/expirado/com cota/sem cota', () => {
  const { Q } = quotaEnv({});
  assert.deepEqual(plain(Q.decide({ kind: 'owner' })), { allow: true, reason: 'owner' });
  assert.equal(Q.decide({ kind: 'anon' }).reason, 'login');
  assert.equal(Q.decide({ kind: 'unavailable' }).reason, 'unavailable');
  assert.equal(Q.decide(null).reason, 'unavailable');
  assert.deepEqual(plain(Q.decide({ kind: 'ok', plan: 'pro', active: false, remaining: 8 })), { allow: false, reason: 'expired', plan: 'pro' });
  assert.deepEqual(plain(Q.decide({ kind: 'ok', plan: 'pro', active: true, remaining: 3 })), { allow: true, reason: 'quota', remaining: 3 });
  assert.deepEqual(plain(Q.decide({ kind: 'ok', plan: 'free', active: true, remaining: 0 })), { allow: false, reason: 'quota', plan: 'free' });
});

test('ciclo completo: usar até esgotar → trava com upgrade para o plano maior', async () => {
  // Worker simulado com o contrato real: saldo num contador, /consume debita.
  let saldo = 2;
  const denied = [];
  const pay = fakePay({
    status: stPro(2),
    onConsume: () => { if (saldo < 1) throw new Error('sem créditos'); saldo--; return { ok: true, remaining: saldo }; }
  });
  // /status precisa refletir o saldo corrente:
  pay.api = async (p, m, body) => {
    pay.calls.push({ p, m, body });
    if (p === '/status') return stPro(saldo);
    if (p === '/consume') { if (saldo < 1) throw new Error('sem créditos'); saldo--; return { ok: true, remaining: saldo }; }
    throw new Error('rota inesperada ' + p);
  };
  const { Q } = quotaEnv({ pay, plan: { deny: f => denied.push(f) } });

  const job = { hash: 'h1' };
  assert.equal((await Q.ensureStart()).ok, true, 'com 2 créditos, inicia');
  assert.deepEqual(plain(await Q.chargeJob(job)), { charged: true, remaining: 1 });
  assert.equal((await Q.ensureStart()).ok, true, 'com 1 crédito, inicia de novo');
  assert.deepEqual(plain(await Q.chargeJob({ hash: 'h2' })), { charged: true, remaining: 0 });
  const blocked = await Q.ensureStart();
  assert.equal(blocked.ok, false, 'com 0, não inicia');
  assert.equal(blocked.reason, 'quota');
  assert.deepEqual(denied, ['separador.nuvem.extra'], 'Pro sem cota cai no upgrade para o Estúdio');
  assert.equal(pay.calls.filter(c => c.p === '/consume').length, 2, 'só os dois usos debitaram');
});

test('dono (plano dono no servidor): nunca conferido nem debitado', async () => {
  const pay = fakePay({ status: { plan: 'dono', active: true, credits: {} } });
  const { Q } = quotaEnv({ pay });
  assert.equal((await Q.ensureStart()).ok, true);
  assert.deepEqual(plain(await Q.chargeJob({ hash: 'h' })), { charged: true, waived: 'owner' });
  assert.equal(pay.calls.filter(c => c.p === '/consume').length, 0, 'dono não gera chamada de débito');
});

test('dono (e-mail da sessão): nem o /status é chamado', async () => {
  const pay = fakePay({ email: 'anderclay.pereira87@gmail.com', statusError: new Error('não autenticado') });
  const { Q } = quotaEnv({ pay });
  const st = await Q.fetchState();
  assert.equal(st.kind, 'owner');
  assert.equal(pay.calls.length, 0);
});

test('sem login: iniciar bloqueia pedindo login; concluir pedido antigo não debita', async () => {
  const pay = fakePay({ token: null, email: null });
  const { Q, created } = quotaEnv({ pay });
  const r = await Q.ensureStart();
  assert.equal(r.ok, false); assert.equal(r.reason, 'login');
  assert.ok(created.some(e => e.textContent === 'Entrar na minha conta'), 'mostra a saída de login, nunca em silêncio');
  assert.deepEqual(plain(await Q.chargeJob({ hash: 'antigo' })), { charged: true, waived: 'anon' });
  assert.equal(pay.calls.filter(c => c.p === '/consume').length, 0);
});

test('servidor de planos fora do ar: bloqueia com aviso (sem empurrar compra) e o débito fica para depois', async () => {
  const pay = fakePay({ statusError: new TypeError('Failed to fetch') });
  const { Q, created } = quotaEnv({ pay });
  const r = await Q.ensureStart();
  assert.equal(r.ok, false); assert.equal(r.reason, 'unavailable');
  assert.ok(created.some(e => /Não foi possível verificar/.test(e.textContent || '')), 'aviso honesto de indisponibilidade');
  assert.deepEqual(plain(await Q.chargeJob({ hash: 'h' })), { charged: false }, 'débito não marcado: tenta de novo na próxima abertura');
});

test('corrida no débito (402 sem créditos): resultado é do usuário, sem tentar de novo para sempre', async () => {
  const pay = fakePay({ status: stPro(0), onConsume: () => { throw new Error('sem créditos'); } });
  const { Q } = quotaEnv({ pay });
  assert.deepEqual(plain(await Q.chargeJob({ hash: 'h' })), { charged: true, unpaid: true });
});

test('débito já marcado no pedido não chama o servidor de novo', async () => {
  const pay = fakePay({ status: stPro(5) });
  const { Q } = quotaEnv({ pay });
  assert.deepEqual(plain(await Q.chargeJob({ hash: 'h', charged: true })), { charged: true, skipped: true });
  assert.equal(pay.calls.length, 0);
});

test('Grátis sem cota → upgrade para o Pro; Estúdio sem cota → pacote avulso no checkout', async () => {
  const denied = [];
  const free = quotaEnv({ pay: fakePay({ status: { plan: 'free', active: true, credits: {} } }), plan: { deny: f => denied.push(f) } });
  assert.equal((await free.Q.ensureStart()).reason, 'quota');
  assert.deepEqual(denied, ['separador.nuvem'], 'Grátis cai no upgrade para o Pro');

  const opened = [];
  const est = quotaEnv({
    pay: fakePay({ status: { plan: 'estudio', active: true, credits: { separacoes: 0 } } }),
    plan: { deny: f => denied.push(f) },
    checkout: { open: p => opened.push(p) }
  });
  const r = await est.Q.ensureStart();
  assert.equal(r.reason, 'quota');
  const buy = est.created.find(e => /Comprar 10 separações/.test(e.textContent || ''));
  assert.ok(buy, 'Estúdio esgotado ganha a saída do pacote avulso');
  buy.click();
  assert.deepEqual(opened, ['sep_nuvem_10'], 'o botão abre o checkout do pacote avulso');
});

test('assinatura expirada bloqueia com o caminho de renovação (deny do próprio plano)', async () => {
  const denied = [];
  const { Q } = quotaEnv({ pay: fakePay({ status: stPro(8, { active: false }) }), plan: { deny: f => denied.push(f) } });
  const r = await Q.ensureStart();
  assert.equal(r.ok, false); assert.equal(r.reason, 'expired');
  assert.deepEqual(denied, ['separador.nuvem']);
});

test('balanceText(): saldo visível e honesto por estado', () => {
  const { Q } = quotaEnv({});
  assert.match(Q.balanceText({ kind: 'owner' }), /ilimitadas/);
  assert.match(Q.balanceText({ kind: 'ok', plan: 'pro', remaining: 7 }), /restantes: 7 · plano Pro/);
  assert.match(Q.balanceText({ kind: 'anon' }), /Entre na sua conta/);
  assert.equal(Q.balanceText({ kind: 'unavailable' }), '');
});

test('checkout: pacote avulso sep_nuvem_10 no catálogo, sem ja-tem, e dono continua fora de cobrança', () => {
  const localStorage = { _m: new Map(), getItem(k) { return this._m.get(k) || null; }, setItem(k, v) { this._m.set(k, v); }, removeItem(k) { this._m.delete(k); } };
  const document = {
    readyState: 'complete', head: new FakeEl('head'), body: new FakeEl('body'),
    createElement(t) { return new FakeEl(t); }, getElementById() { return null; },
    querySelectorAll() { return []; }, querySelector() { return null; }, addEventListener() {}
  };
  const sandbox = { console, document, localStorage, location: { search: '', href: 'https://apsaudio.com.br/planos.html', assign() {} }, setTimeout, clearTimeout, fetch: async () => { throw new Error('offline'); } };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('aps-pay.js'), sandbox, { filename: 'aps-pay.js' });
  const P = sandbox.APS_CHECKOUT_PRODUCTS;
  assert.equal(P.sep_nuvem_10.plan, 'one');
  assert.match(P.sep_nuvem_10.price, /9,90/);
  const g = (p, ctx) => sandbox.APSCheckout.guard(p, ctx);
  assert.equal(g('sep_nuvem_10', { serverPlan: 'estudio', planActive: true }).ok, true, 'quem já é Estúdio pode comprar o avulso');
  assert.equal(g('sep_nuvem_10', { serverPlan: 'pro', planActive: true }).ok, true);
  assert.equal(g('sep_nuvem_10', { serverPlan: 'dono' }).reason, 'dono', 'dono nunca compra crédito');
  assert.equal(g('sep_nuvem_10', { serverPlan: 'free', email: 'anderclay.pereira87@gmail.com' }).reason, 'dono');
  assert.equal(g('pro_mensal', { serverPlan: 'estudio', planActive: true }).reason, 'ja-tem', 'assinaturas seguem com a guarda de sempre');
});

/* ---------- Integração com separador.js (harness no padrão do mvsep) ---------- */
function sepHarness({ quota, savedJob = null, status = 'done', downloadHTTP = 200 } = {}) {
  const requests = [], elements = new Map(), storage = new Map();
  if (savedJob) storage.set('aps_mvsep_pending_v1', JSON.stringify(savedJob));
  const instruments = ['vocals', 'drums', 'bass', 'other'].map(value => ({ value, checked: true, closest() { return { classList: { toggle() {} } }; } }));
  const element = id => {
    if (!elements.has(id)) { const el = { style: {}, files: [], addEventListener() {} }; elements.set(id, el); }
    return elements.get(id);
  };
  const files = ['Vocals', 'Drums', 'Bass', 'Other'].map(type => ({ type, url: 'https://de2.mvsep.com/x_' + type + '.mp3', download: 'x.mp3' }));
  const context = vm.createContext({
    console, Blob, File, FormData, URL, URLSearchParams, AbortController, DOMException,
    location: { search: '' }, history: { replaceState() {} },
    localStorage: { getItem(k) { return storage.get(k) || null; }, setItem(k, v) { storage.set(k, v); }, removeItem(k) { storage.delete(k); } },
    document: { getElementById: element, querySelectorAll(sel) { return sel.includes(':checked') ? instruments.filter(i => i.checked) : instruments; } },
    window: { addEventListener() {}, APSQuota: quota },
    setTimeout(cb) { queueMicrotask(cb); return 1; }, clearTimeout() {},
    fetch: async (url) => {
      requests.push(url);
      if (url.endsWith('/create')) return { ok: true, json: async () => ({ success: true, data: { hash: 'hash1' } }) };
      if (url.includes('/status?')) return { ok: true, json: async () => ({ success: status !== 'failed', status, data: { files } }) };
      return { ok: downloadHTTP === 200, status: downloadHTTP, blob: async () => new Blob(['audio']) };
    }
  });
  vm.runInContext(read('separador.js'), context);
  return { requests, storage, run: () => vm.runInContext("runCloud(new File(['test'],'musica.wav'),{})", context) };
}

test('separador: conferir ANTES de criar o pedido; sem cota, nenhum pedido é criado', async () => {
  const calls = [];
  const quota = { ensureStart: async () => { calls.push('ensure'); return { ok: false, reason: 'quota', message: 'Suas separações na nuvem acabaram neste ciclo.' }; }, chargeJob: async () => { calls.push('charge'); return { charged: true }; }, renderBalance() {} };
  const h = sepHarness({ quota });
  await assert.rejects(h.run(), /acabaram neste ciclo/);
  assert.deepEqual(calls, ['ensure'], 'só conferiu; não debitou');
  assert.equal(h.requests.filter(u => u.endsWith('/create')).length, 0, 'o pedido nem foi criado no MVSEP');
});

test('separador: sucesso debita uma vez e marca o pedido; reabrir não debita de novo', async () => {
  const charges = [];
  const quota = {
    ensureStart: async () => ({ ok: true }),
    chargeJob: async (job) => { charges.push({ ...job }); return { charged: !job.charged }; },
    renderBalance() {}
  };
  const h = sepHarness({ quota });
  await h.run();
  assert.equal(charges.length, 1, 'um débito na conclusão');
  const saved = JSON.parse(h.storage.get('aps_mvsep_pending_v1'));
  assert.equal(saved.status, 'done');
  assert.equal(saved.charged, true, 'pedido marcado como debitado');
  // Reabrir o resultado: o MESMO chargeJob recebe o pedido já marcado —
  // quem pula a chamada é o aps-quota (job.charged), provado no teste unitário.
  const h2 = sepHarness({ quota, savedJob: saved });
  await h2.run();
  assert.equal(charges.length, 2);
  assert.equal(charges[1].charged, true, 'a reabertura entrega o pedido marcado ao módulo de cotas');
});

test('separador: falha da operação NÃO debita (serviço falha e download falha)', async () => {
  const charges = [];
  const quota = { ensureStart: async () => ({ ok: true }), chargeJob: async () => { charges.push(1); return { charged: true }; }, renderBalance() {} };
  await assert.rejects(sepHarness({ quota, status: 'failed' }).run(), /não encontrou|File/);
  await assert.rejects(sepHarness({ quota, downloadHTTP: 403 }).run(), /baixar a pista/);
  assert.equal(charges.length, 0, 'nenhum débito em operação que falhou');
});

test('separador: débito que falha por rede não impede a entrega e fica para tentar de novo', async () => {
  const quota = { ensureStart: async () => ({ ok: true }), chargeJob: async () => ({ charged: false }), renderBalance() {} };
  const h = sepHarness({ quota });
  const blobs = await h.run();
  assert.deepEqual(Object.keys(blobs), ['vocals', 'drums', 'bass', 'other'], 'o resultado é entregue');
  assert.equal(JSON.parse(h.storage.get('aps_mvsep_pending_v1')).charged, false, 'sem a marca: a próxima abertura tenta debitar');
});

/* ---------- Pinos estáticos das telas ---------- */
test('pinos: telas carregam aps-quota.js e mostram o saldo; separador confere e debita nos pontos certos', () => {
  const sepHtml = read('separador.html');
  const iPay = sepHtml.indexOf('./aps-pay.js'), iQuota = sepHtml.indexOf('./aps-quota.js'), iSep = sepHtml.indexOf('./separador.js?v=459');
  assert.ok(iPay > -1 && iQuota > iPay && iSep > iQuota, 'separador.html carrega conta/cotas antes do separador');
  assert.ok(sepHtml.includes('id="apsQuotaLine"'), 'separador mostra o saldo');
  const planos = read('planos.html');
  assert.ok(planos.includes('./aps-quota.js') && planos.includes('id="apsQuotaLine"'), 'planos.html mostra o saldo');
  const conta = read('conta.html');
  assert.ok(conta.includes('./aps-quota.js') && conta.includes('id="quotaSep"') && conta.includes('id="quotaMus"'), 'conta.html mostra os créditos');
  const sep = read('separador.js');
  const iGate = sep.indexOf('quotaMod.ensureStart'), iCreate = sep.indexOf("PROXY+'/create'");
  const iCharge = sep.indexOf('quotaCharge.chargeJob'), iDone = sep.indexOf("status:'done'");
  assert.ok(iGate > -1 && iGate < iCreate, 'a conferência vem antes de criar o pedido');
  assert.ok(iCharge > -1 && iCharge < iDone, 'o débito vem na conclusão, junto de marcar o pedido pronto');
  const sw = read('sw.js');
  assert.ok(sw.includes('aps-shell-4.0.33') && sw.includes("'aps-quota.js'"), 'SW novo serve o módulo de cotas');
});

test('pino: fronteira dos módulos — o Lyria não chama /consume direto; o débito de músicas vive no módulo do Maestro', () => {
  // Decisão antiga ("Maestro sem cobrança") revogada em 28/12/2026. O que
  // continua valendo: aps-lyria.js/musica-ia.html/Worker do Lyria NÃO
  // chamam o /consume nem o APSQuota das separações — quem confere e
  // debita a cota 'musicas' é o aps-maestro-quota.js, chamado pelo Lyria
  // só pelo portão (ensureStart/chargeGeneration).
  for (const f of ['aps-lyria.js', 'musica-ia.html', 'workers/aps-lyria/index.js', 'workers/aps-lyria/lib.js'])
    assert.ok(!read(f).includes('/consume'), f + ' não chama o /consume direto');
  assert.ok(!read('aps-lyria.js').includes('APSQuota.'), 'o Lyria não usa o módulo das separações');
  assert.ok(read('aps-lyria.js').includes('APSMaestroQuota'), 'o Lyria passa pelo portão do Maestro');
  assert.ok(read('aps-maestro-quota.js').includes("'/consume'"), 'o débito de músicas vive no módulo do Maestro');
});
