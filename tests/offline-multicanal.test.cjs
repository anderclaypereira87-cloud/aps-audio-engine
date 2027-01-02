/* APS — Offline de verdade + gravação multicanal (02/01/2027).
   Roda: node tests/offline-multicanal.test.cjs */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
let pass = 0;
const ok = (cond, name) => { assert(cond, name); pass++; console.log('PASS', name); };

const O = require(path.join(root, 'aps-offline.js'));
const store = () => { const m = new Map(); return { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; };
const now = 1800000000000;

/* Carência: só plano pago confirmado pelo servidor, 7 dias, só local. */
let s = store();
O.rememberPlan({ plan: 'estudio', active: true }, s, now);
ok(O.gracePlan(s, now + 6 * 864e5).plan === 'estudio', 'carência vale no 6º dia');
ok(O.gracePlan(s, now + 8 * 864e5) === null, 'carência expira depois de 7 dias');
const plans = { currentPlan: 'free', serverPlan: 'free', credits: {}, planActive: false };
ok(O.applyGrace(plans, s, now + 864e5) && plans.currentPlan === 'estudio', 'carência libera recurso local');
ok(plans.serverPlan === 'free' && Object.keys(plans.credits).length === 0, 'carência NÃO libera nuvem/crédito (serverPlan intacto)');
s = store(); O.rememberPlan({ plan: 'free', active: false }, s, now);
ok(O.gracePlan(s, now) === null, 'free não ganha carência');
s = store(); O.rememberPlan({ plan: 'pro', active: false }, s, now);
ok(O.gracePlan(s, now) === null, 'plano expirado não ganha carência');
s = store(); O.rememberPlan({ plan: 'dono', active: true, owner: true }, s, now);
ok(O.gracePlan(s, now).plan === 'estudio', 'dono entra como Estúdio na carência');

/* Fila de sincronização. */
(async () => {
  s = store();
  O.queueAdd({ id: 'a', name: 'A' }, s, now);
  O.queueAdd({ id: 'b', name: 'B' }, s, now);
  O.queueAdd({ id: 'a', name: 'A2' }, s, now);
  ok(O.queueList(s).length === 2, 'fila não duplica projeto');
  const up = [];
  const out = await O.queueFlush(async id => ({ rec: { id }, blob: {} }),
    async rec => { up.push(rec.id); return rec.id === 'b' || up.length > 1; }, s);
  ok(out.done.length === 2 && O.queueList(s).length === 0, 'fila sobe e esvazia quando a internet volta');
  O.queueAdd({ id: 'c', name: 'C' }, s, now);
  const out2 = await O.queueFlush(async id => ({ rec: { id }, blob: {} }), async () => false, s);
  ok(out2.pending.length === 1 && O.queueList(s).length === 1, 'falha mantém projeto na fila');

  /* Service worker: shell completo + runtime sob demanda. */
  const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  ok(sw.includes("aps-shell-4.0.42"), 'cache novo força atualização');
  for (const f of ['daw.html', 'index.html', 'partitura-pro.html', 'aps-multicanal.js', 'aps-offline.js',
    'aps-fx-rack.js', 'aps-autopitch.js', 'aps-eq-grafico.js', 'aps-mastering.js', 'login.html',
    'aps-daw-separator.js', 'editor-video.html', 'ao-vivo.html', 'manifest.json'])
    ok(sw.includes('"' + f + '"'), 'shell offline inclui ' + f);
  ok(sw.includes('aps-runtime-v1') && sw.includes("'kits/'") && sw.includes("'ir-assets/'"),
    'kits/gabinetes guardados sob demanda após primeiro uso');

  /* DAW: banda ao vivo ligada, partitura e conta intactas. */
  const daw = fs.readFileSync(path.join(root, 'daw.html'), 'utf8');
  ok(daw.includes('Banda ao vivo') && daw.includes('aps-multicanal.js'), 'DAW com painel Banda ao vivo');
  ok(daw.includes('aps-offline.js'), 'DAW carrega módulo offline');
  const idx = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  ok(idx.includes('Criar conta grátis') && idx.includes('Partituras'), 'inicial mantém Criar conta grátis e Partituras');

  console.log('\n' + pass + ' PASS / 0 FAIL');
})().catch(e => { console.error(e); process.exit(1); });
