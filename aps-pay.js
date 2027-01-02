/* APS Pagamentos (front). Só a URL pública do Worker aqui — nenhuma chave. */
window.APS_PAY_URL = window.APS_PAY_URL || 'https://aps-pagamentos.aps-audio.workers.dev';
window.APSPay = {
  sbToken: null,
  token(){ return this.sbToken || localStorage.getItem('aps_pay_token'); },
  async sb(){ // Login social (Supabase): só ativo quando auth-config.js estiver preenchido.
    const c=window.APS_AUTH; if(!c||!c.supabaseUrl||!c.publishableKey) return null;
    if(!this._sb){ const {createClient}=await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
      this._sb=createClient(c.supabaseUrl,c.publishableKey,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}}); }
    return this._sb; },
  async session(){ try{ const sb=await this.sb(); if(!sb) return null; const {data}=await sb.auth.getSession(); this.sbToken=data.session?data.session.access_token:null; return data.session; }catch(e){ return null; } },
  async api(p, m='GET', body, auth){ if(!auth) await this.session(); const h={'Content-Type':'application/json'}; const t=auth||this.token(); if(t) h.Authorization='Bearer '+t;
    const r=await fetch(APS_PAY_URL+p,{method:m,headers:h,body:body&&JSON.stringify(body)}); const d=await r.json().catch(()=>({})); if(!r.ok) throw Object.assign(new Error(d.error||'Erro'),{data:d}); return d; },
  async signup(d){ const r=await this.api('/customer','POST',d); if(r.token) localStorage.setItem('aps_pay_token',r.token); this.apply(r.status); return r; },
  async refresh(){ await this.session(); if(!this.token()){ this.lockToFree(); return null; } try{ const s=await this.api('/status'); this.apply(s); return s; }catch(e){ this.lockToFree(); if(window.APSOffline)APSOffline.applyGrace(window.APS_PLANS); return null; } },
  lockToFree(){ if(!window.APS_PLANS) return; APS_PLANS.currentPlan='free'; APS_PLANS.planName='free'; APS_PLANS.serverPlan='free'; APS_PLANS.planActive=false; APS_PLANS.credits={}; APS_PLANS.owner=false; APS_PLANS.addons={}; },
  async logout(){ const sb=await this.sb(); if(sb) await sb.auth.signOut(); this.sbToken=null; localStorage.removeItem('aps_pay_status'); if(window.APSOffline)APSOffline.clearGrace(); this.lockToFree(); },
  apply(s){ if(!s||!window.APS_PLANS) return; // Status SÓ vale vindo do servidor (/status). Nada de plano guardado no navegador.
    APS_PLANS.currentPlan = (s.plan==='dono'||s.plan==='estudio') ? 'estudio' : (s.plan==='pro' ? 'pro' : 'free');
    if(window.APS_FREE_NOW&&APS_FREE_NOW()&&APS_PLANS.currentPlan==='free'){APS_PLANS.currentPlan='pro';}
    APS_PLANS.planName = (window.APS_FREE_NOW&&APS_FREE_NOW()&&s.plan!=='dono')?'estudio':s.plan; APS_PLANS.serverPlan = s.plan; APS_PLANS.planActive = s.active; APS_PLANS.credits = s.credits||{}; APS_PLANS.owner = !!s.owner; APS_PLANS.addons = s.addons||{}; if(window.APSOffline)APSOffline.rememberPlan(s); }
};
// TRANCA (26/12/2026): removida a aplicação do plano a partir de localStorage
// ('aps_pay_status') na abertura da página — era o furo que deixava qualquer um
// se passar por assinante pelo console. Sem resposta do servidor, fica 'free'.
localStorage.removeItem('aps_pay_status');
APSPay.refresh();

