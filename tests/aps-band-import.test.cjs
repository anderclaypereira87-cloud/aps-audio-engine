const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const src=fs.readFileSync(require.resolve('../aps-band-finalize.js'),'utf8');
function page(){
 let reason='',rendered=0,stopCount=0;
 const nodes=new Map(),events={};
 function get(id){
  if(!nodes.has(id))nodes.set(id,{disabled:false,hidden:false,textContent:'',value:'',dataset:{},append(){},add(){},addEventListener(){}});
  return nodes.get(id);
 }
 const document={createElement:()=>get('panel'),getElementById:get};
 const bridge={blocked:()=>reason,all:()=>[{},{}],isRecording:()=>false,total:()=>1,
  stop(){stopCount++;},async renderMix(){rendered++;throw Error('render reached');}};
 const window={addEventListener:(n,fn)=>{events[n]=fn;},APSBandFinalizeCore:{},APSMixBridge:bridge,APSMixAI:{GENRES:{}}};
 vm.runInNewContext(src,{document,window,navigator:{},Math,Number,Float32Array});
 return {get,rendered:()=>rendered,stopped:()=>stopCount,block:(r,emit=true)=>{reason=r;if(emit)events['aps:import-state']();}};
}
test('importação em andamento bloqueia ação e evita ler sessão incompleta',async()=>{
 const p=page();p.block('import');
 assert.equal(p.get('bandQuickRun').disabled,true);
 assert.equal(p.get('bandRun').disabled,true);
 assert.match(p.get('bandStatus').textContent,/Importando/);
 await p.get('bandQuickRun').onclick();
 assert.equal(p.rendered(),0);
 assert.equal(p.stopped(),0);
 p.block('');
 assert.equal(p.get('bandQuickRun').disabled,false);
 assert.match(p.get('bandStatus').textContent,/Confira as pistas/);
 await p.get('bandQuickRun').onclick();
 assert.equal(p.rendered(),1);
 assert.equal(p.stopped(),1);
});
test('checagem direta bloqueia corrida mesmo antes de evento da interface',async()=>{
 const p=page();p.block('import',false);
 await p.get('bandUseMix').onclick();
 assert.equal(p.rendered(),0);
 assert.equal(p.get('bandUseMix').disabled,true);
});
test('durante gravação não finaliza nem para transporte',async()=>{
 const p=page();p.block('record',false);
 await p.get('bandQuickRun').onclick();
 assert.equal(p.stopped(),0);
 assert.match(p.get('bandStatus').textContent,/Pare a gravação/);
});
