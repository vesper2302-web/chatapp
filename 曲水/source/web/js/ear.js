/* 在音频线程里把麦克风的声音变成 16 kHz 单声道，每十分之一秒交一次。 */
class Ear extends AudioWorkletProcessor {
  constructor() { super(); this.k = sampleRate / 16000; this.pos = this.sum = this.n = this.at = this.e = 0; this.out = new Int16Array(1600); }
  process(inputs) {
    const x = inputs[0]?.[0]; if (!x) return true;
    for (let i = 0; i < x.length; i++) {
      this.sum += x[i]; this.n++;
      if (++this.pos >= this.k) {
        this.pos -= this.k; const v = Math.max(-1, Math.min(1, this.sum / this.n)); this.sum = this.n = 0;
        this.e += v * v; this.out[this.at++] = v * 32767;
        if (this.at === 1600) { this.port.postMessage({ pcm: this.out.buffer, level: Math.sqrt(this.e / 1600) }, [this.out.buffer]); this.out = new Int16Array(1600); this.at = this.e = 0; }
      }
    }
    return true;
  }
}
registerProcessor('ear', Ear);
