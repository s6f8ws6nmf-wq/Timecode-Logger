// LTC (SMPTE linear timecode) decoder running in the audio thread.
// Biphase-mark: every bit cell starts with a transition; a "1" has an extra transition in the middle.
// We measure the time between zero crossings: ~1 cell = 0, two ~½ cells = 1.
// After 80 bits ending with the sync word 0011 1111 1111 1101 the frame is complete.
'use strict';

const SYNC = [0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1];

class LTCDecoder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.prev = 0;            // last sign (-1/1)
    this.lastCross = 0;       // sample index of last zero crossing
    this.n = 0;               // running sample counter
    this.cell = sampleRate / 2000;   // bit cell length in samples (25 fps → 2000 bit/s), adapts to signal
    this.halfPending = false;
    this.bits = new Uint8Array(80);
    this.count = 0;
    this.peak = 0; this.levelSamples = 0;
    this.env = 0;             // slow envelope for hysteresis
  }

  pushBit(b) {
    this.bits.copyWithin(0, 1);
    this.bits[79] = b;
    if (this.count < 80) this.count++;
    if (this.count < 80) return;
    for (let i = 0; i < 16; i++) if (this.bits[64 + i] !== SYNC[i]) return;
    const v = (start, len) => { let x = 0; for (let i = 0; i < len; i++) x |= this.bits[start + i] << i; return x; };
    const frames = v(0, 4) + 10 * v(8, 2);
    const secs = v(16, 4) + 10 * v(24, 3);
    const mins = v(32, 4) + 10 * v(40, 3);
    const hours = v(48, 4) + 10 * v(56, 2);
    const drop = this.bits[10];
    // sample position where this frame ended = start of next frame
    this.port.postMessage({ type: 'frame', h: hours, m: mins, s: secs, f: frames, drop, time: currentTime + this.blockI / sampleRate });
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input.length) return true;
    const chs = input.length;
    const len = input[0].length;
    for (let i = 0; i < len; i++) {
      this.blockI = i;
      let x = 0;
      for (let c = 0; c < chs; c++) x += input[c][i];
      x /= chs;
      const a = Math.abs(x);
      if (a > this.peak) this.peak = a;
      this.env = this.env * 0.999 + a * 0.001;
      const th = this.env * 0.25;          // hysteresis relative to signal level
      let sign = this.prev;
      if (x > th) sign = 1; else if (x < -th) sign = -1;
      if (sign !== this.prev && this.prev !== 0) {
        const dt = this.n - this.lastCross;
        this.lastCross = this.n;
        const c = this.cell;
        if (dt > c * 0.75 && dt < c * 1.5) {            // full cell → 0
          if (this.halfPending) { this.halfPending = false; }   // lost phase, resync
          this.pushBit(0);
          this.cell = c * 0.9 + dt * 0.1;
        } else if (dt > c * 0.25 && dt <= c * 0.75) {   // half cell
          if (this.halfPending) { this.halfPending = false; this.pushBit(1); this.cell = c * 0.9 + dt * 2 * 0.1; }
          else this.halfPending = true;
        } else {                                         // noise / silence / wrong rate → start over
          this.halfPending = false;
          this.count = 0;
          if (dt >= c * 1.5 && dt < sampleRate / 500) this.cell = c * 0.98 + Math.min(dt, sampleRate / 1000) * 0.02;
        }
      }
      if (sign !== 0) this.prev = sign;
      this.n++;
    }
    this.levelSamples += len;
    if (this.levelSamples >= sampleRate / 10) {      // 10× per second: level meter
      this.port.postMessage({ type: 'level', peak: this.peak, cellRate: sampleRate / this.cell });
      this.peak = 0; this.levelSamples = 0;
    }
    return true;
  }
}

registerProcessor('ltc-decoder', LTCDecoder);
