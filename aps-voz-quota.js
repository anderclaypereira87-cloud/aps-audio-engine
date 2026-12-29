/* APS — Voz Studio como OPCIONAL pago (frente de 29/12/2026).
   Decisão do dono: o Voz Studio (clonagem de voz: treino + conversão)
   entra como add-on de assinatura mensal de R$ 29,90/mês sobre QUALQUER
   plano — o preço foi FECHADO por Muse por delegação expressa do dono
   ("você fecha o valor"), no valor sugerido e apresentado a ele antes:
   R$ 29,90/mês com 1 voz treinada e 10 conversões por ciclo.

   O contrato é o das frentes de cotas (aps-quota.js / aps-maestro-quota.js),
   com o Worker aps-pagamentos adaptado para opcionais:
   - o produto 'voz_studio_mensal' (kind 'addon') NÃO troca o plano de
     ninguém: o Worker guarda a validade em u.addons.voz e concede, uma vez
     por ciclo, os créditos 'voz_treinos' (1) e 'voz_conversoes' (10);
   - GET /status devolve credits + addons.voz {active, expires_at};
   - POST /consume {type} debita — e o Worker só aceita os tipos de voz
     com o opcional ATIVO (crédito parado com o opcional vencido não gasta).

   Regras desta trava (nunca em silêncio):
   - ensureStart(op): conferir ANTES de treinar/converter. Sem o opcional
     ativo → bloqueio com o botão de compra do opcional (APSCheckout do
     produto 'voz_studio_mensal'). Com o opcional mas sem cota do tipo →
     aviso honesto de fim de cota do ciclo. Sem login → caixa de entrar.
     Servidor fora do ar → aviso honesto, sem presumir crédito.
   - charge(op): debitar DEPOIS do sucesso (voz pronta / conversão pronta).
     Falha da operação NÃO debita: quem chama só invoca isto no caminho de
     sucesso. Débito que falha por rede devolve {charged:false} para a
     tela poder tentar de novo depois; o resultado já entregue é da pessoa.
   - Dono (plano 'dono'/flag owner no servidor, ou o e-mail do dono na
     sessão — a mesma regra do APSCheckout.guard): NUNCA conferido,
     debitado ou bloqueado; conta vitalícia.

   Sem APSPay (ou sem sessão), o estado é 'anon'/'unavailable' — nunca se
   presume um opcional que o servidor não confirmou. */
