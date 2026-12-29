/**
 * APS AutoPitch — processador de correção de pitch (AudioWorklet).
 * Monofônico: detecta a altura por autocorrelação e desloca por grãos
 * (janela de Hann, 2 grãos cruzados) até a nota mais próxima da escala.
 * Harmonias: vozes extras deslocadas por GRAUS da escala (terça, quinta, oitava).
 * Parâmetros chegam por port.postMessage({type:'params', ...}) ou processorOptions.
 */
'use strict';

const SCALES = {
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  majorPent: [0, 2, 4, 7, 9],
  minorPent: [0, 3, 5, 7, 10]
};

function quantizeMidi(midi, rootPc, intervals) {
  const m = Math.round(midi);
  if (!intervals || intervals.length >= 12) return m;
  let best = m, bd = 1e9;
  for (let cand = m - 12; cand <= m + 12; cand++) {
    const pc = ((cand % 12) + 12) % 12;
    const rel = (((pc - rootPc) % 12) + 12) % 12;
    if (intervals.indexOf(rel) >= 0) { const d = Math.abs(cand - midi); if (d < bd) { bd = d; best = cand; } }
  }
  return best;
}
function stepMidi(midi, rootPc, intervals, steps) {
  let cur = quantizeMidi(midi, rootPc, intervals);
  const dir = steps >= 0 ? 1 : -1; let left = Math.abs(steps);
  let guard = 0;
  while (left > 0 && guard++ < 64) {
    cur += dir;
    const pc = ((cur % 12) + 12) % 12;
    const rel = (((pc - rootPc) % 12) + 12) % 12;
    if (intervals.indexOf(rel) >= 0) left--;
  }
  return cur;
}

