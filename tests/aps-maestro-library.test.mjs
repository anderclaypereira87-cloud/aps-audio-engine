// Testes das funções puras da biblioteca "Minhas músicas" (aps-maestro-library.js).
// Rodar: node tests/aps-maestro-library.test.mjs
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const lib = require('../aps-maestro-library.js');

const ID = '123e4567-e89b-12d3-a456-426614174000';
const USER = '223e4567-e89b-12d3-a456-426614174001';

// titleFrom
assert.equal(lib.titleFrom({ prompt: 'forró pé de serra com sanfona' }), 'forró pé de serra com sanfona');
assert.equal(lib.titleFrom({ prompt: '  espaços   demais  ' }), 'espaços demais');
assert.ok(lib.titleFrom({ prompt: 'x'.repeat(100) }).length <= 48);
assert.equal(lib.titleFrom({ prompt: '', fallback: 'Forró' }), 'Forró');
assert.equal(lib.titleFrom({}), 'Música sem título');

// buildRow: id da geração vira id da linha e chave do R2
const row = lib.buildRow({
  id: ID, prompt: 'um xote lento', lyrics: 'letra...', estilo: 'forro', modo: 'completa',
  model: 'lyria-3.5', url: 'https://exemplo/audio/' + ID, mime: 'audio/mpeg',
  size: 123456, durationSec: 95.26, fromRef: true, titleSource: 'um xote lento'
}, USER);
assert.equal(row.id, ID);
assert.equal(row.r2_key, ID);
assert.equal(row.user_id, USER);
assert.equal(row.title, 'um xote lento');
assert.equal(row.modo, 'completa');
assert.equal(row.duration_sec, 95.3);
assert.equal(row.size_bytes, 123456);
assert.equal(row.from_ref, true);

// buildRow: rejeita id que não é UUID e usuário vazio
assert.throws(() => lib.buildRow({ id: 'sem-uuid' }, USER));
assert.throws(() => lib.buildRow({ id: ID }, null));

// buildRow: modo desconhecido cai para clip; campos vazios viram null
const row2 = lib.buildRow({ id: ID, modo: 'qualquer' }, USER);
assert.equal(row2.modo, 'clip');
assert.equal(row2.prompt, null);
assert.equal(row2.duration_sec, null);

// parseRow + audioUrlFor
const parsed = lib.parseRow({
  id: ID, r2_key: ID, title: '  Meu xote ', created_at: '2026-12-28T10:00:00Z',
  duration_sec: '30', modo: 'clip', audio_url: '', mime: 'audio/mpeg'
});
assert.equal(parsed.title, 'Meu xote');
assert.equal(parsed.durationSec, 30);
assert.equal(lib.audioUrlFor(parsed, 'https://worker.exemplo/'), 'https://worker.exemplo/audio/' + ID);
assert.equal(lib.audioUrlFor({ ...parsed, audioUrl: 'https://cdn.exemplo/a.mp3' }), 'https://cdn.exemplo/a.mp3');
assert.throws(() => lib.parseRow({ id: ID, r2_key: 'invalida' }));

// fmtDuration / fmtDate
assert.equal(lib.fmtDuration(65), '1:05');
assert.equal(lib.fmtDuration(30), '0:30');
assert.equal(lib.fmtDuration(null), '');
assert.ok(lib.fmtDate('2026-12-28T10:00:00Z').includes('28/12/2026'));
assert.equal(lib.fmtDate('não é data'), '');

console.log('aps-maestro-library: todos os testes passaram.');
