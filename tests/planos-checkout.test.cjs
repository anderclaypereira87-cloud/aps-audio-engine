// Teste da correção de 28/12/2026 — planos.html: escolher o plano não levava
// ao pagamento. Causa: os botões "Assinar" (button[data-p]) existiam SEM
// nenhum handler em página nenhuma — aps-plans.js só define a tabela de
// planos/recursos e aps-pay.js só sabia consultar status; a rota POST
// /checkout do Worker aps-pagamentos (que define o valor pela própria tabela)
// não era chamada por nenhuma tela. A correção liga os botões em aps-pay.js:
// tocar no plano abre DIRETO o checkout daquele plano (sem página
// intermediária) e, na confirmação, chama /checkout e segue para a página de
// pagamento do Asaas (invoiceUrl). O navegador NÃO envia valor — quem define
// o preço é o Worker. Guarda (só com o status vindo do servidor, a tranca de
// 26/12/2026): o dono (plano 'dono', flag owner ou o e-mail do dono, mesma
// regra de aps-auth.js) nunca entra em cobrança, e quem já tem o plano (ou um
// maior) ativo também não.
// Rodar com: node tests/planos-checkout.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const planosHtml = fs.readFileSync(path.join(root, 'planos.html'), 'utf8');
const apsPlans = fs.readFileSync(path.join(root, 'aps-plans.js'), 'utf8');
const apsPay = fs.readFileSync(path.join(root, 'aps-pay.js'), 'utf8');
const swJs = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');

class FakeEl {
  constructor(tag) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.children = []; this.dataset = {}; this.style = {};
    this.textContent = ''; this.value = ''; this.disabled = false;
    this.listeners = {};
    this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  }
  appendChild(c) { this.children.push(c); return c; }
  addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
  remove() { this.removed = true; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  closest() { return null; }
  scrollIntoView() {}
  click() { (this.listeners.click || []).forEach(fn => fn({ preventDefault() {} })); }
}

function makeEnv({ statusBody, token } = {}) {
  const created = [];
  const buttons = ['pro_mensal', 'pro_anual', 'estudio_mensal', 'estudio_anual'].map(p => {
    const b = new FakeEl('button'); b.dataset.p = p; return b;
  });
  const listeners = {};
  const store = new Map();
  if (token) store.set('aps_pay_token', token);
  const fetchCalls = [];
  const document = {
    readyState: 'loading',
    head: new FakeEl('head'), body: new FakeEl('body'),
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    createElement(tag) { const el = new FakeEl(tag); created.push(el); return el; },
    querySelectorAll(sel) { return sel === '[data-p]' ? buttons : []; },
    querySelector() { return null; }
  };
  const localStorage = {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k)
  };
  const fetch = async (url, opts = {}) => {
    fetchCalls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : null });
    if (String(url).endsWith('/status')) return { ok: true, status: 200, json: async () => statusBody || { plan: 'free', credits: {}, active: false } };
    if (String(url).endsWith('/checkout')) return { ok: true, status: 200, json: async () => ({ payment: { id: 'pay_teste', status: 'PENDING', invoiceUrl: 'https://www.asaas.com/i/pay_teste' } }) };
    return { ok: false, status: 404, json: async () => ({ error: 'não encontrado' }) };
  };
  const location = { search: '', href: 'https://apsaudio.com.br/planos.html', assigned: null, assign(u) { this.assigned = u; } };
  const sandbox = { console, URLSearchParams, URL, setTimeout, clearTimeout, document, localStorage, fetch, location };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(apsPlans, sandbox, { filename: 'aps-plans.js' });
  vm.runInContext(apsPay, sandbox, { filename: 'aps-pay.js' });
  return { sandbox, buttons, listeners, created, fetchCalls, document };
}
const tick = () => new Promise(r => setTimeout(r, 15));
const FORM = { name: 'Maria Teste', email: 'maria@example.com', cpf: '123.456.789-09', phone: '81 99999-0000', cep: '51020-030', billingType: 'PIX' };

test('página de planos: 4 botões de assinatura com as chaves dos produtos do Worker', () => {
  for (const p of ['pro_mensal', 'pro_anual', 'estudio_mensal', 'estudio_anual'])
    assert.ok(planosHtml.includes('data-p="' + p + '"'), 'falta o botão ' + p);
  assert.ok(planosHtml.includes('./aps-pay.js'), 'planos.html precisa carregar aps-pay.js');
  assert.ok(apsPay.includes("'/checkout'"), 'aps-pay.js precisa chamar a rota /checkout do Worker');
});

