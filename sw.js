/* APS — Service worker / offline de verdade (02/01/2027).
   Shell: TODOS os módulos do app (lista gerada dos arquivos reais do
   repositório, incluindo gravação multicanal e aps-offline.js), guardados
   na primeira visita com internet e servidos do cache sem internet,
   atualizando em segundo plano quando há rede.
   Runtime sob demanda: kits de bateria, gabinetes de baixo (IR), timbres,
   samples e modelos que a pessoa realmente usar online ficam guardados
   no aparelho para o uso offline — sem baixar dezenas de MB de uma vez. */
const CACHE='aps-shell-4.0.42';
const RUNTIME='aps-runtime-v1';
const BASE=new URL('./',self.location).pathname;
const FILES=["admin.html", "afinacao.html", "afinador.html", "ao-vivo.html", "aps-afinacao-voz.js", "aps-ao-vivo.js", "aps-apply-play.js", "aps-arranjo-acordes.js", "aps-arranjo-daw.js", "aps-arranjo.js", "aps-audio-big.js", "aps-auth.js", "aps-autopitch-worklet.js", "aps-autopitch.js", "aps-chords.js", "aps-clean.js", "aps-cloud-projects.js", "aps-daw-io.js", "aps-daw-plus.js", "aps-daw-pro.css", "aps-daw-pro.js", "aps-daw-separator.js", "aps-daw-video.js", "aps-drum-kit-map.js", "aps-drum-pieces.js", "aps-drum-timbre.js", "aps-elastic-core.js", "aps-elastic-engine.js", "aps-elastic-quant-ui.js", "aps-elastic-tune-ui.js", "aps-elastic-worker.js", "aps-elastic.js", "aps-eq-grafico-core.js", "aps-eq-grafico.js", "aps-estilos-data.js", "aps-estilos.js", "aps-fx-core.js", "aps-fx-rack.css", "aps-fx-rack.js", "aps-gen.js", "aps-ia-comandos.js", "aps-instrument.js", "aps-lib.js", "aps-live.css", "aps-live.js", "aps-loops.js", "aps-lyria.js", "aps-maestro-library.js", "aps-maestro-quota.js", "aps-master.js", "aps-mastering.js", "aps-midi-daw.js", "aps-midi.js", "aps-mix-assistant.css", "aps-mix-assistant.js", "aps-multicanal.js", "aps-offline.js", "aps-pay.js", "aps-plans.js", "aps-projects.js", "aps-quant-core.js", "aps-quant-daw.js", "aps-quant-multitrack.js", "aps-quant-rhythm.js", "aps-quota.js", "aps-recognize.js", "aps-score.js", "aps-sep-core.js", "aps-share.js", "aps-studio-pro.css", "aps-studio-pro.js", "aps-tour.css", "aps-tour.js", "aps-transcribe.js", "aps-tuner-worklet.js", "aps-video-editor-core.js", "aps-video-editor.js", "aps-video-enhance.js", "aps-video-extract.js", "aps-video-fundo-core.js", "aps-video-fundo.js", "aps-video-sync.js", "aps-vocal.js", "aps-voz-quota.js", "arranjo.html", "auth-callback.html", "auth-config.js", "banda.html", "bateria.html", "cadastro.html", "central-media/audio-preview-worklet.js", "central-media/media-io.js", "central-media/media-ui.js", "central-media/media-worker.js", "central-media/media.css", "cifra-ao-vivo.html", "cofre-integracoes.html", "conta.html", "daw.html", "divulgar.html", "drive-config.js", "editor-video.html", "ensaio.html", "excluir-conta.html", "icon-192.png", "icon-512.png", "index.html", "kit.html", "kits/kits.json", "login.html", "manifest.json", "master-referencia.html", "melody-engine.html", "midi-sampler.html", "midi-sampler.js", "midia.html", "musica-ia.html", "painel.html", "palco.html", "partitura-pro.html", "partitura-pro.js", "planos.html", "privacidade.html", "professor.html", "projetos.html", "quantizacao.html", "redefinir-senha.html", "registro.html", "separador-bateria.html", "separador-bateria.js", "separador-worker.js", "separador.html", "separador.js", "usuarios.html", "vendas.html", "vendor/lame.min.js", "vendor/signalsmith-stretch/signalsmith-stretch-wasm.js", "vendor/swift-f0/model.onnx", "vendor/vexflow/vexflow.js", "voice-singer.html"];
const CORE=['index.html','daw.html','melody-engine.html','afinacao.html','manifest.json'];
const RUNTIME_PREFIXES=['kits/','ir-assets/','lib/','vendor/','models/','central-media/'];
const RUNTIME_EXT=/\.(wav|mp3|ogg|flac|json|onnx|wasm|js|css|png|jpg|jpeg|webp)$/i;
self.addEventListener('install',event=>{
 event.waitUntil((async()=>{
  const cache=await caches.open(CACHE);
  await cache.addAll(CORE.map(f=>BASE+f));
  await Promise.allSettled(FILES.filter(f=>!CORE.includes(f)).map(f=>cache.add(BASE+f)));
  await self.skipWaiting();
 })());
});
self.addEventListener('activate',event=>event.waitUntil((async()=>{
 const keys=await caches.keys();
 await Promise.all(keys.filter(k=>k.startsWith('aps-shell-')&&k!==CACHE).map(k=>caches.delete(k)));
 await self.clients.claim();
})()));
self.addEventListener('fetch',event=>{
 const req=event.request;if(req.method!=='GET')return;
 const url=new URL(req.url);if(url.origin!==self.location.origin)return;
 const rel=url.pathname.startsWith(BASE)?url.pathname.slice(BASE.length):'';
 const isShell=FILES.includes(rel)||rel==='';
 const isRuntime=!isShell&&RUNTIME_PREFIXES.some(p=>rel.startsWith(p))&&RUNTIME_EXT.test(rel);
 if(!isShell&&!isRuntime)return;
 event.respondWith((async()=>{
  const cache=await caches.open(isRuntime?RUNTIME:CACHE);
  const cached=await cache.match(req,{ignoreSearch:true});
  if(cached){
   event.waitUntil(fetch(req).then(r=>{if(r.ok)return cache.put(req,r.clone())}).catch(()=>{}));
   return cached;
  }
  try{
   const response=await fetch(req);
   if(response.ok)event.waitUntil(cache.put(req,response.clone()));
   return response;
  }catch(e){
   if(req.mode==='navigate'){
    const page=await cache.match(BASE+(rel||'index.html'),{ignoreSearch:true});
    if(page)return page;
    const fallback=await cache.match(BASE+'index.html');
    if(fallback)return fallback;
   }
   return Response.error();
  }
 })());
});
