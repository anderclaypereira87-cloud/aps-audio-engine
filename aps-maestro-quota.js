/* APS — Maestro na cota dos planos: a criação de música com IA (Lyria)
   passa a usar a cota 'musicas' da conta, de ponta a ponta.
   Frente de 29/12/2026 (decisão do dono REVOGANDO a anterior, de "Maestro
   sem cobrança"): "coloque para ter cobrança" — no plano menor ganha
   tantas, no maior ganha mais, e no Grátis deixa 2 usos só para a pessoa
   testar e ver se vale o upgrade.

   O contrato é o mesmo da frente de cotas das separações (aps-quota.js):
   o Worker aps-pagamentos concede a cota mensal (Pro: 20 músicas/mês;
   Estúdio: 60/mês — PLAN_QUOTAS) e expõe GET /status e POST /consume.
   Nenhuma mudança no Worker foi necessária para os planos pagos.

   - Grátis = 2 usos de DEGUSTAÇÃO: o Worker não concede cota ao plano
     free (PLAN_QUOTAS só tem pro/estudio e o usuário free nasce com
     credits {}), então os 2 usos são contados no aparelho, por conta
     (localStorage, chave com o e-mail). É a forma simples de serem 2 NO
     TOTAL (não por ciclo). Limite honesto: vale neste navegador/aparelho;
     trocar de aparelho ou limpar os dados do site zera a contagem — a
     mesma classe de limite da conferência no cliente já registrada na
     frente das separações. Se um dia o Worker passar a conceder cota ao
     free, o caminho 'server' abaixo assume sozinho (saldo do servidor
     tem prioridade sobre a degustação local).
   - ensureStart(): conferir ANTES de gerar. Sem cota → bloqueia com
     saída (APSPlan.deny → checkout direto do plano maior; Estúdio
     esgotado → aviso honesto de fim de cota do ciclo, SEM pacote avulso
     de músicas — o único avulso real do Worker é o de separações).
   - chargeGeneration(): debitar DEPOIS do sucesso (música gerada,
     entregue no player e com o registro na biblioteca já disparado).
     Falha na geração NÃO debita: quem chama só invoca isto no caminho
     de sucesso. Reabrir/baixar da biblioteca NÃO passa por aqui.
   - A análise de referência ("Ouvir e descrever") NÃO consome cota:
     é degustação que leva à geração; a geração a partir dela consome
     normalmente, como qualquer outra.
   - Os tetos globais do Worker do Lyria (20 gerações/dia para todos e
     15 análises de referência/dia) continuam valendo POR CIMA da cota
     individual — são limite do provedor/fase de teste, noutra camada.
   - Dono (plano 'dono'/flag owner no servidor, ou o e-mail do dono na
     sessão — a mesma regra do APSCheckout.guard): NUNCA conferido nem
     debitado; conta vitalícia.

   Sem APSPay (ou sem sessão), o estado é 'anon'/'unavailable' — nunca
   se presume crédito que o servidor não confirmou. */
