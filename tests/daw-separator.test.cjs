'use strict';
/* Separador dentro da DAW (29/12/2026): a biblioteca de loops embutidos
 * saiu da DAW e, no lugar dela, entrou o painel do separador — separação
 * na nuvem pelo mesmo contrato do separador (proxy MVSEP + APSQuota) e
 * bateria por peças pelos mesmos módulos da tela de peças, com a entrega
 * pelos mesmos canais (IndexedDB + eventos) que os receptores da DAW já
 * escutam. Estes testes cobrem a lógica pura do módulo novo e as
 * ligações estáticas (página, scripts, SW). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, existsSync } = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const read = p => readFileSync(path.join(ROOT, p), 'utf8');
const sep = require(path.join(ROOT, 'aps-daw-separator.js'));

test('mapStem reconhece os tipos do MVSEP como o separador', () => {
  assert.equal(sep.mapStem('Vocals'), 'vocals');
  assert.equal(sep.mapStem('voz_final'), 'vocals');
  assert.equal(sep.mapStem('drums'), 'drums');
  assert.equal(sep.mapStem('Bateria.mp3'), 'drums');
  assert.equal(sep.mapStem('bass'), 'bass');
  assert.equal(sep.mapStem('baixo'), 'bass');
  assert.equal(sep.mapStem('guitarra'), 'guitar');
  assert.equal(sep.mapStem('teclado'), 'piano');
  assert.equal(sep.mapStem('other'), 'other');
  assert.equal(sep.mapStem('outro'), 'other');
  assert.equal(sep.mapStem('desconhecido'), null);
  assert.equal(sep.mapStem(''), null);
  assert.equal(sep.mapStem(null), null);
});

test('instrumentsForMode: 4 pistas sem guitarra/piano; 6 com todos', () => {
  assert.deepEqual(sep.instrumentsForMode('4'), ['vocals', 'drums', 'bass', 'other']);
  assert.deepEqual(sep.instrumentsForMode('6'), ['vocals', 'drums', 'bass', 'guitar', 'piano', 'other']);
  assert.deepEqual(sep.instrumentsForMode('x'), ['vocals', 'drums', 'bass', 'other']);
});

test('stemFileEntry nomeia pelo STEM_MAP e escolhe a extensão pelo tipo do blob', () => {
  const mp3 = new Blob(['a'], { type: 'audio/mpeg' });
  assert.deepEqual({ ...sep.stemFileEntry('vocals', mp3), blob: null }, { id: 'vocals', name: 'Voz.mp3', type: 'audio/mpeg', blob: null });
  const wav = new Blob(['a'], { type: 'audio/wav' });
  assert.equal(sep.stemFileEntry('drums', wav).name, 'Bateria.wav');
  const semTipo = new Blob(['a'], { type: '' });
  assert.equal(sep.stemFileEntry('bass', semTipo).name, 'Baixo.mp3'); // desconhecido cai para mp3, como no separador
  assert.equal(sep.stemFileEntry('nada', mp3), null);
  assert.equal(sep.stemFileEntry('vocals', null), null);
});

test('buildStemsRow monta a entrega no formato que o receptor da DAW consome', () => {
  const blobs = { vocals: new Blob(['v'], { type: 'audio/mpeg' }), drums: new Blob(['d'], { type: 'audio/mpeg' }) };
  const row = sep.buildStemsRow('minha-musica.mp3', blobs, ['vocals', 'drums', 'bass']);
  assert.equal(row.name, 'minha-musica');
  assert.equal(row.stems.length, 2); // bass não veio do serviço: fica de fora, sem inventar
  assert.deepEqual(row.stems.map(s => s.id), ['vocals', 'drums']);
  assert.ok(row.id && row.createdAt > 0);
});

test('buildPiecesRow prende o BPM e aceita MIDI nulo', () => {
  const row = sep.buildPiecesRow('bateria', 999, [{ id: 'kick' }], null);
  assert.equal(row.bpm, 240);
  assert.equal(row.midi, null);
  assert.equal(row.pieces.length, 1);
  assert.equal(sep.buildPiecesRow('b', 30, [], null).bpm, 40);
  assert.equal(sep.buildPiecesRow('b', 'abc', [], null).bpm, 120);
});

test('o módulo novo fala com o mesmo serviço, a mesma cota e as mesmas entregas', () => {
  const js = read('aps-daw-separator.js');
  for (const frag of [
    'https://aps-mvsep.aps-audio.workers.dev', "'/create'", "'/status?hash='", "'/download?url='",
    "'sep_type','20'", "'add_opt1','2'",
    'APSQuota', 'ensureStart', 'chargeJob', 'aps_mvsep_pending_v1',
    'aps-stems-transfer-v1', 'aps:import-transferred-stems',
    'aps-drum-pieces-transfer-v1', 'aps:import-drum-pieces',
    'APSQuota.renderBalance', 'APSShare',
  ]) assert.ok(js.includes(frag), 'aps-daw-separator.js contém ' + frag);
  for (const frag of ['APSDrumPieces', 'analyze', 'buildMap', 'renderPieces', 'pcmToWav', 'kits/kits.json', 'toMidi']) {
    assert.ok(js.includes(frag), 'caminho das peças usa ' + frag);
  }
});

test('DAW sem loops: painel e script da biblioteca saíram; o separador entrou no mesmo lugar', () => {
  const daw = read('daw.html');
  assert.ok(!daw.includes('aps-loops.js'), 'daw.html não carrega mais aps-loops.js');
  assert.ok(!daw.includes('apsLoopsPanel'), 'daw.html não tem mais o painel de loops');
  assert.ok(daw.includes('id="apsSeparatorPanel"'), 'painel do separador existe');
  assert.ok(daw.includes("$('apsSeparatorPanel')"), 'a aba Gravação mostra o painel do separador');
  for (const src of ['aps-daw-separator.js', 'aps-quota.js', 'aps-drum-pieces.js', 'aps-drum-timbre.js', 'aps-drum-kit-map.js']) {
    assert.ok(daw.includes(src), 'daw.html carrega ' + src);
  }
  // O arquivo da biblioteca continua no repositório (a suíte de travas o lê);
  // ele só não é mais carregado pela DAW.
  assert.ok(existsSync(path.join(ROOT, 'aps-loops.js')), 'aps-loops.js continua no repositório');
  assert.ok(read('aps-loops.js').includes("root.APSPlan.deny('loops.biblioteca')"), 'a trava dos loops segue no arquivo, intocada');
});

test('UI Pro (aps-daw-pro.js): sem botão de loops; a aba Separador abre o painel do separador', () => {
  const pro = read('aps-daw-pro.js');
  // O defeito (29/12/2026): a UI Pro — a que o dono usa no celular — manteve
  // o botão "🇧🇷 Loops" apontando para o painel removido (apsLoopsPanel) e
  // não tinha caminho nenhum para o Separador, que só existia na UI clássica.
  assert.ok(!pro.includes('apsLoopsPanel'), 'UI Pro não referencia o painel de loops removido');
  assert.ok(!pro.includes('data-tab="loops"'), 'UI Pro não tem mais a aba de loops');
  assert.ok(!pro.includes('🇧🇷 Loops'), 'o botão "🇧🇷 Loops" saiu da barra da UI Pro');
  assert.ok(pro.includes("separador:()=>[$('apsSeparatorPanel')]"), 'o mapa de painéis da UI Pro adota o painel do separador');
  assert.ok(pro.includes('data-tab="separador"'), 'a UI Pro tem a aba do separador');
  assert.ok(pro.includes('✂️ Separador'), 'a aba usa o mesmo nome do painel (✂️ Separador)');
  // O painel continua sendo o MESMO elemento nas duas interfaces: o módulo
  // o preenche por id e a adoção da UI Pro só muda o elemento de lugar.
  const daw = read('daw.html');
  assert.ok(daw.includes('id="apsSeparatorPanel"'), 'o painel do separador segue no daw.html');
  assert.ok(daw.includes('aps-daw-pro.js?v=345'), 'daw.html fixa a versão nova da UI Pro');
});

test('SW registra os arquivos novos do separador na DAW e o cache é o 4.0.38', () => {
  const sw = read('sw.js');
  assert.match(sw, /aps-shell-4\.0\.38/);
  for (const f of ["'aps-daw-separator.js'", "'aps-drum-kit-map.js'", "'aps-drum-timbre.js'"]) {
    assert.ok(sw.includes(f), 'SW precarrega ' + f);
  }
});
