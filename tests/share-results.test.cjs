// Teste do Compartilhar nos resultados e do aviso do modo leve
// (desenho aprovado pelo dono, 26/12/2026): o resultado volta para o celular
// como arquivo pronto para enviar (WhatsApp etc.). Nos stems, o botão
// Compartilhar usa o arquivo já gerado; nas peças da bateria, compartilha a
// versão MP3 leve gerada do PCM em memória. Sem suporte da Web Share API
// com arquivos, o botão não aparece e o Baixar continua como está.
// Rodar com: node tests/share-results.test.cjs
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'..');
const separadorJs=fs.readFileSync(path.join(root,'separador.js'),'utf8');
const separadorHtml=fs.readFileSync(path.join(root,'separador.html'),'utf8');
const bateriaJs=fs.readFileSync(path.join(root,'separador-bateria.js'),'utf8');
const bateriaHtml=fs.readFileSync(path.join(root,'separador-bateria.html'),'utf8');
const dawHtml=fs.readFileSync(path.join(root,'daw.html'),'utf8');

test('os botões Compartilhar só são criados com suporte, junto dos downloads',()=>{
 assert.match(separadorHtml,/separador\.js\?v=458/);
 assert.match(separadorJs,/function canShareResult\(blob,name\)/);
 assert.match(separadorJs,/navigator\.canShare\(\{files:\[shareFileFor\(blob,name\)\]\}\)/);
 assert.ok(separadorJs.includes("if(canShareResult(blobsByStem[id],prefix()+'_'+id+'.mp3'))"),'o botão do stem é condicionado ao suporte');
 assert.match(separadorJs,/share\.textContent='↗ Compartilhar'/);
 assert.match(separadorJs,/card\.querySelector\('\.dl'\)\.onclick=\(\)=>download\(blobsByStem\[id\]/,'o Baixar dos stems continua igual');

 assert.match(bateriaHtml,/aps-share\.js\?v=270/);
 assert.match(bateriaHtml,/separador-bateria\.js\?v=113/);
 assert.match(bateriaJs,/function canSharePiece\(piece\)/);
 assert.match(bateriaJs,/if\(canSharePiece\(piece\)\)\{/);
 assert.match(bateriaJs,/share\.textContent='↗ Compartilhar'/);
 assert.match(bateriaJs,/card\.querySelector\('\.dl'\)\.onclick=\(\)=>download\(outputs\[piece\]/,'o Baixar WAV das peças continua igual');
 assert.match(bateriaJs,/window\.APSShare\.mp3\(buffer,\{kbps:128\}\)/,'a peça compartilhada é o MP3 leve de 128 kbps');
});

test('a DAW explica o modo leve na tela das peças',()=>{
 assert.match(dawHtml,/Modo leve: as peças carregam quando você toca nelas — para não travar celulares com pouca memória/);
});

function separadorHelpers(navigator){
 const start=separadorJs.indexOf('function shareFileFor');
 const end=separadorJs.indexOf('function prefix()');
 const context=vm.createContext({Blob,File,navigator,console});
 vm.runInContext(separadorJs.slice(start,end),context);
 return context;
}

test('stems: canShareResult respeita navigator.share/canShare e shareResult envia o arquivo pronto',async()=>{
 const blob=new Blob(['audio'],{type:'audio/mpeg'});
 const shared=[];
 const ok=separadorHelpers({share:async payload=>shared.push(payload),canShare:payload=>payload.files[0] instanceof File});
 assert.equal(vm.runInContext('canShareResult(testBlob,"APS_vocals.mp3")',Object.assign(ok,{testBlob:blob})),true);
 await vm.runInContext('shareResult(testBlob,"APS_vocals.mp3")',ok);
 assert.equal(shared.length,1);
 assert.equal(shared[0].files[0].name,'APS_vocals.mp3');
 assert.equal(shared[0].files[0].type,'audio/mpeg');
 assert.equal(await shared[0].files[0].text(),'audio');

 const semShare=separadorHelpers({canShare:()=>true});
 assert.equal(vm.runInContext('canShareResult(testBlob,"x.mp3")',Object.assign(semShare,{testBlob:blob})),false);
 const naoPode=separadorHelpers({share:async()=>{},canShare:()=>false});
 assert.equal(vm.runInContext('canShareResult(testBlob,"x.mp3")',Object.assign(naoPode,{testBlob:blob})),false);
});

function bateriaHelpers({withEncoder=true,canShare=true}={}){
 const start=bateriaJs.indexOf('function canSharePiece');
 const end=bateriaJs.indexOf('async function decodeFile');
 const calls={mp3:[],share:[]};
 const window={};
 if(withEncoder)window.APSShare={mp3:async(buffer,opts)=>{calls.mp3.push({buffer,opts});return new Blob(['mp3-leve'],{type:'audio/mpeg'});}};
 const context=vm.createContext({Blob,File,console,window,
  navigator:{share:async payload=>calls.share.push(payload),canShare:()=>canShare},
  baseName:'bateria',lastSr:44100,outputPcm:{kick:new Float32Array([0,.5,-.5,0])},outputMp3:{}});
 vm.runInContext(bateriaJs.slice(start,end),context);
 return {context,calls};
}

test('peças: o compartilhamento gera MP3 leve do PCM e envia esse arquivo',async()=>{
 const {context,calls}=bateriaHelpers();
 assert.equal(vm.runInContext('canSharePiece("kick")',context),true);
 await vm.runInContext('sharePiece("kick")',context);
 assert.equal(calls.mp3.length,1);
 assert.equal(calls.mp3[0].opts.kbps,128);
 assert.equal(calls.mp3[0].buffer.numberOfChannels,1);
 assert.equal(calls.mp3[0].buffer.sampleRate,44100);
 assert.equal(calls.mp3[0].buffer.length,4);
 assert.equal(calls.share.length,1);
 const file=calls.share[0].files[0];
 assert.equal(file.name,'bateria_kick.mp3');
 assert.equal(file.type,'audio/mpeg');
 assert.equal(await file.text(),'mp3-leve');
 // Segunda vez reaproveita o MP3 já gerado.
 await vm.runInContext('sharePiece("kick")',context);
 assert.equal(calls.mp3.length,1);
 assert.equal(calls.share.length,2);
});

test('peças: sem codificador MP3 ou sem canShare, o botão não aparece',()=>{
 assert.equal(vm.runInContext('canSharePiece("kick")',bateriaHelpers({withEncoder:false}).context),false);
 assert.equal(vm.runInContext('canSharePiece("kick")',bateriaHelpers({canShare:false}).context),false);
});
