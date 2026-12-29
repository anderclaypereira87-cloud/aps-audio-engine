// Teste da frente de 29/12/2026 — Voz Studio como OPCIONAL pago.
// Decisão do dono: o Voz Studio (clonagem de voz) vira add-on de assinatura
// mensal de R$ 29,90/mês sobre QUALQUER plano (Grátis/Pro/Estúdio). O preço
// foi FECHADO por Muse por delegação expressa do dono ("você fecha o
// valor"), no valor sugerido e apresentado a ele antes: R$ 29,90/mês com
// 1 voz treinada e 10 conversões por ciclo.
//
// Peças cobertas:
// 1) Checkout (aps-pay.js): o produto 'voz_studio_mensal' existe no catálogo
//    como plan:'addon'; a guarda do dono vale também para o opcional; quem
//    já está com o opcional ativo não compra de novo ('ja-tem-opcional');
//    quem tem qualquer plano SEM o opcional pode comprar; o submit chama
//    POST /checkout com o produto certo e SEM campo de valor (quem
//    precifica é o Worker aps-pagamentos).
// 2) Trava + cota (aps-voz-quota.js, espelho do aps-maestro-quota.js):
//    decide() — dono libera sem conferir; sem login bloqueia pedindo
//    entrar; sem o opcional ativo bloqueia com a oferta do opcional; com o
//    opcional e cota libera; com o opcional e cota zerada bloqueia com o
//    aviso de fim de cota; servidor fora bloqueia com aviso honesto.
//    charge() — dono NUNCA chama /consume; sucesso debita o tipo certo
//    ('voz_treinos'/'voz_conversoes'); "sem créditos" conta como debitado
//    (unpaid) e falha de rede devolve charged:false para tentar depois.
// 3) Escolha de pistas/peças para a DAW (item adicional do dono,
//    29/12/2026): no separador, deliverySelectedIds() lê as caixas
//    .daw-sel do resultado — parcial entrega só as marcadas; tudo
//    desmarcado NÃO envia e avisa "Marque ao menos uma"; padrão (todas
//    marcadas ou sem caixas) mantém o comportamento atual. Na bateria por
//    peças, selectedPieceIds()/piecesDelivery() fazem o mesmo e o MIDI
//    continua fora da entrega de peças (só sai pelo botão de MIDI).
// 4) Pinos de tela: voice-singer.html carrega os módulos de conta/cota,
//    tem o painel do opcional com o preço e os portões de treino/conversão;
//    planos.html tem o cartão do opcional com data-p e a linha de saldo;
//    separador.html carrega aps-voz-quota.js; sw.js sobe para 4.0.40 com
//    aps-voz-quota.js e voice-singer.html no shell.
// Rodar com: node tests/voz-studio-opcional.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const apsPlans = read('aps-plans.js');
const apsPay = read('aps-pay.js');
const apsVozQuota = read('aps-voz-quota.js');
const voiceHtml = read('voice-singer.html');
const planosHtml = read('planos.html');
const separadorHtml = read('separador.html');
const separadorJs = read('separador.js');
const bateriaJs = read('separador-bateria.js');
const swJs = read('sw.js');

class FakeEl {
  constructor(tag) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.children = []; this.dataset = {}; this.style = {};
    this.textContent = ''; this.value = ''; this.disabled = false;
    this.listeners = {};
    this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  }
  appendChild(c) { this.children.push(c); return c; }
  append(...cs) { this.children.push(...cs); }
  addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
  remove() { this.removed = true; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  closest() { return null; }
  scrollIntoView() {}
  click() { (this.listeners.click || []).forEach(fn => fn({ preventDefault() {} })); }
}

/* Ambiente de checkout: aps-plans.js + aps-pay.js com /status e /checkout
   simulados (nenhuma cobrança real), igual à suíte planos-checkout. */
