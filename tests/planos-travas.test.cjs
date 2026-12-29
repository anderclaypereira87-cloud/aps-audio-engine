// Teste da correção de 28/12/2026 — travas de plano furadas.
// Auditoria na main: os módulos da DAW consultam APSPlan.allowed() com as
// chaves cifra.auto, voz.limpeza, instrumento.trocar, loops.biblioteca,
// reconhecimento, master.nota, gravacao.punch e compartilhar — mas NENHUMA
// delas existia no mapa de aps-plans.js, e allowed() trata chave desconhecida
// como 'free'. Resultado: todas essas travas estavam abertas e o aviso
// "Recurso do plano Pro" nunca aparecia (função de plano pago liberada para
// todo mundo). E onde o aviso existia no código, era um texto morto, sem
// caminho de upgrade. Correção: as 8 chaves entraram no mapa como 'pro' (é o
// plano que as próprias mensagens dos módulos declaram), nasceu o
// APSPlan.deny() — aviso visível com botão que leva DIRETO à cobrança do
// plano maior (APSCheckout.open quando o aps-pay.js está na página; senão,
// planos.html?plano=<tier>, que destaca o plano) — e os pontos de bloqueio
// passaram a chamá-lo (na DAW, inclusive ao marcar o punch-in).
// Rodar com: node tests/planos-travas.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const apsPlans = read('aps-plans.js');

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
}

function makeEnv() {
  const created = [];
  const document = {
    readyState: 'complete',
    head: new FakeEl('head'), body: new FakeEl('body'),
    createElement(tag) { const el = new FakeEl(tag); created.push(el); return el; },
    getElementById() { return null; },
    querySelectorAll() { return []; }, querySelector() { return null; },
    addEventListener() {}
  };
  const location = { search: '', href: 'https://apsaudio.com.br/daw.html', assigned: null, assign(u) { this.assigned = u; } };
  const sandbox = { console, document, location, setTimeout, clearTimeout };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(apsPlans, sandbox, { filename: 'aps-plans.js' });
  return { sandbox, created, location };
}

const GATE_FILES = ['aps-chords.js', 'aps-clean.js', 'aps-instrument.js', 'aps-loops.js', 'aps-recognize.js', 'aps-score.js', 'aps-share.js', 'daw.html'];
const PAID_KEYS = ['cifra.auto', 'voz.limpeza', 'instrumento.trocar', 'loops.biblioteca', 'reconhecimento', 'master.nota', 'gravacao.punch', 'compartilhar'];

test('toda chave consultada pelos módulos existe no mapa de planos (sem chave órfã = sem trava aberta)', () => {
  const { sandbox } = makeEnv();
  const features = sandbox.APS_PLANS.features;
  const checked = new Set();
  for (const f of GATE_FILES) {
    const src = read(f);
    for (const m of src.matchAll(/allowed\('([a-z0-9._-]+)'\)/g)) checked.add(m[1]);
  }
  assert.ok(checked.size >= 9, 'a auditoria precisa enxergar as chaves dos módulos');
  for (const key of checked)
    assert.ok(Object.prototype.hasOwnProperty.call(features, key), 'chave consultada mas FORA do mapa (trava aberta): ' + key);
});

test('as 8 funções vendidas como Pro estão travadas no Grátis e liberadas no Pro/Estúdio', () => {
  const { sandbox } = makeEnv();
  const A = sandbox.APSPlan;
  for (const plan of ['free', 'pro', 'estudio']) {
    A.setPlan(plan);
    for (const key of PAID_KEYS) {
      if (plan === 'free') assert.equal(A.allowed(key), false, key + ' deveria travar no Grátis');
      else assert.equal(A.allowed(key), true, key + ' deveria liberar no ' + plan);
    }
  }
  A.setPlan('free');
  assert.equal(A.allowed('exportar.mp3'), true, 'exportar MP3 continua grátis');
  assert.equal(A.allowed('separador.local'), true, 'separador local continua grátis');
  assert.equal(A.allowed('master.avancado'), false, 'recurso de Estúdio segue travado no Grátis');
  A.setPlan('pro');
  assert.equal(A.allowed('master.avancado'), false, 'recurso de Estúdio segue travado no Pro');
});

test('deny(): aviso visível com botão que abre DIRETO o checkout do plano maior (aps-pay.js na página)', () => {
  const { sandbox, created } = makeEnv();
  const abertos = [];
  sandbox.APSCheckout = { open: p => abertos.push(p) };
  sandbox.APSPlan.setPlan('free');
  assert.equal(sandbox.APSPlan.deny('voz.limpeza'), false);
  const textos = created.map(e => e.textContent);
  assert.ok(textos.includes('Recurso do plano Pro'), 'o aviso nomeia o plano necessário');
  const btn = created.find(e => e.textContent === 'Fazer upgrade para o Pro');
  assert.ok(btn, 'o aviso tem botão de upgrade');
  btn.click();
  assert.deepEqual(abertos, ['pro_mensal'], 'o botão abre o checkout do Pro mensal, sem página intermediária');
});

test('deny(): sem o checkout na página, o upgrade cai na página de planos já destacando o plano maior', () => {
  const { sandbox, created, location } = makeEnv();
  sandbox.APSPlan.setPlan('pro');
  sandbox.APSPlan.deny('master.avancado');
  const btn = created.find(e => e.textContent === 'Fazer upgrade para o Estúdio');
  assert.ok(btn, 'quem está no Pro vê o upgrade para o Estúdio');
  btn.click();
  assert.equal(location.assigned, './planos.html?plano=estudio');
});

test('deny(): recurso grátis não mostra aviso nenhum', () => {
  const { sandbox, created } = makeEnv();
  assert.equal(sandbox.APSPlan.deny('exportar.mp3'), false);
  assert.equal(created.length, 0);
});

test('pontos de bloqueio chamam o deny() (trava com saída) — DAW, loops, score e compartilhar', () => {
  assert.ok(read('aps-chords.js').includes("root.APSPlan.deny('cifra.auto')"));
  assert.ok(read('aps-clean.js').includes("root.APSPlan.deny('voz.limpeza')"));
  assert.ok(read('aps-instrument.js').includes("root.APSPlan.deny('instrumento.trocar')"));
  assert.ok(read('aps-score.js').includes("root.APSPlan.deny('master.nota')"));
  assert.ok(read('aps-loops.js').includes("root.APSPlan.deny('loops.biblioteca')"));
  assert.equal(read('aps-share.js').split("deny('compartilhar')").length - 1, 2, 'compartilhar música e compartilhar projeto mostram a saída');
  const daw = read('daw.html');
  assert.ok(daw.includes("APSPlan.deny('gravacao.punch')"), 'marcar o punch-in sem o plano mostra o aviso com upgrade');
  assert.ok(daw.includes("APSPlan.allowed('gravacao.punch')"), 'a trava do punch-in continua no fluxo de gravação');
});
