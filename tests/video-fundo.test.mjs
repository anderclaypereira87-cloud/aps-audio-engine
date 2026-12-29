import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BG_TYPES, BG_DEFAULTS, BG_SOLID_PRESETS, APS_BG,
  isValidHexColor, clampFeather, normalizeBgState, describeBgType,
  apsBackgroundLayout, maskSize, blurredSize, coverRect,
  shouldSegment, MASK_MAX_SIDE, BLUR_MAX_SIDE, SEGMENT_STEP_SECONDS,
} from '../aps-video-fundo-core.js';
import { MEDIAPIPE_CDN } from '../aps-video-fundo.js';

/* ============ estado das opções ============ */

test('normalizeBgState: padrão é desligado, fundo APS, azul-marinho, borda 6', () => {
  assert.deepEqual(normalizeBgState(null), BG_DEFAULTS);
  assert.deepEqual(normalizeBgState(undefined), BG_DEFAULTS);
  assert.deepEqual(normalizeBgState('lixo'), BG_DEFAULTS);
  assert.deepEqual(BG_TYPES, ['aps', 'image', 'solid', 'blur']);
});

test('normalizeBgState: tipo desconhecido cai para aps; os quatro tipos valem', () => {
  assert.equal(normalizeBgState({ type: 'espaco' }).type, 'aps');
  for (const t of BG_TYPES) assert.equal(normalizeBgState({ type: t }).type, t);
  assert.equal(normalizeBgState({ enabled: 1 }).enabled, true);
  assert.equal(normalizeBgState({ enabled: 0 }).enabled, false);
});

test('normalizeBgState: cor inválida cai para o azul-marinho; válida é normalizada', () => {
  assert.equal(normalizeBgState({ color: 'vermelho' }).color, '#050d1f');
  assert.equal(normalizeBgState({ color: '#fff' }).color, '#050d1f');
  assert.equal(normalizeBgState({ color: '#E0AA33' }).color, '#e0aa33');
  assert.equal(normalizeBgState({ color: 42 }).color, '#050d1f');
  assert.equal(isValidHexColor('#0a1730'), true);
  assert.equal(isValidHexColor('#0A1730'), true);
  assert.equal(isValidHexColor('0a1730'), false);
  assert.equal(isValidHexColor('#0a173'), false);
});

test('clampFeather prende a borda em 0..20 e cai para 6 no inválido', () => {
  assert.equal(clampFeather(0), 0);
  assert.equal(clampFeather(20), 20);
  assert.equal(clampFeather(-3), 0);
  assert.equal(clampFeather(99), 20);
  assert.equal(clampFeather(7.6), 8);
  assert.equal(clampFeather(NaN), 6);
  assert.equal(normalizeBgState({ feather: 99 }).feather, 20);
  assert.equal(normalizeBgState({}).feather, 6);
});

test('normalizeBgState: nome da imagem é texto curto, nunca objeto', () => {
  assert.equal(normalizeBgState({ imageName: 'praia.jpg' }).imageName, 'praia.jpg');
  assert.equal(normalizeBgState({ imageName: { nome: 'x' } }).imageName, '');
  assert.equal(normalizeBgState({ imageName: 'a'.repeat(300) }).imageName.length, 120);
});

test('predefinições de cor: todas hex válidas, com o azul-marinho APS primeiro', () => {
  assert.ok(BG_SOLID_PRESETS.length >= 5);
  for (const p of BG_SOLID_PRESETS) {
    assert.ok(isValidHexColor(p.value), p.value);
    assert.ok(p.label.length > 2);
  }
  assert.equal(BG_SOLID_PRESETS[0].value, '#050d1f');
});

test('describeBgType fala a língua da tela para os quatro fundos', () => {
  assert.match(describeBgType('aps'), /APS/);
  assert.match(describeBgType('image'), /imagem/);
  assert.match(describeBgType('solid'), /cor/);
  assert.match(describeBgType('blur'), /desfocado/);
  assert.match(describeBgType('???'), /APS/);
});

/* ============ o fundo APS (logo + site) ============ */

