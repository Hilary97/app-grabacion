// Stereo-linked feed-forward peak limiter with a hard ceiling clamp.
// Works in place on planar channels (Float32Array[]). Pure JS: unit testable in Node.

export class Limiter {
  constructor({ sampleRate = 48000, thresholdDb = -1, attackMs = 0.5, releaseMs = 80 } = {}) {
    this.sampleRate = sampleRate;
    this.thresholdDb = thresholdDb;
    this.threshold = Math.pow(10, thresholdDb / 20);
    this.attackMs = attackMs;
    this.releaseMs = releaseMs;
    this.attackCoef = 1 - Math.exp(-1 / (Math.max(attackMs, 0.01) * 0.001 * sampleRate));
    this.releaseCoef = 1 - Math.exp(-1 / (Math.max(releaseMs, 0.1) * 0.001 * sampleRate));
    this.gain = 1;
  }

  reset() {
    this.gain = 1;
  }

  // Returns the maximum gain reduction applied in this block, in dB (0 = none).
  process(channels, frames) {
    const channelCount = channels.length;
    if (channelCount === 0) return 0;
    const n = Math.min(frames, channels[0].length);
    let minGain = 1;

    for (let i = 0; i < n; i++) {
      let peak = 0;
      for (let c = 0; c < channelCount; c++) {
        const a = Math.abs(channels[c][i]);
        if (a > peak) peak = a;
      }

      const target = peak > this.threshold ? this.threshold / peak : 1;
      const coef = target < this.gain ? this.attackCoef : this.releaseCoef;
      this.gain += (target - this.gain) * coef;
      if (this.gain < minGain) minGain = this.gain;

      const g = this.gain;
      for (let c = 0; c < channelCount; c++) {
        let y = channels[c][i] * g;
        if (y > this.threshold) y = this.threshold;
        else if (y < -this.threshold) y = -this.threshold;
        channels[c][i] = y;
      }
    }

    return minGain < 1 ? -20 * Math.log10(minGain) : 0;
  }
}