window.APSMaestroQuota = {
  TYPE: 'musicas',
  FREE_TRIAL: 2,
  MESSAGES: {
    login: 'Criar música com o Maestro usa as músicas do seu plano. Entre para criar.',
    quota: 'Suas músicas do Maestro acabaram neste ciclo.',
    expired: 'Sua assinatura está expirada. Renove para voltar a criar com o Maestro.',
    unavailable: 'Não foi possível verificar suas músicas do plano agora. Tente novamente em instantes.'
  },
  _last: null,
  _pendingMode: null,

  /* ---------- Degustação do Grátis: 2 usos no total, por conta ---------- */
  trialKey(email) {
    return 'aps-maestro-trial-v1:' + String(email || '').trim().toLowerCase();
  },
  trialUsed(email) {
    try {
      const v = Number(localStorage.getItem(this.trialKey(email)) || 0);
      return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
    } catch (e) {
      // Sem armazenamento não dá para garantir a degustação: não presume
      // uso disponível (a pessoa ainda pode assinar ou tentar noutro aparelho).
      return this.FREE_TRIAL;
    }
  },
  trialAdd(email) {
    try {
      localStorage.setItem(this.trialKey(email), String(this.trialUsed(email) + 1));
      return true;
    } catch (e) { return false; }
  },
  trialLeft(st) {
    if (!st || st.plan !== 'free') return 0;
    return Math.max(0, this.FREE_TRIAL - (st.trialUsed || 0));
  },

  /* Estado vindo do servidor (saldo de 'musicas' é do servidor; a
     degustação do free é local):
     {kind:'owner'|'ok'|'anon'|'unavailable', plan, active, credits,
      remaining, email, trialUsed} */
  async fetchState() {
    const out = { kind: 'unavailable', plan: 'free', active: false, credits: {}, remaining: 0, email: null, trialUsed: 0 };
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
        if (out.kind === 'ok' && out.plan === 'free') out.trialUsed = this.trialUsed(email);
        return out;
      } catch (e) {
        if (e && /não autenticado/i.test(e.message || '')) { out.kind = 'anon'; return out; }
        return out; // unavailable: servidor/rede — não presume crédito nem falta dele
      }
    } catch (e) { return out; }
  },

  /* Decisão pura (testável) a partir do estado. O modo diz COMO o uso
     será pago se a geração der certo: 'server' (crédito do plano, via
     /consume), 'trial' (degustação do Grátis, contador local) ou
     'owner' (nunca paga). */
  decide(st) {
    if (!st) return { allow: false, reason: 'unavailable' };
    if (st.kind === 'owner') return { allow: true, reason: 'owner', mode: 'owner' };
    if (st.kind === 'anon') return { allow: false, reason: 'login' };
    if (st.kind !== 'ok') return { allow: false, reason: 'unavailable' };
    if (st.plan !== 'free' && st.active === false) return { allow: false, reason: 'expired', plan: st.plan };
    if ((st.remaining || 0) >= 1) return { allow: true, reason: 'quota', mode: 'server', remaining: st.remaining };
    if (st.plan === 'free') {
      const left = this.trialLeft(st);
      if (left >= 1) return { allow: true, reason: 'trial', mode: 'trial', remaining: left };
      return { allow: false, reason: 'quota', plan: 'free' };
    }
    return { allow: false, reason: 'quota', plan: st.plan || 'free' };
  },

  /* Conferir ANTES de gerar. true = pode gerar (e o modo de pagamento
     fica guardado para o débito no sucesso). false = já mostrou o
     bloqueio com saída; a tela não deve gerar. */
  async ensureStart() {
    const st = await this.fetchState();
    this._last = st;
    const d = this.decide(st);
    if (d.allow) {
      this._pendingMode = d.mode || 'server';
      this.renderBalance();
      return { ok: true, state: st, mode: this._pendingMode };
    }
    this._pendingMode = null;
    this.showBlock(d);
    return { ok: false, reason: d.reason, state: st, message: this.MESSAGES[d.reason] || this.MESSAGES.unavailable };
  },

  /* Debitar DEPOIS da geração bem-sucedida. Nunca lança: devolve
     {charged:true} quando o débito foi feito ou não se aplica (dono,
     sem portão aberto, ou servidor dizendo que não há crédito — a
     música já foi gerada e entregue; o resultado é do usuário), e
     {charged:false} quando vale tentar de novo (falha de rede no
     débito em si). Sem ensureStart antes (modo nulo), NÃO debita às
     cegas: geração que não passou pelo portão não é cobrada por aqui. */
  async chargeGeneration() {
    const mode = this._pendingMode;
    this._pendingMode = null;
    if (!mode) return { charged: true, skipped: true };
    if (mode === 'owner') return { charged: true, waived: 'owner' };
    if (mode === 'trial') {
      const email = this._last && this._last.email;
      if (email && this.trialAdd(email)) { this.renderBalance(); return { charged: true, trial: true }; }
      return { charged: false };
    }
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
    if (st.kind === 'owner') return 'Conta do dono: músicas do Maestro ilimitadas.';
    if (st.kind === 'ok') {
      const planName = st.plan === 'estudio' ? 'Estúdio' : (st.plan === 'pro' ? 'Pro' : 'Grátis');
      if ((st.remaining || 0) >= 1) return 'Músicas do Maestro restantes: ' + st.remaining + ' · plano ' + planName + '.';
      if (st.plan === 'free') return 'Degustação grátis do Maestro: ' + this.trialLeft(st) + ' de ' + this.FREE_TRIAL + ' músicas restantes · plano Grátis.';
      return 'Músicas do Maestro restantes: 0 · plano ' + planName + '.';
    }
    if (st.kind === 'anon') return 'Entre na sua conta para criar músicas com o Maestro.';
    return '';
  },

  /* Mostra o saldo no elemento #apsMaestroQuotaLine da página (se existir). */
  async renderBalance(el) {
    try {
      el = el || (typeof document !== 'undefined' && document.getElementById ? document.getElementById('apsMaestroQuotaLine') : null);
      if (!el) return null;
      const st = await this.fetchState();
      this._last = st;
      el.textContent = this.balanceText(st);
      return st;
    } catch (e) { return null; }
  },

  /* Bloqueio com saída — nunca em silêncio. Reusa o APSPlan.deny
     (upgrade direto para a cobrança do plano maior) onde ele é o
     caminho certo. */
  showBlock(d) {
    try {
      if (!document || !document.body) return;
      if (d.reason === 'quota' && d.plan === 'free' && window.APSPlan) { APSPlan.deny('maestro.gerar'); return; }
      if (d.reason === 'quota' && d.plan === 'pro' && window.APSPlan) { APSPlan.deny('maestro.gerar.extra'); return; }
      if (d.reason === 'expired' && window.APSPlan) { APSPlan.deny(d.plan === 'estudio' ? 'maestro.gerar.extra' : 'maestro.gerar'); return; }
      if (document.getElementById && document.getElementById('apsMaestroQuotaBox')) return;
      const bg = document.createElement('div');
      bg.id = 'apsMaestroQuotaBox';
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
        // Estúdio é o plano maior e NÃO existe pacote avulso de músicas:
        // a saída honesta é esperar o próximo ciclo da assinatura.
        h.textContent = 'Músicas do plano acabaram';
        p.textContent = 'As 60 músicas do Maestro deste ciclo acabaram. A cota volta cheia no próximo ciclo da sua assinatura — até lá, o restante do Estúdio segue liberado.';
        const ok = mkBtn('Entendi', true);
        ok.addEventListener('click', () => bg.remove());
        box.appendChild(h); box.appendChild(p); box.appendChild(ok);
      } else if (d.reason === 'login') {
        h.textContent = 'Entre para criar com o Maestro';
        p.textContent = 'Criar música com IA usa as músicas do seu plano: no Grátis são 2 de degustação, no Pro 20 por mês e no Estúdio 60 por mês. Entre na sua conta para conferir o seu saldo.';
        const go = mkBtn('Entrar na minha conta', true);
        go.addEventListener('click', () => { location.assign('./login.html'); });
        const plans = mkBtn('Ver planos', false);
        plans.addEventListener('click', () => { location.assign('./planos.html'); });
        box.appendChild(h); box.appendChild(p); box.appendChild(go); box.appendChild(plans); box.appendChild(close);
      } else {
        h.textContent = 'Não foi possível verificar suas músicas';
        p.textContent = 'O servidor de planos não respondeu agora, então não dá para conferir o seu saldo do Maestro. Tente novamente em instantes — nada foi cobrado.';
        const ok = mkBtn('Entendi', true);
        ok.addEventListener('click', () => bg.remove());
        box.appendChild(h); box.appendChild(p); box.appendChild(ok);
      }
      bg.appendChild(box);
      document.body.appendChild(bg);
    } catch (e) { /* sem DOM (testes): a fase da tela já mostra a mensagem */ }
  }
};
