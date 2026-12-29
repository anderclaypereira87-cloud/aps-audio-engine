// Teste da frente de 29/12/2026 — cobrança do Maestro ligada à cota
// 'musicas' dos planos (decisão do dono de 28/12/2026, REVOGANDO a de
// "Maestro sem cobrança").
// Desenho: Grátis = 2 usos de degustação no total (contador local por
// conta, porque o Worker não concede cota ao free); Pro = 20/mês e
// Estúdio = 60/mês pelos créditos que o Worker aps-pagamentos já concede
// (GET /status, POST /consume {type:'musicas'} — Worker intocado).
// Conferir ANTES de gerar, debitar DEPOIS do sucesso; dono nunca;
// análise de referência NÃO consome; tetos globais do Worker do Lyria
// (20/dia, 15/dia) intactos por cima.
// Rodar com: node tests/maestro-cobranca.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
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

/* APSPay falso com o contrato REAL do Worker aps-pagamentos. */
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

function fakeStorage() {
  const m = new Map();
  return {
    getItem(k) { return m.has(k) ? m.get(k) : null; },
    setItem(k, v) { m.set(k, String(v)); },
    removeItem(k) { m.delete(k); },
    _map: m
  };
}

function quotaEnv({ pay, plan, checkout, storage } = {}) {
  const created = [];
  const document = {
    readyState: 'complete',
    head: new FakeEl('head'), body: new FakeEl('body'),
    createElement(tag) { const el = new FakeEl(tag); created.push(el); return el; },
    getElementById() { return null; },
    querySelectorAll() { return []; }, querySelector() { return null; },
    addEventListener() {}
  };
  const location = { search: '', href: 'https://apsaudio.com.br/musica-ia.html', assigned: null, assign(u) { this.assigned = u; } };
  const localStorage = storage || fakeStorage();
  const sandbox = { console, document, location, localStorage, setTimeout, clearTimeout, APSPay: pay || null };
  sandbox.window = sandbox;
  sandbox.APSPlan = plan || { deny() {} };
  if (checkout) sandbox.APSCheckout = checkout;
  vm.createContext(sandbox);
  vm.runInContext(read('aps-maestro-quota.js'), sandbox, { filename: 'aps-maestro-quota.js' });
  return { sandbox, created, location, localStorage, Q: sandbox.APSMaestroQuota };
}

const stFree = (mus = 0, extra = {}) => ({ plan: 'free', active: true, credits: { musicas: mus }, ...extra });
const stPro = (mus, extra = {}) => ({ plan: 'pro', active: true, credits: { musicas: mus, separacoes: 8 }, ...extra });
const consumeCalls = pay => pay.calls.filter(c => c.p === '/consume');

test('decide(): matriz dono/anon/indisponível/expirado/servidor/degustação/sem cota', () => {
  const { Q } = quotaEnv({});
  assert.deepEqual(plain(Q.decide({ kind: 'owner' })), { allow: true, reason: 'owner', mode: 'owner' });
  assert.equal(Q.decide({ kind: 'anon' }).reason, 'login');
  assert.equal(Q.decide({ kind: 'unavailable' }).reason, 'unavailable');
  assert.equal(Q.decide(null).reason, 'unavailable');
  assert.deepEqual(plain(Q.decide({ kind: 'ok', plan: 'pro', active: false, remaining: 8 })), { allow: false, reason: 'expired', plan: 'pro' });
  assert.deepEqual(plain(Q.decide({ kind: 'ok', plan: 'pro', active: true, remaining: 3 })), { allow: true, reason: 'quota', mode: 'server', remaining: 3 });
  assert.deepEqual(plain(Q.decide({ kind: 'ok', plan: 'free', active: true, remaining: 0, trialUsed: 0 })), { allow: true, reason: 'trial', mode: 'trial', remaining: 2 });
  assert.deepEqual(plain(Q.decide({ kind: 'ok', plan: 'free', active: true, remaining: 0, trialUsed: 1 })), { allow: true, reason: 'trial', mode: 'trial', remaining: 1 });
  assert.deepEqual(plain(Q.decide({ kind: 'ok', plan: 'free', active: true, remaining: 0, trialUsed: 2 })), { allow: false, reason: 'quota', plan: 'free' });
  assert.deepEqual(plain(Q.decide({ kind: 'ok', plan: 'pro', active: true, remaining: 0 })), { allow: false, reason: 'quota', plan: 'pro' });
  assert.deepEqual(plain(Q.decide({ kind: 'ok', plan: 'estudio', active: true, remaining: 0 })), { allow: false, reason: 'quota', plan: 'estudio' });
  // Crédito de música no servidor tem prioridade até no Grátis (ex.: pacote comprado).
  assert.deepEqual(plain(Q.decide({ kind: 'ok', plan: 'free', active: true, remaining: 5, trialUsed: 2 })), { allow: true, reason: 'quota', mode: 'server', remaining: 5 });
});