class APSAutoPitch extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.p = Object.assign({
      on: true, intensity: 0.85, retune: 0.35, key: 0, scale: 'chromatic',
      custom: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
      harmonies: [], // {steps, gain, detune}
      leadGain: 1
    }, o);
    this.bufSize = 32768;
    this.bufL = new Float32Array(this.bufSize);
    this.bufR = new Float32Array(this.bufSize);
    this.wpos = 0;
    this.grain = 1024;              // tamanho do grão (amostras @48k ~21ms; escala com sampleRate)
    this.grain = Math.round(this.grain * sampleRate / 48000);
    this.readPos = 0;               // posição de leitura da voz principal (relativa, float)
    this.ratio = 1;                 // razão atual (suavizada)
    this.harmRatios = [];
    this.harmPos = [];
    this.anaPos = 0;
    this.anaWin = 2048;
    this.detected = 0;              // midi detectado
    this.conf = 0;
    this.port.onmessage = e => {
      if (e.data && e.data.type === 'params') { Object.assign(this.p, e.data.params || {}); this.harmRatios = []; this.harmPos = []; }
    };
  }
  intervals() {
    if (this.p.scale === 'custom') return this.p.custom && this.p.custom.length ? this.p.custom : SCALES.chromatic;
    return SCALES[this.p.scale] || SCALES.chromatic;
  }
  analyze() {
    // janela mais recente
    const win = this.anaWin, frame = new Float32Array(win);
    for (let i = 0; i < win; i++) frame[i] = this.bufL[(this.wpos - win + i + this.bufSize * 2) % this.bufSize];
    let rms = 0; for (let i = 0; i < win; i++) rms += frame[i] * frame[i];
    rms = Math.sqrt(rms / win);
    if (rms < 0.015) { this.conf = 0; return; }
    const sr = sampleRate, minP = Math.floor(sr / 1100), maxP = Math.min(win - 2, Math.floor(sr / 55));
    let e0 = 0; for (let i = 0; i < win; i += 2) e0 += frame[i] * frame[i];
    let best = 0, bestCorr = 0;
    for (let lag = minP; lag <= maxP; lag += 1) {
      let corr = 0; for (let i = 0; i < win - lag; i += 2) corr += frame[i] * frame[i + lag];
      if (corr > bestCorr) { bestCorr = corr; best = lag; }
    }
    const conf = e0 ? bestCorr / e0 : 0;
    if (!best || conf < 0.4) { this.conf = 0; return; }
    const f = sr / best;
    this.detected = 69 + 12 * Math.log2(f / 440);
    this.conf = conf;
    // razão alvo da voz principal
    const iv = this.intervals();
    const target = quantizeMidi(this.detected, this.p.key | 0, iv) + (this.p.shift || 0);
    const diff = (target - this.detected) * (this.p.intensity);
    this.targetRatio = Math.pow(2, diff / 12);
    // harmonias por graus da escala
    this.targetHarms = (this.p.harmonies || []).map(h => {
      const hm = stepMidi(this.detected, this.p.key | 0, iv, h.steps | 0);
      const hd = (hm - this.detected) + (h.detune || 0) / 100;
      return Math.pow(2, hd / 12);
    });
  }
  readBuf(buf, pos) {
    const i0 = Math.floor(pos), frac = pos - i0;
    const a = buf[((i0 % this.bufSize) + this.bufSize) % this.bufSize];
    const b = buf[(((i0 + 1) % this.bufSize) + this.bufSize) % this.bufSize];
    return a + (b - a) * frac;
  }
  process(inputs, outputs) {
    const input = inputs[0], output = outputs[0];
    if (!input || !input.length || !output || !output.length) return true;
    const inL = input[0], inR = input.length > 1 ? input[1] : input[0];
    const outL = output[0], outR = output.length > 1 ? output[1] : output[0];
    const n = inL.length;
    const G = this.grain;
    if (this.readPos === 0) this.readPos = this.wpos - G * 1.5;
    for (let i = 0; i < n; i++) {
      // escrita SEMPRE no anel (módulo bufSize): sem isto, ao passar de
      // bufSize amostras o Float32Array descarta a escrita em silêncio e o
      // anel congela com os primeiros ~0,68 s — a frase repete sem parar.
      const wi = this.wpos % this.bufSize;
      this.bufL[wi] = inL[i];
      this.bufR[wi] = inR[i];
      // análise periódica
      if (++this.anaPos >= 512) { this.anaPos = 0; this.analyze(); }
      // suaviza a razão (retune: menor = mais rápido/colado)
      const k = 1 - Math.pow(1 - (1 - this.p.retune) * 0.9 - 0.02, 1); // ~constante por amostra ajustada abaixo
      const smooth = 0.0006 + (1 - this.p.retune) * 0.004;
      const tgt = (this.p.on && this.conf > 0) ? (this.targetRatio || 1) : 1;
      this.ratio += (tgt - this.ratio) * smooth;
      // voz principal: leitura granular com 2 grãos cruzados
      let sL = 0, sR = 0;
      for (let g = 0; g < 2; g++) {
        const pos = this.readPos - g * (G / 2);
        let phase = ((this.wpos - pos) % G + G) % G / G; // 0..1 dentro do grão
        const w = Math.sin(Math.PI * phase); // janela Hann aprox.
        sL += this.readBuf(this.bufL, pos) * w;
        sR += this.readBuf(this.bufR, pos) * w;
      }
      let mL = sL * 0.72 * (this.p.leadGain || 1), mR = sR * 0.72 * (this.p.leadGain || 1);
      // harmonias
      const harms = this.p.harmonies || [];
      for (let h = 0; h < harms.length; h++) {
        if (this.harmPos[h] === undefined) { this.harmPos[h] = this.readPos; this.harmRatios[h] = 1; }
        const ht = (this.p.on && this.conf > 0 && this.targetHarms && this.targetHarms[h]) ? this.targetHarms[h] : 1;
        this.harmRatios[h] += (ht - this.harmRatios[h]) * smooth;
        let hL = 0, hR = 0;
        for (let g = 0; g < 2; g++) {
          const pos = this.harmPos[h] - g * (G / 2);
          let phase = ((this.wpos - pos) % G + G) % G / G;
          const w = Math.sin(Math.PI * phase);
          hL += this.readBuf(this.bufL, pos) * w;
          hR += this.readBuf(this.bufR, pos) * w;
        }
        const gn = (harms[h].gain || 0) * 0.72;
        mL += hL * gn; mR += hR * gn;
        this.harmPos[h] += this.harmRatios[h];
        // ressincroniza quando o grão se afasta demais da escrita
        if (this.wpos - this.harmPos[h] > G * 2.2 || this.wpos - this.harmPos[h] < G * 0.4) this.harmPos[h] = this.readPos;
      }
      outL[i] = mL; outR[i] = mR;
      this.readPos += this.ratio;
      this.wpos++;
      if (this.wpos - this.readPos > G * 2.2 || this.wpos - this.readPos < G * 0.4) this.readPos = this.wpos - G * 1.5;
      if (this.wpos >= this.bufSize * 4096) { /* evita overflow de precisão em sessões longas */ this.wpos = this.wpos % this.bufSize; this.readPos = this.wpos - G * 1.5; this.harmPos = []; }
    }
    return true;
  }
}

registerProcessor('aps-autopitch', APSAutoPitch);