window.APSVozQuota = {
  PRODUCT: 'voz_studio_mensal',
  ADDON: 'voz',
  PRICE: 'R$ 29,90/mês',
  TYPES: { treino: 'voz_treinos', conversao: 'voz_conversoes' },
  QUOTAS: { treino: 1, conversao: 10 },
  MESSAGES: {
    login: 'O Voz Studio é um opcional da sua conta. Entre para usar.',
    opcional: 'O Voz Studio é um opcional de R$ 29,90/mês (1 voz treinada + 10 conversões por mês). Assine para liberar o treino e a conversão.',
    quota_treino: 'A vaga de treino de voz deste ciclo já foi usada. Ela volta no próximo ciclo do opcional.',
    quota_conversao: 'As 10 conversões deste ciclo acabaram. Elas voltam no próximo ciclo do opcional.',
    unavailable: 'Não foi possível verificar o seu Voz Studio agora. Tente novamente em instantes.'
  },
  _last: null,

  /* Estado vindo do servidor:
     {kind:'owner'|'ok'|'anon'|'unavailable', plan, active, addons,
      addonActive, addonExpiresAt, credits, remaining:{treino,conversao}, email} */
  async fetchState() {
    const out = { kind: 'unavailable', plan: 'free', active: false, addons: {}, addonActive: false, addonExpiresAt: null, credits: {}, remaining: { treino: 0, conversao: 0 }, email: null };
    try {
      const pay = window.APSPay;
      if (!pay) return out;
      let email = null;
      try { const s = await pay.session(); if (s && s.user && s.user.email) email = String(s.user.email).trim().toLowerCase(); } catch (e) {}
      out.email = email;
      const ownerEmail = String(window.APS_OWNER_EMAIL || 'anderclay.pereira87@gmail.com').trim().toLowerCase();
      if (email && email === ownerEmail) { out.kind = 'owner'; return out; }
      if (!pay.token()) { out.kind = 'anon'; return out; }
      try {
        const st = await pay.api('/status');
        out.plan = st.plan || 'free';
        out.active = !!st.active;
        out.credits = st.credits || {};
        out.addons = st.addons || {};
        const ad = out.addons[this.ADDON];
        out.addonActive = !!(ad && ad.active);
        out.addonExpiresAt = ad ? (ad.expires_at || null) : null;
        out.remaining = {
          treino: Math.max(0, Number(out.credits[this.TYPES.treino] || 0) || 0),
          conversao: Math.max(0, Number(out.credits[this.TYPES.conversao] || 0) || 0)
        };
        out.kind = (st.owner === true || st.plan === 'dono') ? 'owner' : 'ok';
        return out;
      } catch (e) {
        if (e && /não autenticado/i.test(e.message || '')) { out.kind = 'anon'; return out; }
        return out; // unavailable: servidor/rede — não presume opcional nem falta dele
      }
    } catch (e) { return out; }
  },

  /* Decisão pura (testável) a partir do estado, por operação
     ('treino' | 'conversao'). */
  decide(st, op) {
    if (!st) return { allow: false, reason: 'unavailable' };
    if (st.kind === 'owner') return { allow: true, reason: 'owner', mode: 'owner' };
    if (st.kind === 'anon') return { allow: false, reason: 'login' };
    if (st.kind !== 'ok') return { allow: false, reason: 'unavailable' };
    if (!st.addonActive) return { allow: false, reason: 'opcional' };
    if ((st.remaining[op] || 0) >= 1) return { allow: true, reason: 'quota', mode: 'server', remaining: st.remaining[op] };
    return { allow: false, reason: 'quota_' + op, op };
  },

  /* Conferir ANTES de treinar/converter. true = pode ir (o débito é no
     sucesso, via charge). false = já mostrou o bloqueio com saída. */
  async ensureStart(op) {
    const st = await this.fetchState();
    this._last = st;
    const d = this.decide(st, op);
    if (d.allow) { this.renderBalance(); return { ok: true, state: st, mode: d.mode || 'server' }; }
    this.showBlock(d);
    return { ok: false, reason: d.reason, state: st, message: this.MESSAGES[d.reason] || this.MESSAGES.unavailable };
  },

  /* Debitar DEPOIS do sucesso da operação. Nunca lança: {charged:true}
     quando debitou ou não se aplica (dono); {charged:false} quando vale
     tentar de novo (falha de rede no débito em si). */
  async charge(op) {
    try {
      const st = await this.fetchState();
      if (st.kind === 'owner') return { charged: true, waived: 'owner' };
      if (st.kind === 'anon') return { charged: true, waived: 'anon' };
      if (st.kind !== 'ok') return { charged: false };
      try {
        const r = await window.APSPay.api('/consume', 'POST', { type: this.TYPES[op] });
        this.renderBalance();
        return { charged: true, remaining: r && typeof r.remaining === 'number' ? r.remaining : null };
      } catch (e) {
        if (e && /sem créditos|opcional expirado|assinatura expirada/i.test(e.message || '')) return { charged: true, unpaid: true };
        return { charged: false };
      }
    } catch (e) { return { charged: false }; }
  },

  /* Texto do saldo (puro, testável). */
  balanceText(st) {
    if (!st) return '';
    if (st.kind === 'owner') return 'Conta do dono: Voz Studio ilimitado.';
    if (st.kind === 'ok') {
      if (st.addonActive) return 'Voz Studio ativo: ' + st.remaining.conversao + ' conversões e ' + st.remaining.treino + ' treino de voz restantes neste ciclo.';
      return 'Voz Studio é um opcional de ' + this.PRICE + ': 1 voz treinada + 10 conversões por mês, sobre qualquer plano.';
    }
    if (st.kind === 'anon') return 'Entre na sua conta para assinar ou usar o Voz Studio (opcional de ' + this.PRICE + ').';
    return '';
  },

  /* Mostra o saldo no elemento #apsVozQuotaLine da página (se existir). */
  async renderBalance(el) {
    try {
      el = el || (typeof document !== 'undefined' && document.getElementById ? document.getElementById('apsVozQuotaLine') : null);
      if (!el) return null;
      const st = await this.fetchState();
      this._last = st;
      el.textContent = this.balanceText(st);
      return st;
    } catch (e) { return null; }
  },

  /* Bloqueio com saída — nunca em silêncio. Sem opcional, a saída é a
     compra DELE (não a de um plano maior): o botão abre o checkout do
     produto 'voz_studio_mensal' pelo APSCheckout. */
  showBlock(d) {
    try {
      if (!document || !document.body) return;
      if (document.getElementById && document.getElementById('apsVozQuotaBox')) return;
      const bg = document.createElement('div');
      bg.id = 'apsVozQuotaBox';
      bg.setAttribute('style', 'position:fixed;inset:0;background:rgba(0,0,0,.66);display:flex;align-items:flex-end;justify-content:center;z-index:10001');
      const box = document.createElement('div');
      box.setAttribute('style', 'background:#17171b;color:#eee;border:1px solid #d4af37;border-radius:16px 16px 0 0;padding:20px;width:100%;max-width:460px;font:15px system-ui,sans-serif');
      const h = document.createElement('h3');
      h.setAttribute('style', 'margin:0 0 6px;color:#d4af37');
      const p = document.createElement('p');
      const mkBtn = (text, gold) => {
        const b = document.createElement('button');
        b.textContent = text;
        b.setAttribute('style', gold
          ? 'background:#d4af37;color:#111;border:0;border-radius:10px;padding:12px 14px;font-weight:700;width:100%;cursor:pointer'
          : 'background:transparent;color:#999;border:0;width:100%;margin-top:8px;padding:8px;cursor:pointer');
        return b;
      };
      const close = mkBtn('Agora não', false);
      close.addEventListener('click', () => bg.remove());
      if (d.reason === 'opcional') {
        h.textContent = 'Voz Studio é um opcional';
        p.textContent = 'Clonar a sua voz (treino + conversão) faz parte do opcional Voz Studio: ' + this.PRICE + ', sobre qualquer plano, com 1 voz treinada e 10 conversões por mês. O pagamento é por Pix, cartão ou boleto, e libera sozinho após a confirmação.';
        const go = mkBtn('Assinar o Voz Studio — ' + this.PRICE, true);
        go.addEventListener('click', () => {
          bg.remove();
          if (window.APSCheckout && APSCheckout.open) APSCheckout.open(this.PRODUCT);
          else location.assign('./planos.html');
        });
        box.appendChild(h); box.appendChild(p); box.appendChild(go); box.appendChild(close);
      } else if (d.reason === 'login') {
        h.textContent = 'Entre para usar o Voz Studio';
        p.textContent = 'O Voz Studio é um opcional da sua conta (' + this.PRICE + '). Entre na sua conta para assinar ou para usar a sua cota.';
        const go = mkBtn('Entrar na minha conta', true);
        go.addEventListener('click', () => { location.assign('./login.html'); });
        box.appendChild(h); box.appendChild(p); box.appendChild(go); box.appendChild(close);
      } else if (d.reason === 'quota_treino' || d.reason === 'quota_conversao') {
        h.textContent = d.reason === 'quota_treino' ? 'Treino deste ciclo já usado' : 'Conversões deste ciclo acabaram';
        p.textContent = this.MESSAGES[d.reason] + ' O restante do Voz Studio segue como está — nada foi cobrado a mais.';
        const ok = mkBtn('Entendi', true);
        ok.addEventListener('click', () => bg.remove());
        box.appendChild(h); box.appendChild(p); box.appendChild(ok);
      } else {
        h.textContent = 'Não foi possível verificar o Voz Studio';
        p.textContent = 'O servidor de planos não respondeu agora, então não dá para conferir o seu opcional. Tente novamente em instantes — nada foi cobrado.';
        const ok = mkBtn('Entendi', true);
        ok.addEventListener('click', () => bg.remove());
        box.appendChild(h); box.appendChild(p); box.appendChild(ok);
      }
      bg.appendChild(box);
      document.body.appendChild(bg);
    } catch (e) { /* sem DOM (testes): a tela já mostra a mensagem */ }
  }
};