function makeCheckoutEnv({ statusBody, token } = {}) {
  const created = [];
  const store = new Map();
  if (token) store.set('aps_pay_token', token);
  const fetchCalls = [];
  const document = {
    readyState: 'loading',
    head: new FakeEl('head'), body: new FakeEl('body'),
    addEventListener() {},
    createElement(tag) { const el = new FakeEl(tag); created.push(el); return el; },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    getElementById() { return null; }
  };
  const localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k)
  };
  const fetch = async (url, opts = {}) => {
    fetchCalls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
    if (String(url).endsWith('/status')) return { ok: true, status: 200, json: async () => statusBody || { plan: 'free', credits: {}, active: false } };
    if (String(url).endsWith('/checkout')) return { ok: true, status: 200, json: async () => ({ payment: { id: 'pay_voz', status: 'PENDING', invoiceUrl: 'https://www.asaas.com/i/pay_voz' } }) };
    return { ok: false, status: 404, json: async () => ({ error: 'não encontrado' }) };
  };
  const location = { search: '', href: 'https://apsaudio.com.br/planos.html', assigned: null, assign(u) { this.assigned = u; } };
  const sandbox = { console, URLSearchParams, URL, setTimeout, clearTimeout, document, localStorage, fetch, location };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(apsPlans, sandbox, { filename: 'aps-plans.js' });
  vm.runInContext(apsPay, sandbox, { filename: 'aps-pay.js' });
  return { sandbox, created, fetchCalls };
}
const FORM = { name: 'Maria Teste', email: 'maria@example.com', cpf: '123.456.789-09', phone: '81 99999-0000', cep: '51020-030', billingType: 'PIX' };
const tick = () => new Promise(r => setTimeout(r, 15));
/* Objetos/arrays criados dentro do vm têm outro protótipo: normaliza para
   comparar com deepEqual sem falso "não é reference-equal". */
const plain = x => JSON.parse(JSON.stringify(x));

test('catálogo: voz_studio_mensal é o opcional de R$ 29,90/mês (plan addon, não é plano)', () => {
  const { sandbox } = makeCheckoutEnv();
  const P = sandbox.APS_CHECKOUT_PRODUCTS.voz_studio_mensal;
  assert.ok(P, 'o produto do opcional precisa existir no catálogo do checkout');
  assert.equal(P.plan, 'addon');
  assert.equal(P.addon, 'voz');
  assert.match(P.price, /29,90/);
  assert.match(P.label, /Voz Studio/);
});

test('guarda do opcional: dono nunca compra; quem já tem o opcional ativo não compra de novo; qualquer plano sem ele pode', () => {
  const { sandbox } = makeCheckoutEnv();
  const g = (p, ctx) => sandbox.APSCheckout.guard(p, ctx);
  assert.equal(g('voz_studio_mensal', { serverPlan: 'dono' }).reason, 'dono');
  assert.equal(g('voz_studio_mensal', { serverPlan: 'free', owner: true }).reason, 'dono');
  assert.equal(g('voz_studio_mensal', { serverPlan: 'free', email: 'anderclay.pereira87@gmail.com' }).reason, 'dono');
  assert.equal(g('voz_studio_mensal', { serverPlan: 'free', addons: { voz: { active: true, expires_at: '2027-01-29' } } }).reason, 'ja-tem-opcional');
  assert.equal(g('voz_studio_mensal', { serverPlan: 'estudio', planActive: true, addons: { voz: { active: true } } }).reason, 'ja-tem-opcional');
  assert.equal(g('voz_studio_mensal', { serverPlan: 'free' }).ok, true, 'Grátis pode somar o opcional');
  assert.equal(g('voz_studio_mensal', { serverPlan: 'pro', planActive: true }).ok, true, 'Pro pode somar o opcional');
  assert.equal(g('voz_studio_mensal', { serverPlan: 'estudio', planActive: true, addons: { voz: { active: false } } }).ok, true, 'opcional vencido pode renovar');
  assert.equal(g('voz_studio_mensal', { serverPlan: 'free', addons: {} }).ok, true);
});

test('fluxo: comprar o opcional chama /checkout com o produto certo e SEM valor no corpo', async () => {
  const env = makeCheckoutEnv({ token: 'tok-teste', statusBody: { plan: 'pro', credits: {}, active: true, addons: {} } });
  const r = await env.sandbox.APSCheckout.submit('voz_studio_mensal', FORM);
  assert.equal(r.action, 'redirect');
  assert.equal(r.url, 'https://www.asaas.com/i/pay_voz');
  const checkouts = env.fetchCalls.filter(c => c.url.endsWith('/checkout'));
  assert.equal(checkouts.length, 1, 'exatamente uma cobrança é criada');
  assert.equal(checkouts[0].body.product, 'voz_studio_mensal');
  assert.ok(!('value' in checkouts[0].body), 'o navegador NUNCA envia o valor — quem precifica é o Worker');
});