test('Grátis: gera 2 (degustação) e bloqueia na 3ª com upgrade para o Pro — sem tocar no /consume', async () => {
  const denied = [];
  const pay = fakePay({ email: 'aluna@example.com', status: stFree(0) });
  const { Q, localStorage } = quotaEnv({ pay, plan: { deny: f => denied.push(f) } });

  assert.equal((await Q.ensureStart()).ok, true, '1º uso da degustação passa');
  assert.deepEqual(plain(await Q.chargeGeneration()), { charged: true, trial: true });
  assert.equal((await Q.ensureStart()).ok, true, '2º uso da degustação passa');
  assert.deepEqual(plain(await Q.chargeGeneration()), { charged: true, trial: true });
  assert.equal(localStorage.getItem('aps-maestro-trial-v1:aluna@example.com'), '2', 'os 2 usos ficaram contados na conta');

  const blocked = await Q.ensureStart();
  assert.equal(blocked.ok, false, '3º uso não passa');
  assert.equal(blocked.reason, 'quota');
  assert.deepEqual(denied, ['maestro.gerar'], 'Grátis esgotado cai no upgrade para o Pro');
  assert.equal(consumeCalls(pay).length, 0, 'degustação nunca chama o /consume');
});

test('Pro: geração bem-sucedida debita 1 da cota do servidor (20 → 19)', async () => {
  let saldo = 20;
  const pay = fakePay({ email: 'pro@example.com', status: stPro(20) });
  pay.api = async (p, m, body) => {
    pay.calls.push({ p, m, body });
    if (p === '/status') return stPro(saldo);
    if (p === '/consume') {
      assert.equal(body.type, 'musicas', 'o débito é na cota de músicas');
      if (saldo < 1) throw new Error('sem créditos');
      saldo--; return { ok: true, remaining: saldo };
    }
    throw new Error('rota inesperada ' + p);
  };
  const { Q } = quotaEnv({ pay });
  const gate = await Q.ensureStart();
  assert.equal(gate.ok, true); assert.equal(gate.mode, 'server');
  assert.deepEqual(plain(await Q.chargeGeneration()), { charged: true, remaining: 19 });
  assert.equal(saldo, 19);
  assert.equal(consumeCalls(pay).length, 1, 'um débito por geração');
});

test('falha na geração NÃO debita: sem chargeGeneration, nenhum /consume; e débito sem portão não acontece', async () => {
  const pay = fakePay({ email: 'pro@example.com', status: stPro(20) });
  const { Q } = quotaEnv({ pay });
  // Débito sem ensureStart antes: não debita às cegas.
  assert.deepEqual(plain(await Q.chargeGeneration()), { charged: true, skipped: true });
  // Portão aberto e geração FALHOU (a tela não chama o débito no erro):
  assert.equal((await Q.ensureStart()).ok, true);
  assert.equal(consumeCalls(pay).length, 0, 'nada debitado enquanto a geração não tem sucesso');
});