test('catálogo do checkout: planos e preços batem com a tabela do Worker em produção', () => {
  const { sandbox } = makeEnv();
  const P = sandbox.APS_CHECKOUT_PRODUCTS;
  assert.equal(P.pro_mensal.plan, 'pro'); assert.match(P.pro_mensal.price, /19,90/);
  assert.equal(P.pro_anual.plan, 'pro'); assert.match(P.pro_anual.price, /199/);
  assert.equal(P.estudio_mensal.plan, 'estudio'); assert.match(P.estudio_mensal.price, /49,90/);
  assert.equal(P.estudio_anual.plan, 'estudio'); assert.match(P.estudio_anual.price, /499/);
});

test('ligação: DOMContentLoaded liga os botões e o toque abre o checkout do plano tocado', async () => {
  const env = makeEnv();
  const abertos = [];
  env.sandbox.APSCheckout.open = p => abertos.push(p);
  (env.listeners.DOMContentLoaded || []).forEach(fn => fn());
  env.buttons[0].click();
  env.buttons[3].click();
  assert.deepEqual(abertos, ['pro_mensal', 'estudio_anual']);
});

test('guarda: dono nunca entra em cobrança (plano dono, flag owner ou e-mail do dono)', () => {
  const { sandbox } = makeEnv();
  const g = (p, ctx) => sandbox.APSCheckout.guard(p, ctx);
  assert.equal(g('pro_mensal', { serverPlan: 'dono' }).reason, 'dono');
  assert.equal(g('estudio_anual', { planName: 'dono' }).reason, 'dono');
  assert.equal(g('pro_mensal', { serverPlan: 'free', owner: true }).reason, 'dono');
  assert.equal(g('pro_mensal', { serverPlan: 'free', email: 'anderclay.pereira87@gmail.com' }).reason, 'dono');
  assert.equal(g('pro_mensal', { serverPlan: 'free', email: 'outra@example.com' }).ok, true);
});

test('guarda: quem já tem o plano (ou maior) ativo não é cobrado de novo; expirado pode renovar', () => {
  const { sandbox } = makeEnv();
  const g = (p, ctx) => sandbox.APSCheckout.guard(p, ctx);
  assert.equal(g('pro_mensal', { serverPlan: 'estudio', planActive: true }).reason, 'ja-tem');
  assert.equal(g('estudio_mensal', { serverPlan: 'estudio', planActive: true }).reason, 'ja-tem');
  assert.equal(g('pro_anual', { serverPlan: 'pro', planActive: true }).reason, 'ja-tem');
  assert.equal(g('estudio_mensal', { serverPlan: 'pro', planActive: true }).ok, true, 'upgrade Pro→Estúdio é permitido');
  assert.equal(g('estudio_mensal', { serverPlan: 'estudio', planActive: false }).ok, true, 'assinatura expirada pode renovar');
  assert.equal(g('pro_mensal', { serverPlan: 'free' }).ok, true);
  assert.equal(g('produto_que_nao_existe', { serverPlan: 'free' }).ok, false);
});

test('payload: sem valor (quem precifica é o Worker), CPF só com dígitos, cartão só quando é cartão', () => {
  const { sandbox } = makeEnv();
  const pix = sandbox.APSCheckout.buildPayload('pro_mensal', FORM);
  assert.equal(pix.product, 'pro_mensal');
  assert.equal(pix.cpf, '12345678909');
  assert.equal(pix.billingType, 'PIX');
  assert.ok(!('creditCard' in pix), 'Pix não leva dados de cartão');
  assert.ok(!('value' in pix), 'o navegador NUNCA envia o valor da cobrança');
  const cc = sandbox.APSCheckout.buildPayload('estudio_anual', { ...FORM, billingType: 'CREDIT_CARD', creditCard: { number: '4111 1111 1111 1111', holderName: 'MARIA TESTE', expiry: '03/31', ccv: '123' } });
  assert.equal(cc.creditCard.number, '4111111111111111');
  assert.equal(cc.creditCard.expiryMonth, '03');
  assert.equal(cc.creditCard.expiryYear, '2031');
});

test('validação: CPF/e-mail inválidos barram antes de qualquer chamada', () => {
  const { sandbox } = makeEnv();
  assert.match(sandbox.APSCheckout.validate('pro_mensal', { ...FORM, cpf: '123' }), /CPF/);
  assert.match(sandbox.APSCheckout.validate('pro_mensal', { ...FORM, email: 'sem-arroba' }), /e-mail/);
  assert.equal(sandbox.APSCheckout.validate('pro_mensal', FORM), null);
});