test('fluxo: dono é bloqueado ANTES de qualquer cobrança do opcional', async () => {
  const env = makeCheckoutEnv({ token: 'tok-dono', statusBody: { plan: 'dono', credits: {}, active: true, owner: true } });
  const r = await env.sandbox.APSCheckout.submit('voz_studio_mensal', FORM);
  assert.equal(r.action, 'bloqueado');
  assert.equal(r.reason, 'dono');
  assert.equal(env.fetchCalls.filter(c => c.url.endsWith('/checkout')).length, 0);
});

test('fluxo: quem já tem o opcional ativo é bloqueado como ja-tem-opcional, sem cobrança', async () => {
  const env = makeCheckoutEnv({ token: 'tok-voz', statusBody: { plan: 'free', credits: { voz_conversoes: 10 }, active: false, addons: { voz: { active: true, expires_at: '2027-01-29' } } } });
  const r = await env.sandbox.APSCheckout.submit('voz_studio_mensal', FORM);
  assert.equal(r.action, 'bloqueado');
  assert.equal(r.reason, 'ja-tem-opcional');
  assert.equal(env.fetchCalls.filter(c => c.url.endsWith('/checkout')).length, 0);
});

test('diálogo: abrir o opcional mostra nome e preço certos', async () => {
  const env = makeCheckoutEnv({ token: 'tok-teste', statusBody: { plan: 'free', credits: {}, active: false } });
  env.sandbox.APSCheckout.open('voz_studio_mensal');
  await tick();
  const textos = env.created.map(e => e.textContent);
  assert.ok(textos.includes('APS Voz Studio — opcional mensal'));
  assert.ok(textos.includes('R$ 29,90/mês'));
});

/* Ambiente da trava: APSPay simulado + aps-voz-quota.js. */
function makeQuotaEnv({ sessionUser, status, consumeImpl } = {}) {
  const calls = [];
  const pay = {
    async session() { return sessionUser ? { user: sessionUser } : null; },
    token() { return sessionUser ? 'tok' : null; },
    async api(p, method, body) {
      calls.push({ p, method, body });
      if (p === '/status') {
        if (status instanceof Error) throw status;
        return status;
      }
      if (p === '/consume') {
        if (consumeImpl) return consumeImpl(body);
        return { ok: true, remaining: 9 };
      }
      throw new Error('rota inesperada ' + p);
    }
  };
  const document = {
    body: new FakeEl('body'),
    createElement(tag) { return new FakeEl(tag); },
    getElementById() { return null; }
  };
  const sandbox = { console, setTimeout, clearTimeout, document, location: { assign() {} } };
  sandbox.window = sandbox;
  sandbox.APSPay = pay;
  sandbox.APS_OWNER_EMAIL = 'anderclay.pereira87@gmail.com';
  vm.createContext(sandbox);
  vm.runInContext(apsVozQuota, sandbox, { filename: 'aps-voz-quota.js' });
  return { sandbox, calls, Q: sandbox.APSVozQuota };
}
const ST_ATIVO = { plan: 'free', active: false, owner: false, credits: { voz_treinos: 1, voz_conversoes: 10 }, addons: { voz: { active: true, expires_at: '2027-01-29' } } };

test('decide: matriz completa da trava do opcional', () => {
  const { Q } = makeQuotaEnv();
  const base = { kind: 'ok', addonActive: true, remaining: { treino: 1, conversao: 10 } };
  assert.deepEqual(plain(Q.decide({ kind: 'owner' }, 'treino')), { allow: true, reason: 'owner', mode: 'owner' });
  assert.deepEqual(plain(Q.decide({ kind: 'anon' }, 'conversao')), { allow: false, reason: 'login' });
  assert.deepEqual(plain(Q.decide({ kind: 'unavailable' }, 'treino')), { allow: false, reason: 'unavailable' });
  assert.deepEqual(plain(Q.decide({ ...base, addonActive: false }, 'treino')), { allow: false, reason: 'opcional' });
  assert.equal(Q.decide(base, 'treino').allow, true);
  assert.equal(Q.decide(base, 'conversao').allow, true);
  assert.deepEqual(plain(Q.decide({ ...base, remaining: { treino: 0, conversao: 10 } }, 'treino')), { allow: false, reason: 'quota_treino', op: 'treino' });
  assert.deepEqual(plain(Q.decide({ ...base, remaining: { treino: 1, conversao: 0 } }, 'conversao')), { allow: false, reason: 'quota_conversao', op: 'conversao' });
});

