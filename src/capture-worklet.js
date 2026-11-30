// Captures the programme mix for speech-to-text: picks a channel, resamples to 16 kHz mono,
// and posts 100 ms blocks together with their audio-clock start time and loudness.
'use strict';
class Capture extends AudioWorkletProcessor {
  constructor(opts) {
    super();
    this.channel = (opts.processorOptions && opts.processorOptions.channel) || 'mix';
    this.ratio = sampleRate / 16000;
    this.pos = 0;                 // fractional read position for resampling
    this.out = new Float32Array(1600);
    this.n = 0;
    this.blockStart = null;
    this.last = 0;
    this.port.onmessage = (e) => { if (e.data && e.data.channel) this.channel = e.data.channel; };
  }
  process(inputs) {
    const inp = inputs[0];
    if (!inp || !inp.length) return true;
    const L = inp[0], R = inp[1] || inp[0];
    const len = L.length;
    // resample by linear interpolation from sampleRate to 16 kHz
    const pick = (a, b) => this.channel === 'L' ? a : this.channel === 'R' ? b : (a + b) / 2;
    const at = (i) => (i < 0 ? this.last : pick(L[i], R[i]));   // i = -1 → last sample of the previous block
    while (this.pos < len - 1) {
      const i = Math.floor(this.pos), f = this.pos - i;
      const a = at(i), b = at(i + 1);
      if (this.n === 0) this.blockStart = currentTime + this.pos / sampleRate;
      this.out[this.n++] = a + (b - a) * f;
      if (this.n === this.out.length) {
        let s = 0; for (let k = 0; k < this.n; k++) s += this.out[k] * this.out[k];
        this.port.postMessage({ samples: this.out.slice(0), time: this.blockStart, rms: Math.sqrt(s / this.n) });
        this.n = 0;
      }
      this.pos += this.ratio;
    }
    this.pos -= len;
    this.last = pick(L[len - 1], R[len - 1]);
    return true;
  }
}
registerProcessor('tc-capture', Capture);
