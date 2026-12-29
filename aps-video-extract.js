/* APS — Editor de vídeo: extração do som do vídeo, último recurso.
 *
 * Este módulo só é carregado (import dinâmico em aps-video-editor.js)
 * quando os dois caminhos de leitura anteriores falham: o principal
 * (Mediabunny/WebCodecs, o mesmo da Central de Mídia) e o decode direto
 * do navegador (decodeAudioData). É a rede de segurança para aparelhos
 * sem WebCodecs ou codecs fora do alcance dos dois primeiros caminhos.
 *
 * A extração usa o ffmpeg.wasm (@ffmpeg/ffmpeg + @ffmpeg/core), baixado
 * sob demanda do CDN jsdelivr — o mesmo CDN que o APS já usa para outras
 * bibliotecas carregadas só quando necessário. Peso honesto: o núcleo
 * ffmpeg-core.wasm tem 32.232.419 bytes (~31 MB), baixados UMA vez e
 * guardados no cache do navegador; quem lê o som direto nunca baixa nada.
 *
 * Sem efeitos colaterais ao importar (o ffmpeg só é buscado dentro de
 * loadFFmpegEngine), então os testes importam este módulo em Node com um
 * motor falso injetado. */

export const FFMPEG_CDN = {
  ffmpeg: 'https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.15/dist/esm',
  core: 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm',
  util: 'https://cdn.jsdelivr.net/npm/@ffmpeg/util@0.12.2/dist/esm',
};

/* Argumentos da extração: só a trilha de som, mono 22.050 Hz em WAV PCM —
 * formato que qualquer navegador decodifica, e o mesmo espírito da
 * leitura de envelope do editor (que trabalha a 22.050 Hz). */
export function buildExtractArgs(inputName = 'video-in.mp4', outputName = 'audio-out.wav') {
  return ['-i', inputName, '-vn', '-ac', '1', '-ar', '22050', '-c:a', 'pcm_s16le', outputName];
}

/* Nome interno do arquivo de entrada, preservando a extensão conhecida
 * para o ffmpeg reconhecer o formato; desconhecida vira .mp4. */
export function inputNameFor(fileLike) {
  const name = String((fileLike && fileLike.name) || '').toLowerCase();
  const m = name.match(/\.(mp4|mov|m4v|webm|mkv|avi|3gp|mts|m2ts)$/);
  return 'video-in.' + (m ? m[1] : 'mp4');
}

/* Extrai a trilha de áudio do vídeo. NUNCA lança: devolve
 * { ok:true, blob } ou { ok:false, reason }.
 * deps.engine injeta o motor (testes); deps.onStatus recebe avisos de
 * andamento para a tela. Em produção, o motor é o ffmpeg.wasm. */
export async function extractAudioTrack(blob, deps = {}) {
  try {
    if (!blob || !blob.size) return { ok: false, reason: 'O arquivo de vídeo está vazio.' };
    const engine = deps.engine || (await loadFFmpegEngine(deps.onStatus));
    const inputName = inputNameFor(blob);
    const outputName = 'audio-out.wav';
    const data = new Uint8Array(await blob.arrayBuffer());
    await engine.writeFile(inputName, data);
    const code = await engine.exec(buildExtractArgs(inputName, outputName));
    if (code !== 0) {
      return { ok: false, reason: 'O conversor não achou uma trilha de som utilizável neste vídeo (ele pode não ter som gravado).' };
    }
    const out = await engine.readFile(outputName);
    if (!out || !out.length) return { ok: false, reason: 'O conversor devolveu um áudio vazio.' };
    return { ok: true, blob: new Blob([out], { type: 'audio/wav' }) };
  } catch (e) {
    return { ok: false, reason: e && e.message ? e.message : 'O caminho alternativo falhou.' };
  }
}

/* Carrega o ffmpeg.wasm do CDN (uma vez por sessão) e devolve o motor no
 * formato mínimo que extractAudioTrack usa: writeFile/exec/readFile.
 * Se o download falhar (sem internet), a promessa é esquecida para uma
 * próxima tentativa poder tentar de novo. */
let enginePromise = null;
async function loadFFmpegEngine(onStatus) {
  if (enginePromise) return enginePromise;
  enginePromise = (async () => {
    if (onStatus) onStatus('Baixando o conversor de som (uns 31 MB, só na primeira vez)…');
    const ffmpegMod = await import(FFMPEG_CDN.ffmpeg + '/index.js');
    const utilMod = await import(FFMPEG_CDN.util + '/index.js');
    const toBlobURL = utilMod.toBlobURL;
    const ffmpeg = new ffmpegMod.FFmpeg();
    const coreURL = await toBlobURL(FFMPEG_CDN.core + '/ffmpeg-core.js', 'text/javascript');
    const wasmURL = await toBlobURL(FFMPEG_CDN.core + '/ffmpeg-core.wasm', 'application/wasm');
    const classWorkerURL = await toBlobURL(FFMPEG_CDN.ffmpeg + '/worker.js', 'text/javascript');
    await ffmpeg.load({ coreURL, wasmURL, classWorkerURL });
    return {
      writeFile: (name, data) => ffmpeg.writeFile(name, data),
      exec: args => ffmpeg.exec(args),
      readFile: name => ffmpeg.readFile(name),
    };
  })();
  enginePromise.catch(() => { enginePromise = null; });
  return enginePromise;
}