test('ensureStart: sem o opcional, bloqueia as duas operações com a oferta (nunca em silêncio)', async () => {
  const { Q } = makeQuotaEnv({ sessionUser: { email: 'maria@example.com' }, status: { plan: 'pro', active: true, credits: {}, addons: {} } });
  for (const op of ['treino', 'conversao']) {
    const r = await Q.ensureStart(op);
    assert.equal(r.ok, false, op);
    assert.equal(r.reason, 'opcional', op);
    assert.match(r.message, /29,90/);
  }
});

test('ensureStart: dono (e-mail do dono) libera sem o servidor precisar dizer nada', async () => {
  const { Q, calls } = makeQuotaEnv({ sessionUser: { email: 'anderclay.pereira87@gmail.com' }, status: new Error('nem devia chamar') });
  const r = await Q.ensureStart('conversao');
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'owner');
  assert.equal(calls.filter(c => c.p === '/status').length, 0, 'dono não é conferido');
});

test('ensureStart: plano dono no servidor libera treino e conversão', async () => {
  const { Q } = makeQuotaEnv({ sessionUser: { email: 'x@example.com' }, status: { plan: 'dono', active: true, owner: true, credits: {}, addons: {} } });
  assert.equal((await Q.ensureStart('treino')).ok, true);
  assert.equal((await Q.ensureStart('conversao')).ok, true);
});

test('ensureStart: com opcional ativo e cota, libera; cota zerada bloqueia com o aviso certo', async () => {
  const ok = makeQuotaEnv({ sessionUser: { email: 'maria@example.com' }, status: ST_ATIVO });
  assert.equal((await ok.Q.ensureStart('treino')).ok, true);
  assert.equal((await ok.Q.ensureStart('conversao')).ok, true);
  const zerado = makeQuotaEnv({ sessionUser: { email: 'maria@example.com' }, status: { ...ST_ATIVO, credits: { voz_treinos: 0, voz_conversoes: 0 } } });
  assert.equal((await zerado.Q.ensureStart('treino')).reason, 'quota_treino');
  assert.equal((await zerado.Q.ensureStart('conversao')).reason, 'quota_conversao');
});

test('ensureStart: sem login pede entrar; servidor fora do ar avisa sem presumir nada', async () => {
  const anon = makeQuotaEnv({ sessionUser: null, status: ST_ATIVO });
  assert.equal((await anon.Q.ensureStart('treino')).reason, 'login');
  const fora = makeQuotaEnv({ sessionUser: { email: 'maria@example.com' }, status: new Error('Failed to fetch') });
  const r = await fora.Q.ensureStart('conversao');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'unavailable');
});

test('charge: sucesso debita o tipo certo de cada operação', async () => {
  const env = makeQuotaEnv({ sessionUser: { email: 'maria@example.com' }, status: ST_ATIVO });
  const r1 = await env.Q.charge('conversao');
  assert.equal(r1.charged, true);
  assert.equal(r1.remaining, 9);
  const r2 = await env.Q.charge('treino');
  assert.equal(r2.charged, true);
  const consumes = env.calls.filter(c => c.p === '/consume');
  assert.deepEqual(consumes.map(c => c.body.type), ['voz_conversoes', 'voz_treinos']);
});

test('charge: dono NUNCA chama /consume (nem conferido, nem debitado)', async () => {
  const env = makeQuotaEnv({ sessionUser: { email: 'anderclay.pereira87@gmail.com' }, status: ST_ATIVO });
  const r = await env.Q.charge('treino');
  assert.deepEqual(plain(r), { charged: true, waived: 'owner' });
  assert.equal(env.calls.filter(c => c.p === '/consume').length, 0);
  assert.equal(env.calls.filter(c => c.p === '/status').length, 0);
});

