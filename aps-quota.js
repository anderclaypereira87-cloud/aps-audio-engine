/* APS — Economia de créditos: cotas dos planos, de ponta a ponta.
   Frente de 29/12/2026 (pedido do dono: "liga o que você acabou de falar").

   O Worker aps-pagamentos já concedia as cotas mensais dos planos
   (Pro: 20 músicas + 8 separações/mês; Estúdio: 60 + 25 — ver PLAN_QUOTAS
   no Worker) e já tinha as rotas GET /status (saldo vindo do servidor) e
   POST /consume (debita 1 crédito) — mas NENHUMA tela chamava o /consume:
   a separação na nuvem rodava sem conferir nem debitar nada. Este módulo é
   o chamador que faltava:

   - ensureStart(): conferir ANTES de criar um pedido novo de separação na
     nuvem. Sem crédito → bloqueia com o caminho de upgrade que já existia
     (APSPlan.deny → checkout direto do plano maior; para o Estúdio, que não
     tem plano maior, o pacote avulso sep_nuvem_10 do próprio Worker).
   - chargeJob(job): debitar DEPOIS do uso bem-sucedido (a separação
     terminou e as pistas baixaram). Falha da operação NÃO debita — quem
     chama só invoca isto no caminho de sucesso. O débito é marcado no
     próprio pedido salvo (job.charged) para reabrir o resultado não debitar
     duas vezes.
   - A conta do dono (plano 'dono'/flag owner no servidor, ou o e-mail do
     dono na sessão — a mesma regra do APSCheckout.guard) NUNCA é conferida
     nem debitada: é vitalícia.
   - O Maestro NÃO entra aqui: a cota de 'musicas' não tem consumidor de
     débito por decisão do dono (o Maestro segue sem cobrança, no teto
     global diário do Worker do Lyria). O saldo de 'musicas' só é exibido
     como informação onde a tela mostra os créditos da conta.

   Sem APSPay (ou sem sessão), o estado é 'anon'/'unavailable' — nunca se
   presume crédito que o servidor não confirmou. */
