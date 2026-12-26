'use strict';
/** Hands the microphone's samples on, 32 ms at a time. */
class Samples extends AudioWorkletProcessor {
  constructor() { super(); this.b = new Float32Array(512); this.n = 0; }
  process([input]) {
    const x = input[0]; if (!x) return true;
    for (let i = 0; i < x.length; i++) { this.b[this.n++] = x[i]; if (this.n === 512) { this.port.postMessage(this.b, [this.b.buffer]); this.b = new Float32Array(512); this.n = 0; } }
    return true;
  }
}
registerProcessor('samples', Samples);