test('charge: "sem créditos" conta como debitado (unpaid); falha de rede devolve charged:false', async () => {
  const sem = makeQuotaEnv({ sessionUser: { email: 'maria@example.com' }, status: ST_ATIVO, consumeImpl() { throw new Error('sem créditos'); } });
  assert.deepEqual(plain(await sem.Q.charge('conversao')), { charged: true, unpaid: true });
  const venc = makeQuotaEnv({ sessionUser: { email: 'maria@example.com' }, status: ST_ATIVO, consumeImpl() { throw new Error('opcional expirado'); } });
  assert.deepEqual(plain(await venc.Q.charge('treino')), { charged: true, unpaid: true });
  const rede = makeQuotaEnv({ sessionUser: { email: 'maria@example.com' }, status: ST_ATIVO, consumeImpl() { throw new Error('Failed to fetch'); } });
  assert.deepEqual(plain(await rede.Q.charge('conversao')), { charged: false });
});

test('balanceText: dono, ativo com saldo, sem opcional e sem login', () => {
  const { Q } = makeQuotaEnv();
  assert.match(Q.balanceText({ kind: 'owner' }), /dono/i);
  assert.match(Q.balanceText({ kind: 'ok', addonActive: true, remaining: { treino: 1, conversao: 7 } }), /7 conversões/);
  assert.match(Q.balanceText({ kind: 'ok', addonActive: false, remaining: { treino: 0, conversao: 0 } }), /29,90/);
  assert.match(Q.balanceText({ kind: 'anon' }), /Entre/);
});

/* Harness do separador: IndexedDB em memória (mesmo modelo da suíte
   stems-transfer) + caixas .daw-sel controláveis pelo teste. */
function sepDatabase() {
  const records = new Map(), commits = [];
  const fixture = { records, commits };
  const db = { objectStoreNames: { contains: () => true }, createObjectStore() {}, close() {}, transaction() {
    const tx = {}, copy = new Map(records), writes = []; let pending = 0, finished = false;
    function request(action) {
      const r = {}; pending++;
      queueMicrotask(() => {
        r.result = action(); r.onsuccess?.(); pending--;
        queueMicrotask(() => {
          if (pending || finished) return; finished = true;
          records.clear(); for (const [k, v] of copy) records.set(k, v); commits.push(writes);
          tx.oncomplete?.();
        });
      });
      return r;
    }
    tx.objectStore = () => ({ get: key => request(() => structuredClone(copy.get(key))), put: (value, key) => request(() => { copy.set(key, structuredClone(value)); writes.push('put'); }), delete: key => request(() => { copy.delete(key); writes.push('delete'); }) });
    return tx;
  } };
  fixture.indexedDB = { open() { const r = {}; queueMicrotask(() => { r.result = db; r.onsuccess?.(); }); return r; } };
  return fixture;
}
function sepSender(boxes) {
  const db = sepDatabase();
  const elements = new Map();
  const el = id => { if (!elements.has(id)) elements.set(id, { style: {}, files: [], value: '', textContent: '', hidden: true, disabled: false, addEventListener() {}, classList: { add() {}, remove() {}, toggle() {} } }); return elements.get(id); };
  const navigations = [];
  const location = {}; Object.defineProperty(location, 'href', { get: () => navigations.at(-1) || '', set: u => navigations.push(u) });
  const phases = [];
  const ids = ['vocals', 'drums', 'bass', 'other'];
  const instBoxes = ids.map(value => ({ value, checked: true }));
  const document = {
    getElementById: el,
    querySelectorAll(sel) {
      if (String(sel).includes('.daw-sel')) return boxes;
      if (String(sel).includes('#instList')) return instBoxes;
      return [];
    },
    querySelector(sel) { return String(sel).includes('.daw-sel') ? (boxes[0] || null) : null; }
  };
  const context = vm.createContext({ console, Blob, URL, URLSearchParams, AbortController, DOMException, setTimeout, clearTimeout,
    localStorage: { getItem() { return null; } }, document,
    window: { indexedDB: db.indexedDB, addEventListener() {} }, indexedDB: db.indexedDB, location,
    testBlobs: Object.fromEntries(ids.map(id => [id, new Blob(['audio-' + id], { type: 'audio/mpeg' })])) });
  vm.runInContext(separadorJs, context);
  context.__phases = phases;
  vm.runInContext('resultBlobs=testBlobs;resultName="Música.wav";phase=(m,p,e)=>{globalThis.__phases.push({m,e:!!e});};', context);
  return { context, db, navigations, phases,
    deliveryIds: () => vm.runInContext('deliverySelectedIds()', context),
    open: () => vm.runInContext('openInDaw()', context) };
}

