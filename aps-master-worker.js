/* The same mastering DSP as the DAW, running off the UI thread. */
importScripts('./aps-master.js?v=280');
self.onmessage=e=>{
 try{
   const {channels,rate,settings,meterOnly}=e.data;
   if(!Array.isArray(channels)||channels.length!==2||channels.some(c=>!c.length||c.some(x=>!Number.isFinite(x))))throw Error('Não há áudio estéreo válido para masterizar.');
   const engine=self.APSMaster;
   const lufs=engine.integratedLUFS(channels,rate);
   if(!Number.isFinite(lufs))throw Error('A mix está em silêncio ou abaixo do nível mensurável. Confira o volume das pistas.');
   if(meterOnly){self.postMessage({result:{lufs}});return;}
   const result=engine.master(channels,rate,settings);
   if(!Number.isFinite(result.after)||!Number.isFinite(result.tpAfter))throw Error('Não foi possível medir a master. Confira a mix.');
   self.postMessage({result},result.channels.map(x=>x.buffer));
 }catch(error){self.postMessage({error:String(error.message||error)});}
};