test('fundo APS retrato: logo centrada no topo, site em dourado embaixo', () => {
  const L = apsBackgroundLayout(720, 1280);
  assert.equal(L.portrait, true);
  assert.equal(L.gradient.from, '#050d1f');
  assert.equal(L.gradient.to, '#0a1730');
  assert.equal(L.gradient.y1, 1280);
  // logo: selo centrado, dentro do quadro, na faixa de cima
  assert.ok(Math.abs(L.logo.x + L.logo.size / 2 - 360) <= 1);
  assert.ok(L.logo.y >= 0 && L.logo.y + L.logo.size <= 1280 * 0.45, 'logo fica na parte de cima');
  assert.ok(L.logo.size >= 150 && L.logo.size <= 300);
  // site: centrado, perto do rodapé, em dourado, com a linha acima dele
  assert.equal(L.site.text, 'apsaudio.com.br');
  assert.equal(L.site.color, '#e0aa33');
  assert.equal(L.site.cx, 360);
  assert.ok(L.site.y > 1280 * 0.9 && L.site.y <= 1280);
  assert.ok(L.line.y < L.site.y, 'linha fica acima do site');
  assert.ok(L.line.x0 < L.site.cx && L.line.x1 > L.site.cx, 'linha centrada no site');
  assert.equal(APS_BG.logoPath, './icon-512.png');
});

test('fundo APS paisagem: logo dimensionada pela altura, tudo dentro do quadro', () => {
  const L = apsBackgroundLayout(1280, 720);
  assert.equal(L.portrait, false);
  assert.ok(Math.abs(L.logo.x + L.logo.size / 2 - 640) <= 1);
  assert.ok(L.logo.y + L.logo.size <= 720 * 0.5);
  assert.ok(L.site.fontPx >= 13);
  assert.ok(L.site.y > 720 * 0.9 && L.site.y <= 720);
  assert.ok(L.glow.r >= 1280 * 0.7);
});

test('fundo APS em quadro pequeno não estoura nem some', () => {
  const L = apsBackgroundLayout(320, 240);
  assert.ok(L.logo.size > 0);
  assert.ok(L.site.fontPx >= 13);
  assert.ok(L.line.width >= 2);
  assert.ok(L.logo.x >= 0 && L.logo.x + L.logo.size <= 320);
});

/* ============ máscara, desfoque e cobertura ============ */

test('maskSize reduz para o lado maior de 256, sem ampliar, sempre par', () => {
  assert.deepEqual(maskSize(1920, 1080), { width: 256, height: 144 });
  assert.deepEqual(maskSize(720, 1280), { width: 144, height: 256 });
  assert.deepEqual(maskSize(100, 80), { width: 100, height: 80 });
  const s = maskSize(1919, 1079);
  assert.equal(s.width % 2, 0);
  assert.equal(s.height % 2, 0);
  assert.ok(Math.max(s.width, s.height) <= MASK_MAX_SIDE);
  assert.deepEqual(maskSize(0, 0), { width: 256, height: 144 });
  assert.equal(MASK_MAX_SIDE, 256);
});

test('blurredSize reduz o fundo a no máximo 48 px de lado', () => {
  const s = blurredSize(1280, 720);
  assert.ok(Math.max(s.width, s.height) <= BLUR_MAX_SIDE);
  assert.ok(Math.abs(s.width / s.height - 1280 / 720) < 0.1, 'proporção aproximada (arredondamento par em 48 px)');
  assert.deepEqual(blurredSize(30, 20), { width: 30, height: 20 });
  assert.equal(BLUR_MAX_SIDE, 48);
});

test('coverRect cobre o destino mantendo a proporção (cortando as bordas)', () => {
  // imagem paisagem num quadro retrato: sobra dos lados, nada de faixa
  const r = coverRect(1600, 900, 720, 1280);
  assert.ok(r.dw >= 720 && r.dh >= 1280);
  assert.ok(r.dx <= 0 && r.dy <= 0);
  assert.ok(Math.abs(r.dw / r.dh - 1600 / 900) < 0.01);
  // imagem retrato num quadro paisagem
  const r2 = coverRect(900, 1600, 1280, 720);
  assert.ok(r2.dw >= 1280 && r2.dh >= 720);
  // mesmo tamanho: sem deslocamento
  assert.deepEqual(coverRect(720, 1280, 720, 1280), { dx: 0, dy: 0, dw: 720, dh: 1280 });
  // inválido não quebra
  const r3 = coverRect(0, 0, 100, 100);
  assert.ok(r3.dw >= 100 && r3.dh >= 100);
});

