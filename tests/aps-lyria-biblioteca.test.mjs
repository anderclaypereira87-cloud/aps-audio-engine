// Teste da rota POST /biblioteca/excluir do Worker aps-lyria, com ambiente
// simulado (R2 em memória + Supabase substituído por um fetch falso).
// Rodar: node tests/aps-lyria-biblioteca.test.mjs
import assert from 'node:assert/strict';
import worker from '../workers/aps-lyria/index.js';

const ID = '123e4567-e89b-12d3-a456-426614174000';
const OUTRO_ID = '999e4567-e89b-12d3-a456-426614174999';
const ORIGIN = 'https://apsaudio.com.br';

// --- Supabase falso -------------------------------------------------------
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.includes('/auth/v1/user')) {
    if ((opts.headers?.Authorization || '') === 'Bearer token-bom') {
      return Response.json({ id: 'user-1', email: 'dono@exemplo.com' });
    }
    return new Response('{}', { status: 401 });
  }
  if (u.includes('/rest/v1/aps_maestro_songs')) {
    // A "RLS" do falso: só enxerga a música ID, e só com o token bom.
    if ((opts.headers?.Authorization || '') === 'Bearer token-bom' && u.includes('id=eq.' + ID)) {
      return Response.json([{ id: ID, r2_key: ID }]);
    }
    return Response.json([]);
  }
  throw new Error('fetch inesperado: ' + u);
};

// --- Ambiente do Worker ---------------------------------------------------
const r2 = new Map([[ID, 'bytes-do-audio'], [OUTRO_ID, 'de-outra-pessoa']]);
const env = {
  GEMINI_API_KEY: 'teste',
  SUPABASE_URL: 'https://krvwtndxkicvwpkosbgx.supabase.co',
  SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_teste',
  AUDIO: {
    async get(k) { return r2.has(k) ? { body: r2.get(k), httpMetadata: { contentType: 'audio/mpeg' } } : null; },
    async put(k, v) { r2.set(k, v); },
    async delete(k) { r2.delete(k); }
  },
  LIMITS: { async get() { return null; }, async put() {} }
};

function reqExcluir(body, headers = {}) {
  return new Request('https://aps-lyria.aps-audio.workers.dev/biblioteca/excluir', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN, ...headers },
    body: JSON.stringify(body)
  });
}

// 1) Sem token → 401, nada apagado
let res = await worker.fetch(reqExcluir({ id: ID }), env);
assert.equal(res.status, 401);
assert.ok(r2.has(ID));

// 2) Token inválido → 401
res = await worker.fetch(reqExcluir({ id: ID }, { Authorization: 'Bearer token-ruim' }), env);
assert.equal(res.status, 401);
assert.ok(r2.has(ID));

// 3) Música de outra pessoa (RLS não devolve a linha) → 404, nada apagado
res = await worker.fetch(reqExcluir({ id: OUTRO_ID }, { Authorization: 'Bearer token-bom' }), env);
assert.equal(res.status, 404);
assert.ok(r2.has(OUTRO_ID));

// 4) Dono, música dele → 200 e o objeto some do R2
res = await worker.fetch(reqExcluir({ id: ID }, { Authorization: 'Bearer token-bom' }), env);
assert.equal(res.status, 200);
const data = await res.json();
assert.equal(data.ok, true);
assert.ok(!r2.has(ID));

// 5) Id inválido → 400
res = await worker.fetch(reqExcluir({ id: 'x' }, { Authorization: 'Bearer token-bom' }), env);
assert.equal(res.status, 400);

// 6) Saúde do serviço continua respondendo
res = await worker.fetch(new Request('https://aps-lyria.aps-audio.workers.dev/saude', { headers: { Origin: ORIGIN } }), env);
assert.equal(res.status, 200);

globalThis.fetch = realFetch;
console.log('aps-lyria /biblioteca/excluir: todos os testes passaram.');