test('Pro sem cota → upgrade para o Estúdio; assinatura expirada → renovação do próprio plano', async () => {
  const denied = [];
  const pro = quotaEnv({ pay: fakePay({ status: stPro(0) }), plan: { deny: f => denied.push(f) } });
  assert.equal((await pro.Q.ensureStart()).reason, 'quota');
  assert.deepEqual(denied, ['maestro.gerar.extra']);

  const exp = quotaEnv({ pay: fakePay({ status: stPro(8, { active: false }) }), plan: { deny: f => denied.push(f) } });
  assert.equal((await exp.Q.ensureStart()).reason, 'expired');
  assert.deepEqual(denied, ['maestro.gerar.extra', 'maestro.gerar']);
});

test('Estúdio sem cota: aviso honesto de fim de ciclo — sem deny, sem pacote avulso de músicas', async () => {
  const denied = [], opened = [];
  const { Q, created } = quotaEnv({
    pay: fakePay({ status: { plan: 'estudio', active: true, credits: { musicas: 0 } } }),
    plan: { deny: f => denied.push(f) },
    checkout: { open: p => opened.push(p) }
  });
  const r = await Q.ensureStart();
  assert.equal(r.ok, false); assert.equal(r.reason, 'quota');
  assert.deepEqual(denied, [], 'Estúdio não tem plano maior: nada de deny');
  assert.deepEqual(opened, [], 'nenhum checkout é aberto');
  assert.ok(created.some(e => /Músicas do plano acabaram/.test(e.textContent || '')), 'mostra o aviso honesto');
  assert.ok(!created.some(e => /Comprar/.test(e.textContent || '')), 'nenhum pacote avulso de músicas é oferecido');
});

test('dono: nunca bloqueado nem debitado (plano dono e e-mail do dono)', async () => {
  const pay = fakePay({ status: { plan: 'dono', active: true, credits: {} } });
  const { Q } = quotaEnv({ pay });
  assert.equal((await Q.ensureStart()).ok, true);
  assert.deepEqual(plain(await Q.chargeGeneration()), { charged: true, waived: 'owner' });
  assert.equal(consumeCalls(pay).length, 0);

  const pay2 = fakePay({ email: 'anderclay.pereira87@gmail.com', statusError: new Error('não autenticado') });
  const env2 = quotaEnv({ pay: pay2 });
  const st = await env2.Q.fetchState();
  assert.equal(st.kind, 'owner');
  assert.equal(pay2.calls.length, 0, 'nem o /status é chamado para o dono');
});

test('sem login: gerar bloqueia pedindo para entrar, com a saída visível', async () => {
  const pay = fakePay({ token: null, email: null });
  const { Q, created } = quotaEnv({ pay });
  const r = await Q.ensureStart();
  assert.equal(r.ok, false); assert.equal(r.reason, 'login');
  assert.ok(created.some(e => e.textContent === 'Entrar na minha conta'), 'mostra a saída de login, nunca em silêncio');
  assert.equal(consumeCalls(pay).length, 0);
});

test('servidor de planos fora do ar: bloqueia com aviso honesto, sem empurrar compra', async () => {
  const denied = [];
  const pay = fakePay({ statusError: new TypeError('Failed to fetch') });
  const { Q, created } = quotaEnv({ pay, plan: { deny: f => denied.push(f) } });
  const r = await Q.ensureStart();
  assert.equal(r.ok, false); assert.equal(r.reason, 'unavailable');
  assert.deepEqual(denied, [], 'indisponibilidade não vira empurrão de compra');
  assert.ok(created.some(e => /Não foi possível verificar/.test(e.textContent || '')), 'aviso honesto de indisponibilidade');
});

test('corrida no débito (402 sem créditos): a música já entregue é do usuário, sem loop', async () => {
  const pay = fakePay({ status: stPro(1), onConsume: () => { throw new Error('sem créditos'); } });
  const { Q } = quotaEnv({ pay });
  assert.equal((await Q.ensureStart()).ok, true);
  assert.deepEqual(plain(await Q.chargeGeneration()), { charged: true, unpaid: true });
});