/* ===== Checkout dos planos (página de planos) =====
   Correção 28/12/2026: os botões "Assinar" de planos.html (button[data-p])
   existiam SEM nenhum handler — a pessoa escolhia o plano, tocava e não ia
   para lugar nenhum (relato do dono testando no celular). Agora o toque abre
   o checkout daquele plano e, na confirmação, chama o POST /checkout do
   Worker aps-pagamentos e leva a pessoa à página de pagamento do Asaas
   (invoiceUrl da cobrança). O VALOR é sempre o da tabela do Worker — o
   navegador não envia valor nenhum. A guarda lê SÓ o status vindo do
   servidor (APSPay.refresh, a mesma tranca de 26/12/2026): o dono (plano
   'dono' no servidor, flag owner, ou o e-mail do dono — mesma regra de
   aps-auth.js) NUNCA entra no fluxo de cobrança, e quem já tem o plano
   escolhido (ou um maior) ativo também não é cobrado de novo. */
window.APS_CHECKOUT_PRODUCTS = {
  pro_mensal:     { plan:'pro',     label:'APS Pro — mensal',     price:'R$ 19,90/mês' },
  pro_anual:      { plan:'pro',     label:'APS Pro — anual',      price:'R$ 199/ano' },
  estudio_mensal: { plan:'estudio', label:'APS Estúdio — mensal', price:'R$ 49,90/mês' },
  estudio_anual:  { plan:'estudio', label:'APS Estúdio — anual',  price:'R$ 499/ano' },
  // Avulso (29/12/2026): pacote de créditos que o Worker já vendia na tabela
  // dele (kind 'one', credit 'separacoes') mas nenhuma tela oferecia. É a
  // saída de quem está no Estúdio (o plano maior) e esgota a cota do ciclo:
  // plan:'one' marca que NÃO é assinatura — a guarda nunca responde 'ja-tem'
  // para ele, e a compra credita 'separacoes' na conta pelo webhook.
  sep_nuvem_10:   { plan:'one',     label:'10 separações na nuvem', price:'R$ 9,90' },
  // Opcional (29/12/2026): o Voz Studio vira add-on de assinatura mensal
  // sobre QUALQUER plano — preço FECHADO em R$ 29,90/mês pelo dono via
  // Muse ("você fecha o valor"). plan:'addon' marca que NÃO é plano: a
  // guarda nunca compara com a ordem free<pro<estudio; quem bloqueia a
  // compra repetida é o opcional já ativo no status do servidor
  // (ctx.addons.voz.active). Na tabela do Worker é o produto
  // 'voz_studio_mensal' (kind 'addon', cota de 1 treino + 10 conversões
  // por ciclo nos créditos 'voz_treinos'/'voz_conversoes').
  voz_studio_mensal: { plan:'addon', addon:'voz', label:'APS Voz Studio — opcional mensal', price:'R$ 29,90/mês' }
};
window.APS_OWNER_EMAIL = window.APS_OWNER_EMAIL || 'anderclay.pereira87@gmail.com';
window.APSCheckout = {
  products: window.APS_CHECKOUT_PRODUCTS,
  // Guarda pura (testável): decide se o checkout pode abrir, SÓ com o status
  // do servidor + e-mail da sessão. Nada de plano guardado no navegador.
  guard(productKey, ctx){
    const prod = this.products[productKey];
    if (!prod) return { ok:false, reason:'produto' };
    ctx = ctx || {};
    const raw = ctx.serverPlan || ctx.planName || 'free';
    if (ctx.owner === true || raw === 'dono' || (ctx.email && String(ctx.email).trim().toLowerCase() === window.APS_OWNER_EMAIL)) return { ok:false, reason:'dono' };
    // Opcional não é plano: não entra na comparação de ordem. Só não vende
    // de novo para quem já está com ELE ativo no servidor.
    if (prod.plan === 'addon') {
      const ad = (ctx.addons || {})[prod.addon];
      if (ad && ad.active) return { ok:false, reason:'ja-tem-opcional', addon:prod.addon };
      return { ok:true };
    }
    const order = { free:0, pro:1, estudio:2 };
    if (prod.plan !== 'one' && (order[raw] || 0) >= (order[prod.plan] || 0) && (order[raw] || 0) > 0 && ctx.planActive !== false) return { ok:false, reason:'ja-tem', plan:raw };
    return { ok:true };
  },
  // Monta o corpo do POST /checkout. Sem campo de valor: quem define o preço
  // é a tabela PRODUCTS do Worker.
  buildPayload(productKey, form){
    form = form || {};
    const digits = s => String(s || '').replace(/\D/g, '');
    const billing = String(form.billingType || 'PIX').toUpperCase();
    const payload = {
      product: productKey,
      name: String(form.name || '').trim(),
      email: String(form.email || '').trim().toLowerCase(),
      cpf: digits(form.cpf),
      phone: digits(form.phone),
      cep: digits(form.cep),
      billingType: billing
    };
    if (billing === 'CREDIT_CARD') {
      const cc = form.creditCard || {};
      let month = String(cc.expiryMonth || ''), year = String(cc.expiryYear || '');
      if (!month && cc.expiry) { const parts = String(cc.expiry).split(/[\/]/); month = (parts[0] || '').trim(); year = (parts[1] || '').trim(); }
      if (year.length === 2) year = '20' + year;
      payload.creditCard = { holderName: String(cc.holderName || form.name || '').trim(), number: digits(cc.number), expiryMonth: month, expiryYear: year, ccv: String(cc.ccv || '').trim() };
    }
    return payload;
  },
  validate(productKey, form){
    const payload = this.buildPayload(productKey, form);
    if (!payload.name) return 'Informe seu nome completo.';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(payload.email)) return 'Informe um e-mail válido.';
    if (payload.cpf.length !== 11) return 'Informe um CPF válido (11 dígitos).';
    if (payload.billingType === 'CREDIT_CARD') {
      const cc = payload.creditCard;
      if (cc.number.length < 13) return 'Número do cartão incompleto.';
      if (!cc.expiryMonth || !cc.expiryYear) return 'Informe a validade do cartão (MM/AAAA).';
      if (!cc.ccv) return 'Informe o código de segurança (CVV) do cartão.';
    }
    return null;
  },
  // O que fazer com a cobrança que o Worker devolveu: cartão aprovado na hora
  // confirma sem sair da página; Pix/boleto seguem para a página do Asaas.
  nextAction(payment){
    if (!payment) return { action:'erro' };
    if (payment.status === 'CONFIRMED' || payment.status === 'RECEIVED') return { action:'confirmado' };
    if (payment.invoiceUrl) return { action:'redirect', url:payment.invoiceUrl };
    return { action:'erro' };
  },
  async context(){
    await APSPay.refresh();
    let email = null;
    try { const s = await APSPay.session(); if (s && s.user && s.user.email) email = s.user.email; } catch (e) {}
    const P = window.APS_PLANS || {};
    return { planName:P.planName, serverPlan:P.serverPlan, planActive:P.planActive, owner:P.owner, addons:P.addons || {}, email };
  },
  // Fluxo completo até a etapa ANTERIOR à cobrança em si: guarda → POST
  // /checkout → descritor da próxima ação. Quem chama decide a navegação.
  async submit(productKey, form){
    const ctx = await this.context();
    const g = this.guard(productKey, ctx);
    if (!g.ok) return { action:'bloqueado', reason:g.reason, plan:g.plan || null };
    const err = this.validate(productKey, form);
    if (err) return { action:'invalido', error:err };
    const r = await APSPay.api('/checkout', 'POST', this.buildPayload(productKey, form));
    const payment = (r && r.payment) || r;
    const next = this.nextAction(payment);
    return { ...next, payment };
  },
  // ---------- Interface (diálogo de checkout) ----------
  _styleDone: false,
  _ensureStyle(){
    if (this._styleDone || !document.head) return; this._styleDone = true;
    const st = document.createElement('style');
    st.textContent = '.aps-co-bg{position:fixed;inset:0;background:#000a;display:flex;align-items:flex-end;justify-content:center;z-index:9999}' +
      '.aps-co{background:#17171b;color:#eee;border:1px solid #d4af37;border-radius:16px 16px 0 0;padding:20px;width:100%;max-width:460px;max-height:92vh;overflow:auto;font:15px system-ui,sans-serif}' +
      '.aps-co h3{margin:0 0 4px;color:#d4af37}.aps-co .pr{font-size:20px;font-weight:700;color:#d4af37;margin-bottom:8px}' +
      '.aps-co label{display:block;margin:10px 0 4px;font-size:13px;color:#bbb}.aps-co input,.aps-co select{width:100%;box-sizing:border-box;background:#0d0d0f;border:1px solid #2a2a30;border-radius:10px;color:#eee;padding:11px;font:inherit}' +
      '.aps-co .go{background:#d4af37;color:#111;border:0;border-radius:10px;padding:12px 14px;font-weight:700;width:100%;margin-top:14px;cursor:pointer}.aps-co .go:disabled{opacity:.55;cursor:wait}' +
      '.aps-co .cancel{background:transparent;color:#999;border:0;width:100%;margin-top:8px;padding:8px;cursor:pointer}.aps-co .msg{min-height:20px;margin-top:10px;font-size:14px;color:#f6d492}.aps-co .row{display:flex;gap:8px}.aps-co .row>div{flex:1}';
    document.head.appendChild(st);
  },
  open(productKey){
    const prod = this.products[productKey];
    if (!prod) return;
    this.context().then(ctx => {
      const g = this.guard(productKey, ctx);
      if (!g.ok) {
        if (g.reason === 'dono') this._notice('Conta do dono', 'Sua conta é vitalícia (cortesia Estúdio): nenhum plano é cobrado nela.');
        else if (g.reason === 'ja-tem') this._notice('Você já tem este plano', 'Seu plano atual (' + (g.plan === 'estudio' ? 'Estúdio' : 'Pro') + ') já cobre esta assinatura. Nada foi cobrado.');
        else if (g.reason === 'ja-tem-opcional') this._notice('Voz Studio já ativo', 'O opcional Voz Studio já está ativo na sua conta. Nada foi cobrado.');
        return;
      }
      this._dialog(productKey, prod, ctx);
    });
  },
  _notice(title, text){
    this._ensureStyle();
    const bg = document.createElement('div'); bg.className = 'aps-co-bg';
    const box = document.createElement('div'); box.className = 'aps-co';
    const h = document.createElement('h3'); h.textContent = title;
    const p = document.createElement('p'); p.textContent = text;
    const b = document.createElement('button'); b.className = 'go'; b.textContent = 'Entendi';
    b.addEventListener('click', () => bg.remove());
    box.appendChild(h); box.appendChild(p); box.appendChild(b); bg.appendChild(box);
    document.body.appendChild(bg);
  },
  _dialog(productKey, prod, ctx){
    this._ensureStyle();
    const bg = document.createElement('div'); bg.className = 'aps-co-bg';
    const box = document.createElement('div'); box.className = 'aps-co';
    const h = document.createElement('h3'); h.textContent = prod.label;
    const pr = document.createElement('div'); pr.className = 'pr'; pr.textContent = prod.price;
    box.appendChild(h); box.appendChild(pr);
    const mk = (label, key, attrs) => {
      const l = document.createElement('label'); l.textContent = label;
      const i = document.createElement('input'); i.dataset.k = key;
      Object.assign(i, attrs || {});
      box.appendChild(l); box.appendChild(i);
      return i;
    };
    const f = {};
    f.name = mk('Nome completo', 'name', { autocomplete:'name' });
    f.email = mk('E-mail', 'email', { type:'email', autocomplete:'email' });
    if (ctx.email) f.email.value = ctx.email;
    f.cpf = mk('CPF', 'cpf', { inputMode:'numeric', autocomplete:'off', placeholder:'Somente números' });
    f.phone = mk('Celular (opcional)', 'phone', { inputMode:'tel', autocomplete:'tel' });
    f.cep = mk('CEP (opcional)', 'cep', { inputMode:'numeric', autocomplete:'postal-code' });
    const bl = document.createElement('label'); bl.textContent = 'Forma de pagamento';
    const sel = document.createElement('select');
    [['PIX','Pix'], ['BOLETO','Boleto'], ['CREDIT_CARD','Cartão de crédito']].forEach(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; sel.appendChild(o); });
    box.appendChild(bl); box.appendChild(sel);
    const ccBox = document.createElement('div'); ccBox.style.display = 'none';
    const mkc = (label, key, attrs) => { const l = document.createElement('label'); l.textContent = label; const i = document.createElement('input'); i.dataset.k = key; Object.assign(i, attrs || {}); ccBox.appendChild(l); ccBox.appendChild(i); return i; };
    const cc = {};
    cc.number = mkc('Número do cartão', 'cc_number', { inputMode:'numeric', autocomplete:'cc-number' });
    cc.holderName = mkc('Nome impresso no cartão', 'cc_holder', { autocomplete:'cc-name' });
    cc.expiry = mkc('Validade (MM/AAAA)', 'cc_expiry', { inputMode:'numeric', autocomplete:'cc-exp', placeholder:'MM/AAAA' });
    cc.ccv = mkc('CVV', 'cc_ccv', { inputMode:'numeric', autocomplete:'cc-csc' });
    box.appendChild(ccBox);
    sel.addEventListener('change', () => { ccBox.style.display = sel.value === 'CREDIT_CARD' ? 'block' : 'none'; });
    const msg = document.createElement('div'); msg.className = 'msg';
    const go = document.createElement('button'); go.className = 'go'; go.textContent = 'Continuar para o pagamento';
    const cancel = document.createElement('button'); cancel.className = 'cancel'; cancel.textContent = 'Cancelar';
    cancel.addEventListener('click', () => bg.remove());
    let done = false;
    go.addEventListener('click', async () => {
      if (done) { bg.remove(); APSPay.refresh(); return; }
      const form = { name:f.name.value, email:f.email.value, cpf:f.cpf.value, phone:f.phone.value, cep:f.cep.value, billingType:sel.value,
        creditCard:{ number:cc.number.value, holderName:cc.holderName.value, expiry:cc.expiry.value, ccv:cc.ccv.value } };
      const err = this.validate(productKey, form);
      if (err) { msg.textContent = err; return; }
      go.disabled = true; go.textContent = 'Gerando a cobrança…'; msg.textContent = '';
      try {
        const r = await this.submit(productKey, form);
        if (r.action === 'redirect') { msg.textContent = 'Abrindo a página de pagamento…'; location.assign(r.url); }
        else if (r.action === 'confirmado') { msg.textContent = 'Pagamento confirmado! Seu plano já está ativo.'; go.textContent = 'Concluir'; go.disabled = false; done = true; }
        else if (r.action === 'bloqueado') { msg.textContent = 'Esta conta não entra em cobrança.'; go.disabled = false; go.textContent = 'Continuar para o pagamento'; }
        else if (r.action === 'invalido') { msg.textContent = r.error; go.disabled = false; go.textContent = 'Continuar para o pagamento'; }
        else { msg.textContent = 'Cobrança criada, mas não veio o link de pagamento. Tente de novo.'; go.disabled = false; go.textContent = 'Continuar para o pagamento'; }
      } catch (e) {
        msg.textContent = (e && e.message) || 'Não foi possível gerar a cobrança. Tente de novo.';
        go.disabled = false; go.textContent = 'Continuar para o pagamento';
      }
    });
    box.appendChild(msg); box.appendChild(go); box.appendChild(cancel);
    bg.appendChild(box); document.body.appendChild(bg);
  },
  // Liga os botões de plano (button[data-p]) e destaca o plano vindo de
  // vendas.html (?plano=pro|estudio).
  bind(){
    document.querySelectorAll('[data-p]').forEach(btn => {
      if (btn.dataset.apsCoBound) return; btn.dataset.apsCoBound = '1';
      btn.addEventListener('click', () => this.open(btn.dataset.p));
    });
    try {
      const want = new URLSearchParams(location.search).get('plano');
      if (want === 'pro' || want === 'estudio') {
        const btn = document.querySelector('[data-p^="' + want + '_"]');
        const card = btn && btn.closest('.c');
        if (card) { card.style.borderColor = '#d4af37'; card.style.boxShadow = '0 0 0 1px #d4af37'; card.scrollIntoView({ block:'center' }); }
      }
    } catch (e) {}
  }
};
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => APSCheckout.bind());
else APSCheckout.bind();