test('separador: padrão (todas marcadas) entrega as 4 pistas, como antes', async () => {
  const boxes = ['vocals', 'drums', 'bass', 'other'].map(value => ({ value, checked: true }));
  const s = sepSender(boxes);
  assert.deepEqual(plain(s.deliveryIds()), ['vocals', 'drums', 'bass', 'other']);
  await s.open();
  assert.deepEqual(s.db.records.get('latest').stems.map(x => x.id), ['vocals', 'drums', 'bass', 'other']);
  assert.equal(s.navigations.length, 1);
});

test('separador: seleção parcial entrega SÓ as marcadas', async () => {
  const boxes = [{ value: 'vocals', checked: true }, { value: 'drums', checked: false }, { value: 'bass', checked: true }, { value: 'other', checked: false }];
  const s = sepSender(boxes);
  assert.deepEqual(plain(s.deliveryIds()), ['vocals', 'bass']);
  await s.open();
  assert.deepEqual(s.db.records.get('latest').stems.map(x => x.id), ['vocals', 'bass']);
});

test('separador: tudo desmarcado NÃO envia nada e avisa para marcar ao menos uma', async () => {
  const boxes = ['vocals', 'drums', 'bass', 'other'].map(value => ({ value, checked: false }));
  const s = sepSender(boxes);
  await s.open();
  assert.equal(s.db.records.has('latest'), false, 'nada pode ser gravado para a DAW');
  assert.equal(s.navigations.length, 0, 'não navega para a DAW');
  assert.ok(s.phases.some(p => /Marque ao menos uma pista/.test(p.m) && p.e), 'avisa que é preciso marcar ao menos uma: ' + JSON.stringify(s.phases));
});

test('separador: sem caixas no DOM (resultado antigo), vale a seleção da separação', () => {
  const s = sepSender([]);
  assert.deepEqual(plain(s.deliveryIds()), ['vocals', 'drums', 'bass', 'other']);
});

test('separador: cartão da voz tem o botão "Converter com a minha voz" e a guia vai pelo banco aps-voz-guide-v1', () => {
  assert.ok(separadorJs.includes('Converter com a minha voz'));
  assert.ok(separadorJs.includes('convertWithMyVoice'));
  assert.ok(separadorJs.includes("'aps-voz-guide-v1'") || separadorJs.includes('aps-voz-guide-v1'));
  assert.ok(separadorJs.includes('voice-singer.html?guia=1'));
  assert.ok(separadorJs.includes("ensureStart('conversao')"), 'o clique confere a trava do opcional antes de navegar');
});

test('bateria por peças: seleção parcial entrega só as marcadas; MIDI fica fora da entrega de peças', () => {
  const boxes = [{ value: 'kick', checked: true }, { value: 'snare', checked: false }, { value: 'hihat', checked: true }];
  const document = {
    getElementById() { return { style: {}, value: '120', addEventListener() {}, classList: { add() {}, remove() {}, toggle() {} } }; },
    querySelectorAll(sel) { return String(sel).includes('.daw-sel') ? boxes : []; },
    querySelector() { return null; },
    createElement() { return new FakeEl('div'); },
    body: { append() {} }
  };
  const sandbox = { console, setTimeout, clearTimeout, document, location: { href: '' }, indexedDB: undefined };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  // só as funções da entrega são extraídas do arquivo real (a página inteira
  // exige o DOM completo); o recorte vai de selectedPieceIds a piecesDelivery.
  const ini = bateriaJs.indexOf('function selectedPieceIds()');
  const fim = bateriaJs.indexOf('async function sendPiecesToDaw');
  assert.ok(ini > 0 && fim > ini, 'as funções de seleção precisam existir no separador-bateria.js');
  vm.runInContext('var outputs={kick:{},snare:{},hihat:{}};var midiBlob={};const D={NAMES:{kick:"Bumbo",snare:"Caixa",hihat:"Chimbal"}};', sandbox);
  vm.runInContext(bateriaJs.slice(ini, fim), sandbox);
  assert.deepEqual(plain(sandbox.selectedPieceIds()), ['kick', 'hihat']);
  const d = sandbox.piecesDelivery(false);
  assert.deepEqual(plain(d.pieces.map(p => p.id)), ['kick', 'hihat']);
  assert.equal(d.midi, null, 'sem o botão de MIDI, a entrega de peças NÃO leva MIDI');
});

