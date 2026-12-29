/* APS — Editor de vídeo: remoção de fundo no navegador (cola da página).
 * Segmentação de pessoa com MediaPipe Tasks Vision (ImageSegmenter +
 * modelo selfie_segmenter), carregada de forma PREGUIÇOSA dos CDNs
 * oficiais: nada é baixado até a pessoa ligar "Tirar o fundo" — mesmo
 * gesto do conversor ffmpeg.wasm, que só baixa no caminho de falha.
 * A composição (fundo novo + pessoa recortada) é uma função só,
 * drawComposite, usada IGUAL pela prévia e pela exportação: o que se vê
 * é o que sai. As contas puras vivem em aps-video-fundo-core.js. */
import {
  normalizeBgState, apsBackgroundLayout, maskSize, coverRect, blurredSize,
  shouldSegment, APS_BG,
} from './aps-video-fundo-core.js';

export const MEDIAPIPE_CDN = {
  bundle: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs',
  wasm: 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm',
  model: 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/1/selfie_segmenter.tflite',
};

export function createFundo({ onStatus } = {}) {
  let bg = normalizeBgState(null);
  let segmenter = null;
  let enginePromise = null;
  let labels = [];
  let logoImg = null;
  let bgImg = null;
  let lastSegVideoTime = NaN;
  let lastSegTs = 0;
  let hasMask = false;

  const segCanvas = document.createElement('canvas');
  const maskCanvas = document.createElement('canvas');
  const personCanvas = document.createElement('canvas');
  const blurCanvas = document.createElement('canvas');

  function status(msg, bad) { if (onStatus) onStatus(msg, bad); }

  function setState(next) { bg = normalizeBgState(next); return bg; }
  function getState() { return { ...bg }; }
  function setLogo(img) { logoImg = img || null; }
  function setImage(img) { bgImg = img || null; }
  function ready() { return !!segmenter; }
  function resetMask() { hasMask = false; lastSegVideoTime = NaN; }

  /* Baixa e liga o motor de segmentação. GPU primeiro; se o aparelho
   * recusar, tenta CPU. Só roda na primeira vez que o fundo é ligado —
   * e precisa de internet nessa primeira vez. */
  async function ensureEngine() {
    if (segmenter) return true;
    if (enginePromise) return enginePromise;
    enginePromise = (async () => {
      status('Baixando o recorte de fundo — é um modelo pequeno e só baixa na primeira vez…');
      const vision = await import(MEDIAPIPE_CDN.bundle);
      const fileset = await vision.FilesetResolver.forVisionTasks(MEDIAPIPE_CDN.wasm);
      const make = delegate => vision.ImageSegmenter.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MEDIAPIPE_CDN.model, delegate },
        runningMode: 'VIDEO',
        outputConfidenceMasks: true,
        outputCategoryMask: true,
      });
      try { segmenter = await make('GPU'); } catch { segmenter = await make('CPU'); }
      try { labels = segmenter.getLabels() || []; } catch { labels = []; }
      status('Recorte de fundo pronto. Toque em tocar na prévia para ver o efeito.');
      return true;
    })();
    enginePromise.catch(() => { enginePromise = null; });
    return enginePromise;
  }

  /* Qual máscara de confiança é a da pessoa? Pelos rótulos do modelo;
   * sem rótulo claro: uma máscara só = ela mesma; duas ou mais = a
   * segunda (a convenção dos modelos de selfie é fundo, pessoa). */
  function personMaskIndex(result) {
    const masks = (result && result.confidenceMasks) || [];
    const li = labels.findIndex(l => /person/i.test(l));
    if (li >= 0 && masks[li]) return li;
    if (masks.length === 1) return 0;
    if (masks.length >= 2) return 1;
    return -1;
  }

  /* Segmenta o quadro atual do vídeo na cópia pequena e guarda a máscara
   * como canvas (branco com alfa = confiança de ser pessoa). Devolve
   * false sem lançar quando algo não sai — a composição cai para o
   * quadro inteiro e nada trava. */
  function runSegmentation(video) {
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!segmenter || !vw || !vh) return false;
    const size = maskSize(vw, vh);
    if (segCanvas.width !== size.width || segCanvas.height !== size.height) {
      segCanvas.width = size.width; segCanvas.height = size.height;
    }
    const sctx = segCanvas.getContext('2d');
    try { sctx.drawImage(video, 0, 0, size.width, size.height); } catch { return false; }
    let ts = Math.round(performance.now());
    if (ts <= lastSegTs) ts = lastSegTs + 1;
    lastSegTs = ts;
    let result;
    try { result = segmenter.segmentForVideo(segCanvas, ts); } catch { return false; }
    let data = null, mw = 0, mh = 0;
    try {
      const idx = personMaskIndex(result);
      if (idx >= 0 && result.confidenceMasks && result.confidenceMasks[idx]) {
        const m = result.confidenceMasks[idx];
        mw = m.width; mh = m.height;
        data = Float32Array.from(m.getAsFloat32Array());
      } else if (result.categoryMask) {
        const m = result.categoryMask;
        mw = m.width; mh = m.height;
        const cat = m.getAsUint8Array();
        const li = labels.findIndex(l => /person/i.test(l));
        const pv = li >= 0 ? li : 1;
        data = new Float32Array(cat.length);
        for (let i = 0; i < cat.length; i++) data[i] = cat[i] === pv ? 1 : 0;
      }
    } catch { data = null; }
    try { ((result && result.confidenceMasks) || []).forEach(m => { if (m.close) m.close(); }); } catch { /* ok */ }
    try { if (result && result.categoryMask && result.categoryMask.close) result.categoryMask.close(); } catch { /* ok */ }
    if (!data || !mw || !mh) return false;
    if (maskCanvas.width !== mw || maskCanvas.height !== mh) { maskCanvas.width = mw; maskCanvas.height = mh; }
    const mctx = maskCanvas.getContext('2d');
    const img = mctx.createImageData(mw, mh);
    for (let i = 0; i < data.length; i++) {
      const v = data[i] < 0 ? 0 : data[i] > 1 ? 1 : data[i];
      const o = i * 4;
      img.data[o] = 255; img.data[o + 1] = 255; img.data[o + 2] = 255;
      img.data[o + 3] = Math.round(v * 255);
    }
    mctx.putImageData(img, 0, 0);
    lastSegVideoTime = video.currentTime;
    hasMask = true;
    return true;
  }

  function drawBackground(ctx, video, w, h) {
    if (bg.type === 'solid') {
      ctx.fillStyle = bg.color;
      ctx.fillRect(0, 0, w, h);
      return;
    }
    if (bg.type === 'image' && bgImg) {
      const r = coverRect(bgImg.naturalWidth || bgImg.width, bgImg.naturalHeight || bgImg.height, w, h);
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(bgImg, r.dx, r.dy, r.dw, r.dh);
      return;
    }
    if (bg.type === 'blur') {
      const s = blurredSize(w, h);
      if (blurCanvas.width !== s.width || blurCanvas.height !== s.height) {
        blurCanvas.width = s.width; blurCanvas.height = s.height;
      }
      const bctx = blurCanvas.getContext('2d');
      try { bctx.drawImage(video, 0, 0, s.width, s.height); } catch { /* quadro indisponível */ }
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(blurCanvas, 0, 0, w, h);
      ctx.fillStyle = 'rgba(3,6,14,0.25)';
      ctx.fillRect(0, 0, w, h);
      return;
    }
    /* Fundo APS (e o reserva enquanto a imagem própria não foi escolhida):
     * gradiente da marca, brilho dourado suave, logo no topo, site
     * em dourado embaixo com a linha fina — desenho de
     * apsBackgroundLayout, nas contas do núcleo puro. */
    if (bg.type === 'image') {
      ctx.fillStyle = APS_BG.gradientFrom;
      ctx.fillRect(0, 0, w, h);
      return;
    }
    const L = apsBackgroundLayout(w, h);
    const grad = ctx.createLinearGradient(L.gradient.x0, L.gradient.y0, L.gradient.x1, L.gradient.y1);
    grad.addColorStop(0, L.gradient.from);
    grad.addColorStop(1, L.gradient.to);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    const glow = ctx.createRadialGradient(L.glow.x, L.glow.y, 0, L.glow.x, L.glow.y, L.glow.r);
    glow.addColorStop(0, 'rgba(224,170,51,0.13)');
    glow.addColorStop(1, 'rgba(224,170,51,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);
    if (logoImg && logoImg.complete && logoImg.naturalWidth) {
      ctx.drawImage(logoImg, L.logo.x, L.logo.y, L.logo.size, L.logo.size);
    }
    ctx.fillStyle = L.line.color;
    ctx.fillRect(L.line.x0, L.line.y, L.line.x1 - L.line.x0, L.line.width);
    ctx.font = '800 ' + L.site.fontPx + 'px system-ui, -apple-system, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = L.site.color;
    ctx.fillText(L.site.text, L.site.cx, L.site.y);
  }

  /* A composição inteira de um quadro: fundo novo + a pessoa recortada
   * por cima. Sem máscara ainda (motor carregando ou quadro pulado),
   * desenha o quadro inteiro — a prévia e a exportação nunca mostram
   * tela preta por causa do fundo. */
  function drawComposite(ctx, video, w, h) {
    if (!bg.enabled || !video || !w || !h) {
      if (video && w && h) ctx.drawImage(video, 0, 0, w, h);
      return { composited: false };
    }
    if (segmenter && shouldSegment(lastSegVideoTime, video.currentTime)) runSegmentation(video);
    drawBackground(ctx, video, w, h);
    if (!hasMask) {
      ctx.drawImage(video, 0, 0, w, h);
      return { composited: false };
    }
    if (personCanvas.width !== w || personCanvas.height !== h) {
      personCanvas.width = w; personCanvas.height = h;
    }
    const pctx = personCanvas.getContext('2d');
    pctx.globalCompositeOperation = 'source-over';
    try { pctx.filter = 'none'; } catch { /* ok */ }
    pctx.drawImage(video, 0, 0, w, h);
    pctx.globalCompositeOperation = 'destination-in';
    pctx.imageSmoothingEnabled = true;
    pctx.imageSmoothingQuality = 'high';
    if (bg.feather > 0 && 'filter' in pctx) {
      try { pctx.filter = 'blur(' + bg.feather + 'px)'; } catch { /* ok */ }
    }
    pctx.drawImage(maskCanvas, 0, 0, w, h);
    try { pctx.filter = 'none'; } catch { /* ok */ }
    pctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(personCanvas, 0, 0);
    return { composited: true };
  }

  return { setState, getState, setLogo, setImage, ready, resetMask, ensureEngine, drawComposite };
}