test('próxima ação: Pix/boleto vão para a página do Asaas; cartão confirmado fica na página', () => {
  const { sandbox } = makeEnv();
  const n = p => sandbox.APSCheckout.nextAction(p);
  const red = n({ status: 'PENDING', invoiceUrl: 'https://www.asaas.com/i/x' });
  assert.equal(red.action, 'redirect'); assert.equal(red.url, 'https://www.asaas.com/i/x');
  assert.equal(n({ status: 'CONFIRMED' }).action, 'confirmado');
  assert.equal(n({ status: 'RECEIVED' }).action, 'confirmado');
  assert.equal(n(null).action, 'erro');
  assert.equal(n({}).action, 'erro');
});

test('fluxo: pessoa no Grátis escolhe o Pro → 1 chamada ao /checkout e destino é a página de pagamento', async () => {
  const env = makeEnv({ token: 'tok-teste', statusBody: { plan: 'free', credits: {}, active: false } });
  const r = await env.sandbox.APSCheckout.submit('pro_mensal', FORM);
  assert.equal(r.action, 'redirect');
  assert.equal(r.url, 'https://www.asaas.com/i/pay_teste');
  const checkouts = env.fetchCalls.filter(c => c.url.endsWith('/checkout'));
  assert.equal(checkouts.length, 1, 'exatamente uma cobrança é criada');
  assert.equal(checkouts[0].method, 'POST');
  assert.equal(checkouts[0].body.product, 'pro_mensal');
  assert.ok(!('value' in checkouts[0].body));
});

test('fluxo: dono (status do servidor = dono) é bloqueado ANTES de qualquer cobrança', async () => {
  const env = makeEnv({ token: 'tok-dono', statusBody: { plan: 'dono', credits: {}, active: true, owner: true } });
  const r = await env.sandbox.APSCheckout.submit('estudio_anual', FORM);
  assert.equal(r.action, 'bloqueado');
  assert.equal(r.reason, 'dono');
  assert.equal(env.fetchCalls.filter(c => c.url.endsWith('/checkout')).length, 0, 'nenhuma cobrança pode ser criada para o dono');
});

test('fluxo: assinante Estúdio ativo tocando no Pro é bloqueado como "já tem"', async () => {
  const env = makeEnv({ token: 'tok-est', statusBody: { plan: 'estudio', credits: {}, active: true } });
  const r = await env.sandbox.APSCheckout.submit('pro_mensal', FORM);
  assert.equal(r.action, 'bloqueado');
  assert.equal(r.reason, 'ja-tem');
  assert.equal(env.fetchCalls.filter(c => c.url.endsWith('/checkout')).length, 0);
});

test('diálogo: tocar no plano abre o checkout daquele plano, com campo de CPF', async () => {
  const env = makeEnv({ token: 'tok-teste', statusBody: { plan: 'free', credits: {}, active: false } });
  env.sandbox.APSCheckout.open('estudio_mensal');
  await tick();
  const textos = env.created.map(e => e.textContent);
  assert.ok(textos.includes('APS Estúdio — mensal'), 'o diálogo é do plano escolhido');
  assert.ok(textos.includes('R$ 49,90/mês'));
  assert.ok(env.created.some(e => e.dataset && e.dataset.k === 'cpf'), 'o checkout pede o CPF que a cobrança exige');
});

test('diálogo: para o dono, abre só o aviso de conta vitalícia (sem formulário de cobrança)', async () => {
  const env = makeEnv({ token: 'tok-dono', statusBody: { plan: 'dono', credits: {}, active: true, owner: true } });
  env.sandbox.APSCheckout.open('pro_mensal');
  await tick();
  const textos = env.created.map(e => e.textContent);
  assert.ok(textos.includes('Conta do dono'));
  assert.ok(!env.created.some(e => e.dataset && e.dataset.k === 'cpf'), 'dono nunca vê formulário de cobrança');
});

test('sw.js: cache novo (4.0.34) e arquivos do checkout continuam no shell', () => {
  assert.ok(swJs.includes("aps-shell-4.0.34"), 'a versão do cache precisa subir para o celular pegar a correção');
  assert.ok(swJs.includes("'aps-pay.js'") && swJs.includes("'planos.html'"));
});
