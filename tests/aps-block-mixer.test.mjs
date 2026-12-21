import test from 'node:test';
import assert from 'node:assert/strict';
import {BlockMixer} from '../aps-block-mixer.mjs';
const r=44100,n=19007;
const sig=(f,s)=>Float32Array.from({length:n*2},(_,i)=>s*(1+0.4*Math.sin(i/550))*Math.sin(Math.floor(i/2)*f*2*Math.PI/r)*(i%2?.7:1));
const a=sig(97,.49),b=sig(301,.2);
const settings=[{gainDb:-1,filters:[{type:'highpass',hz:34},{type:'peak',hz:120,db:3}],comp:{threshold:-28,ratio:4,attackMs:10,releaseMs:170}},{gainDb:1,comp:{threshold:-23,ratio:2}}];
function render(k){
 const engine=new BlockMixer(r,settings),out=new Float32Array(n*2);
 for(let i=0;i<n;i+=k){const span=Math.min(k,n-i);out.set(engine.mix([a.subarray(i*2,(i+span)*2),b.subarray(i*2,(i+span)*2)],span),i*2);}
 return out;
}
test('não reinicia filtros ou envelopes do compressor entre blocos',()=>{
 const full=render(n);assert.deepEqual(render(517),full);assert.deepEqual(render(4096),full);assert.deepEqual(render(157),full);
});
test('respeita lados estéreo e não normaliza cada bloco',()=>{
 const e=new BlockMixer(r,[{}]);
 assert.deepEqual(Array.from(e.mix([Float32Array.of(-.5,.2,0,.4)],3)),Array.from(Float32Array.of(-.5,.2,0,.4,0,0)));
});
test('a inversão de tamanho dos blocos não altera sinais com cauda de filtro',()=>{
 const e=new BlockMixer(r,[{filters:[{type:'highpass',hz:70}]}]);
 e.mix([Float32Array.of(.8,.8)],1);
 const tail=e.mix([new Float32Array()],3);assert.ok(tail.some(x=>Math.abs(x)>.001));
});
