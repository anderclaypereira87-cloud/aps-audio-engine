import test from 'node:test';
import assert from 'node:assert/strict';
import {roleOf,channelSettings} from '../aps-full-mix-presets.mjs';
import {BlockMixer} from '../aps-block-mixer.mjs';
test('usa o sufixo do Moises, não o gênero no nome da música',()=>{
 assert.equal(roleOf('Fretless Brazilian Groove_kick_mixed.m4a'),'kick');
 assert.equal(roleOf('Faixa - Caixa.wav'),'snare');
 assert.equal(roleOf('Faixa qualquer.wav'),'');
 const s=channelSettings('Fretless_bass_mixed.m4a',{gainDb:2},'balanced');
 assert.equal(s.gainDb,1.7);assert.ok(s.comp.ratio>1);
 assert.deepEqual(channelSettings('Desconhecido.wav',{gainDb:100},'balanced'),{mute:false,gainDb:6});
});
test('controle silenciar zera só a pista escolhida, e modo neutro não inclui efeitos',()=>{
 const neutral=channelSettings('bass.wav',{},'plain');assert.deepEqual(neutral,{mute:false,gainDb:0});
 const mix=new BlockMixer(44100,[neutral,channelSettings('kick.wav',{mute:true},'balanced')]);
 assert.deepEqual([...mix.mix([Float32Array.of(.25,-.5),Float32Array.of(.5,.5)],1)],[.25,-.5]);
});
