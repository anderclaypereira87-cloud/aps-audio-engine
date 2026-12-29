/* APS — Editor de vídeo: remoção de fundo (núcleo puro, sem DOM, sem rede).
 * Concentra as contas do recurso: estado das opções, o desenho do fundo
 * APS (gradiente + logo + site), o tamanho da máscara de segmentação, o
 * ajuste de borda e o fundo desfocado. A segmentação em si (MediaPipe no
 * navegador, carregada sob demanda) e a composição em canvas vivem em
 * aps-video-fundo.js. Testado em tests/video-fundo.test.mjs. */

export const BG_TYPES = ['aps', 'image', 'solid', 'blur'];

export const BG_DEFAULTS = { enabled: false, type: 'aps', color: '#050d1f', feather: 6, imageName: '' };

export const BG_SOLID_PRESETS = [
  { value: '#050d1f', label: 'Azul-marinho APS' },
  { value: '#000000', label: 'Preto' },
  { value: '#ffffff', label: 'Branco' },
  { value: '#23262b', label: 'Grafite' },
  { value: '#2e0a18', label: 'Vinho' },
  { value: '#0b2e1f', label: 'Verde-escuro' },
];

/* A marca do fundo pronto: as cores do site (azul-marinho #050d1f →
 * #0a1730, dourado #e0aa33), a logo oficial do repositório e o site. */
export const APS_BG = {
  gradientFrom: '#050d1f',
  gradientTo: '#0a1730',
  gold: '#e0aa33',
  site: 'apsaudio.com.br',
  logoPath: './icon-512.png',
};

export function isValidHexColor(v) {
  return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);
}

export function clampFeather(v) {
  v = Number(v);
  if (!Number.isFinite(v)) return BG_DEFAULTS.feather;
  return Math.min(20, Math.max(0, Math.round(v)));
}

/* Estado das opções do fundo, sempre limpo: tipo desconhecido cai para o
 * fundo APS, cor inválida cai para o azul-marinho e a borda fica na faixa. */
export function normalizeBgState(input) {
  const src = input && typeof input === 'object' ? input : {};
  return {
    enabled: !!src.enabled,
    type: BG_TYPES.includes(src.type) ? src.type : 'aps',
    color: isValidHexColor(src.color) ? src.color.toLowerCase() : BG_DEFAULTS.color,
    feather: clampFeather(src.feather),
    imageName: typeof src.imageName === 'string' ? src.imageName.slice(0, 120) : '',
  };
}

export function describeBgType(type) {
  switch (type) {
    case 'image': return 'imagem própria';
    case 'solid': return 'cor sólida';
    case 'blur': return 'fundo original desfocado';
    default: return 'fundo APS (logo + site)';
  }
}

/* Desenho do fundo APS para um quadro de w×h: gradiente azul-marinho,
 * brilho suave no canto (o mesmo gesto do fundo do site), a logo como
 * selo no topo e o site em dourado embaixo, com uma linha fina acima.
 * A pessoa recortada ocupa o meio — logo e site ficam nas faixas livres.
 * Tudo em números, para testar sem canvas. */
export function apsBackgroundLayout(width, height) {
  const w = Math.max(2, Math.round(Number(width) || 0));
  const h = Math.max(2, Math.round(Number(height) || 0));
  const portrait = h >= w;
  const logoSize = Math.round(portrait ? w * 0.30 : h * 0.26);
  const siteFontPx = Math.max(13, Math.round(portrait ? w * 0.052 : w * 0.026));
  const siteY = Math.round(h * 0.945);
  const lineHalf = Math.round(siteFontPx * 4.6);
  return {
    portrait,
    gradient: { x0: 0, y0: 0, x1: 0, y1: h, from: APS_BG.gradientFrom, to: APS_BG.gradientTo },
    glow: { x: Math.round(w * 0.6), y: Math.round(-h * 0.10), r: Math.round(Math.max(w, h) * 0.8) },
    logo: { x: Math.round((w - logoSize) / 2), y: Math.round(h * 0.04), size: logoSize },
    line: {
      x0: Math.round(w / 2 - lineHalf), x1: Math.round(w / 2 + lineHalf),
      y: Math.round(siteY - siteFontPx * 1.15),
      width: Math.max(2, Math.round(siteFontPx * 0.09)), color: APS_BG.gold,
    },
    site: { text: APS_BG.site, cx: Math.round(w / 2), y: siteY, fontPx: siteFontPx, color: APS_BG.gold },
  };
}

/* Prende w×h dentro do lado maior, sem ampliar, com números pares —
 * serve para a máscara de segmentação e para o fundo desfocado. */
function fitWithin(srcW, srcH, maxSide, fallback) {
  let w = Math.round(Number(srcW) || 0);
  let h = Math.round(Number(srcH) || 0);
  if (!w || !h) return { width: fallback.width, height: fallback.height };
  const scale = Math.min(1, maxSide / Math.max(w, h));
  w = Math.max(2, Math.round(w * scale / 2) * 2);
  h = Math.max(2, Math.round(h * scale / 2) * 2);
  return { width: w, height: h };
}

/* A segmentação roda numa cópia pequena do quadro (lado maior de 256 px):
 * é o que deixa o recorte viável no celular, e a máscara ampliada com
 * suavização já nasce com a borda macia. */
export const MASK_MAX_SIDE = 256;
export function maskSize(srcW, srcH, maxSide = MASK_MAX_SIDE) {
  return fitWithin(srcW, srcH, maxSide, { width: 256, height: 144 });
}

/* O fundo desfocado é o quadro reduzido a no máximo 48 px de lado e
 * ampliado de volta com suavização: desfoque barato, sem filtro. */
export const BLUR_MAX_SIDE = 48;
export function blurredSize(srcW, srcH, maxSide = BLUR_MAX_SIDE) {
  return fitWithin(srcW, srcH, maxSide, { width: 48, height: 27 });
}

/* Retângulo de destino que COBRE w×h com a imagem srcW×srcH, mantendo a
 * proporção e cortando o que sobra nas bordas (fundo de imagem própria). */
export function coverRect(srcW, srcH, dstW, dstH) {
  const sw = Math.max(1, Number(srcW) || 1);
  const sh = Math.max(1, Number(srcH) || 1);
  const dw0 = Math.max(1, Number(dstW) || 1);
  const dh0 = Math.max(1, Number(dstH) || 1);
  const scale = Math.max(dw0 / sw, dh0 / sh);
  const dw = Math.round(sw * scale);
  const dh = Math.round(sh * scale);
  return { dx: Math.round((dw0 - dw) / 2), dy: Math.round((dh0 - dh) / 2), dw, dh };
}

/* Só vale segmentar de novo quando o vídeo andou pelo menos um quadro
 * desde a última máscara — a máscara é reaproveitada entre quadros. */
export const SEGMENT_STEP_SECONDS = 1 / 30;
export function shouldSegment(lastVideoTime, videoTime) {
  if (!Number.isFinite(videoTime)) return false;
  if (!Number.isFinite(lastVideoTime)) return true;
  return Math.abs(videoTime - lastVideoTime) >= SEGMENT_STEP_SECONDS - 1e-9;
}