test('bateria por peças: sem caixas, vão todas (comportamento atual); tudo desmarcado entrega vazio para o envio barrar', () => {
  const mk = boxes => {
    const document = { getElementById() { return { style: {}, value: '120', addEventListener() {}, classList: { add() {}, remove() {}, toggle() {} } }; },
      querySelectorAll(sel) { return String(sel).includes('.daw-sel') ? boxes : []; }, querySelector() { return null; },
      createElement() { return new FakeEl('div'); }, body: { append() {} } };
    const sandbox = { console, setTimeout, clearTimeout, document, location: { href: '' } };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    const ini = bateriaJs.indexOf('function selectedPieceIds()');
    const fim = bateriaJs.indexOf('async function sendPiecesToDaw');
    vm.runInContext('var outputs={kick:{},snare:{}};var midiBlob=null;const D={NAMES:{kick:"Bumbo",snare:"Caixa"}};', sandbox);
    vm.runInContext(bateriaJs.slice(ini, fim), sandbox);
    return sandbox;
  };
  assert.deepEqual(plain(mk([]).piecesDelivery(false).pieces.map(p => p.id)), ['kick', 'snare']);
  const none = mk([{ value: 'kick', checked: false }, { value: 'snare', checked: false }]);
  assert.deepEqual(plain(none.piecesDelivery(false).pieces), []);
  assert.ok(bateriaJs.includes('Marque ao menos uma peça para enviar à DAW.'), 'o envio com tudo desmarcado avisa em vez de enviar vazio');
});

test('pinos: telas ligadas — Voz Studio com oferta/portões, planos com o cartão, separador com a trava, SW 4.0.40', () => {
  for (const s of ['auth-config.js', 'aps-plans.js', 'aps-pay.js', 'aps-voz-quota.js'])
    assert.ok(voiceHtml.includes(s), 'voice-singer.html precisa carregar ' + s);
  assert.ok(voiceHtml.includes('id="vozAssinarBtn"') && voiceHtml.includes('R$ 29,90/mês'), 'painel do opcional com o preço');
  assert.ok(voiceHtml.includes('id="apsVozQuotaLine"'), 'linha de saldo do opcional');
  assert.ok(voiceHtml.includes("vozGate('treino', 'createStatus')"), 'portão do treino');
  assert.ok(voiceHtml.includes("vozGate('conversao', 'convertStatus')"), 'portão da conversão');
  assert.ok(voiceHtml.includes('vozJobOps') && voiceHtml.includes('vozChargeFor'), 'débito no sucesso do job');
  assert.ok(voiceHtml.includes('aps-voz-guide-v1') && voiceHtml.includes("get('guia')"), 'ingestão da guia vinda do separador');
  assert.ok(planosHtml.includes('data-p="voz_studio_mensal"'), 'cartão do opcional em planos.html');
  assert.ok(planosHtml.includes('id="apsVozQuotaLine"') && planosHtml.includes('aps-voz-quota.js'), 'planos.html mostra o saldo do opcional');
  assert.ok(separadorHtml.includes('aps-voz-quota.js'), 'separador.html carrega a trava do opcional');
  assert.ok(swJs.includes("const CACHE='aps-shell-4.0.41'"), 'SW sobe para 4.0.41');
  assert.ok(swJs.includes("'aps-voz-quota.js'") && swJs.includes("'voice-singer.html'"), 'SW serve o módulo do opcional e a página do Voz Studio');
});
