'use strict';
/* Página inicial — seção de recursos (29/12/2026): o item "Banda
 * Brasileira Virtual" saiu da seção (pedido do dono: "é muito feio...
 * pode tirar"). A página banda.html continua no repositório; o que saiu
 * foi a entrada/link na página inicial, sem mexer nos outros recursos. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const read = p => readFileSync(path.join(ROOT, p), 'utf8');

test('a página inicial não oferece mais a Banda Brasileira Virtual', () => {
  const index = read('index.html');
  assert.ok(!index.includes('banda.html'), 'sem link para banda.html');
  assert.ok(!index.includes('Banda Brasileira Virtual'), 'sem o nome do item');
});

test('os outros recursos da mesma seção continuam lá, na ordem', () => {
  const index = read('index.html');
  for (const frag of ['kit.html', 'cifra-ao-vivo.html', 'professor.html', 'afinacao.html', 'melody-engine.html']) {
    assert.ok(index.includes('href="./' + frag + '"'), 'mantém ' + frag);
  }
  const trecho = index.slice(index.indexOf('Composição e instrumentos'), index.indexOf('Composição e instrumentos') + 700);
  assert.ok(trecho.indexOf('kit.html') < trecho.indexOf('cifra-ao-vivo.html'), 'ordem preservada');
});