test('balanceText(): saldo visível e honesto por estado', () => {
  const { Q } = quotaEnv({});
  assert.match(Q.balanceText({ kind: 'owner' }), /ilimitadas/);
  assert.match(Q.balanceText({ kind: 'ok', plan: 'pro', remaining: 7 }), /restantes: 7 · plano Pro/);
  assert.match(Q.balanceText({ kind: 'ok', plan: 'estudio', remaining: 60 }), /restantes: 60 · plano Estúdio/);
  assert.match(Q.balanceText({ kind: 'ok', plan: 'free', remaining: 0, trialUsed: 0 }), /Degustação grátis do Maestro: 2 de 2/);
  assert.match(Q.balanceText({ kind: 'ok', plan: 'free', remaining: 0, trialUsed: 2 }), /Degustação grátis do Maestro: 0 de 2/);
  assert.match(Q.balanceText({ kind: 'anon' }), /Entre na sua conta/);
  assert.equal(Q.balanceText({ kind: 'unavailable' }), '');
});

/* ---------- Pinos estáticos: tela, Lyria, biblioteca, tetos ---------- */
test('pinos: musica-ia.html carrega planos/cota antes do Lyria e mostra o saldo', () => {
  const html = read('musica-ia.html');
  const iPlans = html.indexOf('./aps-plans.js'), iPay = html.indexOf('./aps-pay.js');
  const iQuota = html.indexOf('./aps-maestro-quota.js'), iLyria = html.indexOf('./aps-lyria.js?v=460');
  assert.ok(iPlans > -1 && iPlans < iPay, 'aps-plans.js vem antes do aps-pay.js');
  assert.ok(iQuota > iPay && iLyria > iQuota, 'o módulo de cota carrega antes do Lyria');
  assert.ok(html.includes('id="apsMaestroQuotaLine"'), 'a tela mostra o saldo de músicas');
  assert.ok(html.includes('20 gerações e 15 análises por dia'), 'o texto dos tetos globais segue na tela');
});

test('pinos: aps-lyria.js — portão antes de gerar, débito só no sucesso, análise livre, biblioteca sem débito', () => {
  const src = read('aps-lyria.js');
  const gerar = src.slice(src.indexOf('async function gerar()'), src.indexOf('// Duração da música recém-gerada'));
  const iGate = gerar.indexOf('APSMaestroQuota');
  const iFetch = gerar.indexOf("fetch(API_BASE + '/gerar'");
  assert.ok(iGate > -1 && iFetch > -1 && iGate < iFetch, 'a conferência vem antes de qualquer chamada de geração');
  const iApply = gerar.indexOf('applyGenerated(data');
  const iCharge = gerar.indexOf('.then(() => chargeMaestroQuota()');
  assert.ok(iApply > -1 && iCharge > iApply, 'o débito vem depois da entrega da música');
  const analisar = src.slice(src.indexOf('async function analisar()'), src.indexOf('async function applyGenerated'));
  assert.ok(!analisar.includes('APSMaestroQuota'), 'a análise de referência NÃO consome cota');
  assert.ok(src.includes('APSMaestroQuota.renderBalance') || src.includes('renderBalance()'), 'o saldo é exibido na abertura da tela');
  assert.ok(!read('aps-maestro-library.js').includes('APSMaestroQuota'), 'reabrir/baixar da biblioteca não debita de novo');
});

test('pinos: chaves de upgrade no mapa de planos e tetos globais intactos no Worker do Lyria', () => {
  const plans = read('aps-plans.js');
  assert.ok(plans.includes("'maestro.gerar': 'pro'"), 'Grátis esgotado → upgrade Pro');
  assert.ok(plans.includes("'maestro.gerar.extra': 'estudio'"), 'Pro esgotado → upgrade Estúdio');
  const lib = read('workers/aps-lyria/lib.js');
  assert.ok(lib.includes('DAILY_GLOBAL = 20'), 'teto global de 20 gerações/dia intacto');
  assert.ok(lib.includes('REF_DAILY = 15'), 'teto de 15 análises/dia intacto');
  const sw = read('sw.js');
  assert.ok(sw.includes('aps-shell-4.0.31') && sw.includes("'aps-maestro-quota.js'") && sw.includes("'aps-quota.js'"), 'SW novo serve os dois módulos de cota');
});
