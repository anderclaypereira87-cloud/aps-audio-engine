import test from 'node:test';
import assert from 'node:assert/strict';
import {createAacReader} from '../aps-aac-blocks.mjs';
const sr=44100;
function make(at,data,channels=1){
 return {timestamp:at/sr,numberOfFrames:data.length/channels,sampleRate:sr,numberOfChannels:channels,copyTo(v){v.set(data);},close(){}};
}
async function* packets(list){yield* list;}
test('ignora priming anterior a zero, conserva alinhamento e estado entre blocos',async()=>{
 const a=createAacReader(packets([make(-2,[9,9,1,2]),make(2,[3,4,5]),make(5,[6,7,8])]),sr,1,8);
 assert.deepEqual([...await a.read(0,3)],[1,1,2,2,3,3]);
 assert.deepEqual([...await a.read(3,4)],[4,4,5,5,6,6,7,7]);
 assert.deepEqual([...await a.read(7,4)],[8,8]);await a.close();
});
test('preserva lados e lacuna pequena com silêncio',async()=>{
 const a=createAacReader(packets([make(0,[1,2,3,4],2),make(3,[7,8],2)]),sr,2,4);
 assert.deepEqual([...await a.read(0,4)],[1,2,3,4,0,0,7,8]);await a.close();
});
test('rejeita uma lacuna grande em vez de deslocar outra pista',async()=>{
 const a=createAacReader(packets([make(0,[1]),make(4500,[1])]),sr,1,5000);
 await assert.rejects(()=>a.read(0,5000),/lacuna/);await a.close();
});
