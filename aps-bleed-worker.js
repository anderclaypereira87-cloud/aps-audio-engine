/* Only receives copies of source samples; never makes network requests for audio. */
importScripts('./aps-bleed-core.js?v=1');
self.onmessage=e=>{
  const {id,action,opts,rate,channels}=e.data;
  try{
    const value=action==='suggest'?self.APSBleedCore.suggest(channels,rate,opts):self.APSBleedCore.gainCurve(channels,rate,opts);
    self.postMessage({id,value},action==='curve'?[value.values.buffer]:[]);
  }catch(error){self.postMessage({id,error:String(error.message||error)});}
};
