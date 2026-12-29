/* APS — Planos progressivos. enforce=true ativa o bloqueio real. */
window.APS_PLANS = {
  enforce: true,
  currentPlan: 'free',
  features: {
    // Grátis
    'projetos.local': 'free',
    'mix.basico': 'free',
    'separador.local': 'free',
    'bateria.basica': 'free',
    'afinador': 'free',
    'partitura.basica': 'free',
    'exportar.mp3': 'free',

    // Pro
    'separador.nuvem': 'pro',
    'exportar.wav': 'pro',
    'mix.ia': 'pro',
    'master.referencia': 'pro',
    'irs.baixo': 'pro',
    'midia.video': 'pro',
    'partitura.exportar': 'pro',
    'bateria.midi': 'pro',
    'projetos.drive': 'pro',

    // Estúdio
    'separador.nuvem.extra': 'estudio',
    'master.avancado': 'estudio',
    'loops.premium': 'estudio',
    'daw.avancado': 'estudio',
    'prioridade': 'estudio',

    // Pro — chaves que os módulos da DAW REALMENTE consultam (correção
    // 28/12/2026): cifra automática, limpeza de voz, troca de instrumento,
    // biblioteca de loops, reconhecimento, nota do master, punch-in e
    // compartilhar. Elas NÃO estavam neste mapa, e o allowed() trata chave
    // desconhecida como 'free' — ou seja, todas essas travas estavam ABERTAS
    // e o aviso "Recurso do plano Pro" nunca aparecia. Os próprios módulos
    // declaram o plano Pro nas mensagens de bloqueio.
    'cifra.auto': 'pro',
    'voz.limpeza': 'pro',
    'instrumento.trocar': 'pro',
    'loops.biblioteca': 'pro',
    'reconhecimento': 'pro',
    'master.nota': 'pro',
    'gravacao.punch': 'pro',
    'compartilhar': 'pro',

    // Maestro na cota (29/12/2026): o deny() destas chaves é a SAÍDA de
    // upgrade quando a cota 'musicas' acaba — Grátis (degustação de 2
    // usada) cai em 'maestro.gerar' → checkout do Pro; Pro sem cota cai
    // em 'maestro.gerar.extra' → checkout do Estúdio. A conferência e o
    // débito em si vivem em aps-maestro-quota.js (a cota manda, não a
    // trava de recurso: quem tem crédito de música gera, mesmo no free).
    'maestro.gerar': 'pro',
    'maestro.gerar.extra': 'estudio'
  }
};

window.APSPlan = {
  allowed(feature) {
    const P = window.APS_PLANS;
    if (!P.enforce) return true;
    const need = P.features[feature] || 'free';
    const order = { free: 0, pro: 1, estudio: 2 };
    return (order[P.currentPlan] || 0) >= (order[need] || 0);
  },
  need(feature) {
    return (window.APS_PLANS.features || {})[feature] || 'free';
  },
  setPlan(tier) {
    window.APS_PLANS.currentPlan = tier || 'free';
  },
  // Trava COM SAÍDA (correção 28/12/2026): antes, bater numa função de outro
  // plano mostrava só um texto morto ("Recurso do plano Pro") e a pessoa
  // ficava sem caminho. Agora deny() mostra o aviso com o botão de upgrade,
  // que leva DIRETO à cobrança do plano maior: abre o checkout daquele plano
  // quando o aps-pay.js está na página (APSCheckout) e, senão, vai para a
  // página de planos já destacando o plano necessário (?plano=pro|estudio).
  deny(feature) {
    const need = this.need(feature);
    if (need === 'free') return false;
    const name = need === 'estudio' ? 'Estúdio' : 'Pro';
    const go = () => {
      if (window.APSCheckout && APSCheckout.open) APSCheckout.open(need === 'estudio' ? 'estudio_mensal' : 'pro_mensal');
      else location.assign('./planos.html?plano=' + need);
    };
    try {
      if (!document || !document.body) { go(); return false; }
      if (document.getElementById && document.getElementById('apsUpgradeBox')) return false;
      const bg = document.createElement('div');
      bg.id = 'apsUpgradeBox';
      bg.setAttribute('style', 'position:fixed;inset:0;background:rgba(0,0,0,.66);display:flex;align-items:flex-end;justify-content:center;z-index:10000');
      const box = document.createElement('div');
      box.setAttribute('style', 'background:#17171b;color:#eee;border:1px solid #d4af37;border-radius:16px 16px 0 0;padding:20px;width:100%;max-width:460px;font:15px system-ui,sans-serif');
      const h = document.createElement('h3');
      h.textContent = 'Recurso do plano ' + name;
      h.setAttribute('style', 'margin:0 0 6px;color:#d4af37');
      const p = document.createElement('p');
      p.textContent = 'Este recurso faz parte do plano ' + name + '. Faça o upgrade para liberar na hora: o pagamento é por Pix, cartão ou boleto, e o plano ativa sozinho após a confirmação.';
      const b = document.createElement('button');
      b.textContent = 'Fazer upgrade para o ' + name;
      b.setAttribute('style', 'background:#d4af37;color:#111;border:0;border-radius:10px;padding:12px 14px;font-weight:700;width:100%;cursor:pointer');
      b.addEventListener('click', () => { bg.remove(); go(); });
      const c = document.createElement('button');
      c.textContent = 'Agora não';
      c.setAttribute('style', 'background:transparent;color:#999;border:0;width:100%;margin-top:8px;padding:8px;cursor:pointer');
      c.addEventListener('click', () => bg.remove());
      box.appendChild(h); box.appendChild(p); box.appendChild(b); box.appendChild(c);
      bg.appendChild(box); document.body.appendChild(bg);
    } catch (e) { go(); }
    return false;
  }
};
