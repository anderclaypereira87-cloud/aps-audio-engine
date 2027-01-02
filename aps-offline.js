/* APS — Offline de verdade (02/01/2027).
   1) Carência do plano: quem já pagou e teve o plano CONFIRMADO pelo
      servidor continua usando os recursos LOCAIS por até 7 dias sem
      internet. A carência NÃO libera créditos nem recursos de nuvem:
      credits fica vazio e serverPlan não muda — checkout e cotas seguem
      decidindo só pelo status do servidor (tranca anti-fraude de
      26/12/2026 preservada).
   2) Fila de sincronização: projeto salvo offline entra na fila e sobe
      para a conta quando a internet voltar. */
(function (root) {
  'use strict';
  var GRACE_MS = 7 * 24 * 60 * 60 * 1000;
  var GRACE_KEY = 'aps_plan_grace_v1';
  var QUEUE_KEY = 'aps_sync_queue_v1';

  function storeOf(store) {
    if (store) return store;
    try { return root.localStorage; } catch (e) { return null; }
  }
  function readJSON(store, key, fallback) {
    var s = storeOf(store); if (!s) return fallback;
    try { var v = JSON.parse(s.getItem(key) || 'null'); return v == null ? fallback : v; }
    catch (e) { return fallback; }
  }
  function writeJSON(store, key, value) {
    var s = storeOf(store); if (!s) return false;
    try { s.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
  }

  /* Chamado SÓ com status vindo do servidor (/status). Plano pago ativo
     ou dono ganha carência; free/expirado apaga a carência. */
  function rememberPlan(status, store, now) {
    now = now || Date.now();
    var plan = status && status.plan;
    var paid = plan === 'pro' || plan === 'estudio' || plan === 'dono';
    if (!paid || (status.active === false && plan !== 'dono')) {
      var s = storeOf(store); if (s) { try { s.removeItem(GRACE_KEY); } catch (e) {} }
      return null;
    }
    var rec = { plan: plan === 'dono' ? 'estudio' : plan, owner: !!status.owner || plan === 'dono', at: now, exp: now + GRACE_MS };
    writeJSON(store, GRACE_KEY, rec);
    return rec;
  }
  function gracePlan(store, now) {
    now = now || Date.now();
    var rec = readJSON(store, GRACE_KEY, null);
    if (!rec || (rec.plan !== 'pro' && rec.plan !== 'estudio')) return null;
    if (!rec.exp || rec.exp < now || rec.at > now + 60000) return null;
    return rec;
  }
  /* Aplica a carência aos recursos locais. Não toca em serverPlan,
     credits nem addons: nuvem/cota/checkout continuam pelo servidor. */
  function applyGrace(plans, store, now) {
    var rec = gracePlan(store, now);
    if (!rec || !plans) return false;
    plans.currentPlan = rec.plan;
    plans.offlineGrace = true;
    plans.offlineGraceUntil = rec.exp;
    return true;
  }
  function clearGrace(store) {
    var s = storeOf(store); if (s) { try { s.removeItem(GRACE_KEY); } catch (e) {} }
  }

  /* ---- Fila de sincronização de projetos ---- */
  function queueList(store) {
    var q = readJSON(store, QUEUE_KEY, []);
    return Array.isArray(q) ? q.filter(function (x) { return x && x.id; }) : [];
  }
  function queueAdd(entry, store, now) {
    if (!entry || !entry.id) return queueList(store);
    var q = queueList(store).filter(function (x) { return x.id !== entry.id; });
    q.push({ id: String(entry.id), name: String(entry.name || 'Projeto'), at: now || Date.now() });
    writeJSON(store, QUEUE_KEY, q);
    return q;
  }
  function queueRemove(id, store) {
    var q = queueList(store).filter(function (x) { return x.id !== String(id); });
    writeJSON(store, QUEUE_KEY, q);
    return q;
  }
  /* Sobe a fila em ordem. getProject(id) -> {rec, blob}; upload(rec, blob)
     -> truthy quando guardou na nuvem. Falha mantém o item na fila. */
  async function queueFlush(getProject, upload, store) {
    var done = [], pending = [];
    for (var item of queueList(store)) {
      try {
        var got = await getProject(item.id);
        if (!got || !got.blob) { queueRemove(item.id, store); continue; }
        var ok = await upload(got.rec || got, got.blob);
        if (ok) { queueRemove(item.id, store); done.push(item.id); }
        else pending.push(item.id);
      } catch (e) { pending.push(item.id); }
    }
    return { done: done, pending: pending };
  }

  var api = {
    GRACE_MS: GRACE_MS, GRACE_KEY: GRACE_KEY, QUEUE_KEY: QUEUE_KEY,
    rememberPlan: rememberPlan, gracePlan: gracePlan, applyGrace: applyGrace,
    clearGrace: clearGrace, queueList: queueList, queueAdd: queueAdd,
    queueRemove: queueRemove, queueFlush: queueFlush
  };
  root.APSOffline = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