window.APSQuota = {
  TYPE: 'separacoes',
  PACK_PRODUCT: 'sep_nuvem_10',
  MESSAGES: {
    login: 'A separação na nuvem usa os créditos da sua conta. Entre para separar.',
    quota: 'Suas separações na nuvem acabaram neste ciclo.',
    expired: 'Sua assinatura está expirada. Renove para voltar a separar na nuvem.',
    unavailable: 'Não foi possível verificar seus créditos agora. Tente novamente em instantes.'
  },
  _last: null,

  /* Estado vindo do servidor (nada de saldo guardado no navegador):
     {kind:'owner'|'ok'|'anon'|'unavailable', plan, active, credits, remaining, email} */
  async fetchState() {
    const out = { kind: 'unavailable', plan: 'free', active: false, credits: {}, remaining: 0, email: null };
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
        out.remaining = Math.max(0, Number(out.credits[this.TYPE] || 0) || 0);
        out.kind = (st.owner === true || st.plan === 'dono') ? 'owner' : 'ok';
        return out;
      } catch (e) {
        if (e && /não autenticado/i.test(e.message || '')) { out.kind = 'anon'; return out; }
        return out; // unavailable: servidor/rede — não presume crédito nem falta dele
      }
    } catch (e) { return out; }
  },

  /* Decisão pura (testável) a partir do estado do servidor. */
  decide(st) {
    if (!st) return { allow: false, reason: 'unavailable' };
    if (st.kind === 'owner') return { allow: true, reason: 'owner' };
    if (st.kind === 'anon') return { allow: false, reason: 'login' };
    if (st.kind !== 'ok') return { allow: false, reason: 'unavailable' };
    if (st.plan !== 'free' && st.active === false) return { allow: false, reason: 'expired', plan: st.plan };
    if ((st.remaining || 0) >= 1) return { allow: true, reason: 'quota', remaining: st.remaining };
    return { allow: false, reason: 'quota', plan: st.plan || 'free' };
  },

  /* Conferir ANTES de criar um pedido novo. true = pode criar. false = já
     mostrou o bloqueio (com saída) e a tela não deve iniciar a operação. */
  async ensureStart() {
    const st = await this.fetchState();
    this._last = st;
    const d = this.decide(st);
    if (d.allow) { this.renderBalance(); return { ok: true, state: st }; }
    this.showBlock(d);
    return { ok: false, reason: d.reason, state: st, message: this.MESSAGES[d.reason] || this.MESSAGES.unavailable };
  },

  /* Debitar DEPOIS do uso bem-sucedido. Nunca lança: devolve
     {charged:true} quando o débito foi feito ou não se aplica mais
     (dono, sem conta, ou servidor dizendo que não há crédito — o custo da
     operação já ocorreu e o resultado é do usuário; não faz sentido tentar
     de novo a cada abertura), e {charged:false} quando vale tentar outra
     vez (falha de rede/servidor no débito em si). */
  async chargeJob(job) {
    if (!job) return { charged: true };
    if (job.charged) return { charged: true, skipped: true };
    try {
      const st = await this.fetchState();
      if (st.kind === 'owner' || st.kind === 'anon') return { charged: true, waived: st.kind };
      if (st.kind !== 'ok') return { charged: false };
      try {
        const r = await window.APSPay.api('/consume', 'POST', { type: this.TYPE });
        this.renderBalance();
        return { charged: true, remaining: r && typeof r.remaining === 'number' ? r.remaining : null };
      } catch (e) {
        if (e && /sem créditos|assinatura expirada/i.test(e.message || '')) return { charged: true, unpaid: true };
        return { charged: false };
      }
    } catch (e) { return { charged: false }; }
  },

  /* Texto do saldo (puro, testável). */
  balanceText(st) {
    if (!st) return '';
    if (st.kind === 'owner') return 'Conta do dono: separações na nuvem ilimitadas.';
    if (st.kind === 'ok') {
      const planName = st.plan === 'estudio' ? 'Estúdio' : (st.plan === 'pro' ? 'Pro' : 'Grátis');
      return 'Separações na nuvem restantes: ' + (st.remaining || 0) + ' · plano ' + planName + '.';
    }
    if (st.kind === 'anon') return 'Entre na sua conta para ver suas separações na nuvem.';
    return '';
  },

  /* Mostra o saldo no elemento #apsQuotaLine da página (se existir). */
  async renderBalance(el) {
    try {
      el = el || (typeof document !== 'undefined' && document.getElementById ? document.getElementById('apsQuotaLine') : null);
      if (!el) return null;
      const st = await this.fetchState();
      this._last = st;
      el.textContent = this.balanceText(st);
      return st;
    } catch (e) { return null; }
  },

  /* Bloqueio com saída — nunca em silêncio. Reusa o APSPlan.deny (upgrade
     direto para a cobrança do plano maior) onde ele é o caminho certo. */
  showBlock(d) {
    try {
      if (!document || !document.body) return;
      if (d.reason === 'quota' && d.plan === 'free' && window.APSPlan) { APSPlan.deny('separador.nuvem'); return; }
      if (d.reason === 'quota' && d.plan === 'pro' && window.APSPlan) { APSPlan.deny('separador.nuvem.extra'); return; }
      if (d.reason === 'expired' && window.APSPlan) { APSPlan.deny(d.plan === 'estudio' ? 'separador.nuvem.extra' : 'separador.nuvem'); return; }
      if (document.getElementById && document.getElementById('apsQuotaBox')) return;
      const bg = document.createElement('div');
      bg.id = 'apsQuotaBox';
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
      if (d.reason === 'quota' && d.plan === 'estudio') {
        // Estúdio é o plano maior: a saída é o pacote avulso de separações
        // que o próprio Worker já vende (sep_nuvem_10 → crédito 'separacoes').
        h.textContent = 'Separações do plano acabaram';
        p.textContent = 'As separações na nuvem deste ciclo acabaram. Você pode comprar um pacote avulso de 10 separações agora — ele cai na sua conta assim que o pagamento confirma.';
        const go = mkBtn('Comprar 10 separações — R$ 9,90', true);
        go.addEventListener('click', () => {
          bg.remove();
          if (window.APSCheckout && APSCheckout.open) APSCheckout.open(this.PACK_PRODUCT);
          else location.assign('./planos.html');
        });
        box.appendChild(h); box.appendChild(p); box.appendChild(go); box.appendChild(close);
      } else if (d.reason === 'login') {
        h.textContent = 'Entre para separar na nuvem';
        p.textContent = 'A separação na nuvem usa os créditos do seu plano. Entre na sua conta para conferir o saldo e separar — quem assina o Pro ou o Estúdio recebe separações todo mês.';
        const go = mkBtn('Entrar na minha conta', true);
        go.addEventListener('click', () => { location.assign('./login.html'); });
        const plans = mkBtn('Ver planos', false);
        plans.addEventListener('click', () => { location.assign('./planos.html'); });
        box.appendChild(h); box.appendChild(p); box.appendChild(go); box.appendChild(plans); box.appendChild(close);
      } else {
        h.textContent = 'Não foi possível verificar seus créditos';
        p.textContent = 'O servidor de planos não respondeu agora, então não dá para conferir suas separações. Tente novamente em instantes — nada foi cobrado.';
        const ok = mkBtn('Entendi', true);
        ok.addEventListener('click', () => bg.remove());
        box.appendChild(h); box.appendChild(p); box.appendChild(ok);
      }
      bg.appendChild(box);
      document.body.appendChild(bg);
    } catch (e) { /* sem DOM (testes): a fase da tela já mostra a mensagem */ }
  }
};
