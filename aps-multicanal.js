/* APS Audio Engine — gravação multicanal (banda ao vivo).
   Núcleo puro, sem DOM: planejamento de canais, validação de limites e
   montagem dos buffers separados. A DAW (daw.html) usa isto com
   getUserMedia + ChannelSplitter; os testes rodam isto em Node. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.APSMulticanal = api;
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';
  const MAX_SIMULTANEOUS = 16; // canais gravando ao mesmo tempo
  const MAX_TRACKS = 64;       // limite de pistas do projeto (igual à DAW)

  const clampInt = (v, lo, hi, dflt) => {
    const n = Math.floor(Number(v));
    return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
  };

  /* Quantos canais pedir ao navegador: o máximo que a interface reporta
     (getCapabilities().channelCount.max), limitado ao teto simultâneo.
     Sem reporte, pede o teto e o navegador entrega o que tiver. */
  function desiredChannelCount(reportedMax) {
    const max = clampInt(reportedMax, 1, 64, 0);
    return max > 0 ? Math.min(max, MAX_SIMULTANEOUS) : MAX_SIMULTANEOUS;
  }

  /* Canais que realmente vieram no stream. */
  function actualChannelCount(settings, sourceChannelCount) {
    const fromSettings = clampInt(settings && settings.channelCount, 1, 64, 0);
    if (fromSettings > 0) return fromSettings;
    return clampInt(sourceChannelCount, 1, 64, 1);
  }

  /* Lista de canais para a tela: preserva nome/armado salvos, arma todos
     por padrão até o teto simultâneo. */
  function planChannels(actual, saved) {
    const total = clampInt(actual, 1, 64, 1);
    const prev = Array.isArray(saved) ? saved : [];
    const out = [];
    let armedCount = 0;
    for (let i = 0; i < total; i++) {
      const old = prev.find(c => c && c.index === i) || {};
      let armed = typeof old.armed === 'boolean' ? old.armed : true;
      if (armed && armedCount >= MAX_SIMULTANEOUS) armed = false;
      if (armed) armedCount++;
      out.push({
        index: i,
        armed,
        name: typeof old.name === 'string' && old.name.trim() ? old.name.slice(0, 60) : 'Canal ' + (i + 1),
      });
    }
    return out;
  }

  function armedChannels(channels) {
    return (Array.isArray(channels) ? channels : [])
      .filter(c => c && c.armed)
      .slice(0, MAX_SIMULTANEOUS);
  }

  /* Valida a tomada antes de gravar/adicionar: canais armados, espaço de
     pistas e memória. Retorna {ok:true} ou {ok:false,error}. */
  function validateTake(opts) {
    const o = opts || {};
    const armed = clampInt(o.armedCount, 0, 64, 0);
    if (armed < 1) return { ok: false, error: 'Arme pelo menos um canal para gravar.' };
    if (armed > MAX_SIMULTANEOUS)
      return { ok: false, error: 'Máximo de ' + MAX_SIMULTANEOUS + ' canais ao mesmo tempo.' };
    const existing = clampInt(o.existingTracks, 0, MAX_TRACKS, 0);
    const maxTracks = clampInt(o.maxTracks, 1, MAX_TRACKS, MAX_TRACKS);
    if (existing + armed > maxTracks)
      return { ok: false, error: 'Sem espaço: ' + existing + ' pistas + ' + armed + ' canais passa do limite de ' + maxTracks + ' pistas.' };
    const samples = Math.max(0, Math.floor(Number(o.samplesPerChannel) || 0));
    const bytes = armed * samples * 4; // Float32 mono por canal
    const used = Math.max(0, Number(o.memoryUsedBytes) || 0);
    const cap = Number(o.memoryCapBytes) || 0;
    if (cap > 0 && used + bytes > cap)
      return { ok: false, error: 'Memória insuficiente para ' + armed + ' canais nesta duração. Grave mais curto ou arme menos canais.' };
    return { ok: true, bytes };
  }

  /* Monta um buffer mono por canal a partir dos pedaços capturados.
     chunksByIndex: { [index]: Float32Array[] } (ou Map).
     createBuffer(length) deve devolver { length, getChannelData(0) }.
     Todos os canais saem com o mesmo comprimento (o menor), já sem a
     compensação de latência (skipSamples) e respeitando maxSamples. */
  function assembleBuffers(chunksByIndex, indices, opts) {
    const o = opts || {};
    const skip = Math.max(0, Math.floor(Number(o.skipSamples) || 0));
    const maxSamples = Math.max(0, Math.floor(Number(o.maxSamples) || 0));
    const get = idx => {
      const raw = chunksByIndex instanceof Map ? chunksByIndex.get(idx) : chunksByIndex[idx];
      return Array.isArray(raw) ? raw : [];
    };
    const totals = indices.map(idx => get(idx).reduce((s, a) => s + a.length, 0));
    let length = Math.min(...totals) - skip;
    if (maxSamples > 0) length = Math.min(length, maxSamples);
    length = Math.max(0, length);
    return indices.map(idx => {
      const buf = o.createBuffer(length);
      const out = buf.getChannelData(0);
      let p = 0, toSkip = skip;
      for (const chunk of get(idx)) {
        let a = chunk;
        if (toSkip > 0) {
          const k = Math.min(toSkip, a.length);
          a = a.subarray(k); toSkip -= k;
          if (!a.length) continue;
        }
        const size = Math.min(a.length, length - p);
        if (size <= 0) break;
        out.set(a.subarray(0, size), p);
        p += size;
      }
      return { index: idx, buffer: buf, samples: length };
    });
  }

  return {
    MAX_SIMULTANEOUS, MAX_TRACKS,
    desiredChannelCount, actualChannelCount,
    planChannels, armedChannels, validateTake, assembleBuffers,
  };
});