test('shouldSegment só re-segmenta quando o vídeo anda um quadro', () => {
  assert.equal(shouldSegment(NaN, 10), true);
  assert.equal(shouldSegment(undefined, 10), true);
  assert.equal(shouldSegment(10, 10), false);
  assert.equal(shouldSegment(10, 10 + SEGMENT_STEP_SECONDS / 2), false);
  assert.equal(shouldSegment(10, 10 + SEGMENT_STEP_SECONDS), true);
  assert.equal(shouldSegment(10, 10 - 1), true); // busca para trás também re-segmenta
  assert.equal(shouldSegment(10, NaN), false);
  assert.ok(Math.abs(SEGMENT_STEP_SECONDS - 1 / 30) < 1e-12);
});

/* ============ motor: preguiçoso e dos CDNs oficiais ============ */

test('MEDIAPIPE_CDN aponta para jsdelivr (bundle/wasm) e o modelo oficial do Google', () => {
  assert.match(MEDIAPIPE_CDN.bundle, /cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@/);
  assert.match(MEDIAPIPE_CDN.wasm, /cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@/);
  assert.match(MEDIAPIPE_CDN.model, /storage\.googleapis\.com\/mediapipe-models\/image_segmenter\/selfie_segmenter\//);
  assert.match(MEDIAPIPE_CDN.model, /\.tflite$/);
});

test('o motor só entra por import dinâmico — nada de MediaPipe no carregamento da página', () => {
  const glue = readFileSync(new URL('../aps-video-fundo.js', import.meta.url), 'utf8');
  assert.ok(glue.includes('await import(MEDIAPIPE_CDN.bundle)'), 'import dinâmico do bundle');
  assert.ok(!/^import .*tasks-vision/m.test(glue), 'sem import estático do MediaPipe');
  assert.ok(!/^import .*tasks-vision/m.test(readFileSync(new URL('../aps-video-editor.js', import.meta.url), 'utf8')),
    'o editor também não importa MediaPipe estaticamente');
  assert.ok(glue.includes('segmentForVideo'), 'usa a segmentação em modo vídeo');
  assert.ok(glue.includes('destination-in'), 'recorte pela máscara como alfa');
});

/* ============ ligações na página e no SW ============ */

test('fundo na página: seção, controles e os quatro tipos existem', () => {
  const html = readFileSync(new URL('../editor-video.html', import.meta.url), 'utf8');
  for (const id of ['stepFundo', 'bgToggle', 'bgStatus', 'fundoCanvas', 'bgOptions',
    'bgImageBox', 'bgImageFile', 'bgImageName', 'bgColorBox', 'bgColor', 'bgFeather', 'bgFeatherVal']) {
    assert.ok(html.includes('id="' + id + '"'), 'editor-video.html tem #' + id);
  }
  for (const t of ['aps', 'image', 'solid', 'blur']) {
    assert.ok(html.includes('data-bgtype="' + t + '"'), 'botão do fundo ' + t);
  }
  for (const p of BG_SOLID_PRESETS) {
    assert.ok(html.includes('data-bgcolor="' + p.value + '"'), 'amostra de cor ' + p.value);
  }
  assert.ok(html.includes('aps-video-editor.js?v=3'), 'página carrega o editor com o fundo');
});

test('fundo no editor: mesma composição na prévia e na exportação', () => {
  const js = readFileSync(new URL('../aps-video-editor.js', import.meta.url), 'utf8');
  assert.ok(js.includes("from './aps-video-fundo.js'"), 'editor importa a cola do fundo');
  assert.ok(js.includes("from './aps-video-fundo-core.js'"), 'editor importa o núcleo do fundo');
  assert.ok(js.includes('fundo.drawComposite(ctx, video'), 'prévia desenha pela composição');
  assert.ok(js.includes('fundo.drawComposite(c2d, video'), 'exportação desenha pela MESMA composição');
  assert.ok(js.includes('fundo.ensureEngine()'), 'motor ligado sob demanda (prévia e exportação)');
  assert.ok(js.includes('fundo.resetMask()'), 'trocar de vídeo zera a máscara');
  assert.ok(js.includes('describeBgType'), 'plano da exportação cita o fundo escolhido');
});

test('fundo no SW 4.0.41: módulos novos e a logo entram no shell', () => {
  const sw = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
  assert.ok(sw.includes("const CACHE='aps-shell-4.0.41'"), 'cache novo');
  for (const f of ['aps-video-fundo.js', 'aps-video-fundo-core.js', 'icon-512.png', 'editor-video.html']) {
    assert.ok(sw.includes("'" + f + "'"), 'SW serve ' + f);
  }
});
