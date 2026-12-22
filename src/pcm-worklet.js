// AudioWorkletProcessor: batches raw PCM frames and posts them to the main thread
// in fixed-size chunks (transferable Float32Arrays). No DSP here: gain + limiter
// run on the main thread so they stay unit-testable and trivial to change.

class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._chunkFrames = 4096;
    this._channelCount = 1;
    this._capturing = false;
    this._buffers = [];
    this._fill = 0;
    this.port.onmessage = (event) => {
      const msg = event.data || {};
      if (msg.type === 'start') {
        this._start(msg);
      } else if (msg.type === 'stop') {
        this._flush(true);
        this._capturing = false;
      } else if (msg.type === 'reset') {
        this._totalFrames = 0;
      }
    };
  }

  _start(msg) {
    this._channelCount = Math.max(1, Math.min(2, msg.channels | 0 || 1));
    this._chunkFrames = Math.max(256, msg.chunkFrames | 0 || 4096);
    this._buffers = this._alloc();
    this._fill = 0;
    this._capturing = true;
  }

  _alloc() {
    const out = [];
    for (let c = 0; c < this._channelCount; c++) {
      out.push(new Float32Array(this._chunkFrames));
    }
    return out;
  }

  _flush(final) {
    if (this._fill === 0) {
      if (final) {
        this.port.postMessage({ type: 'pcm', channels: [], frames: 0, final: true });
      }
      return;
    }
    const channels = this._buffers.map((b) => b.slice(0, this._fill));
    const transfer = channels.map((c) => c.buffer);
    this.port.postMessage(
      { type: 'pcm', channels, frames: this._fill, final: !!final },
      transfer
    );
    this._buffers = this._alloc();
    this._fill = 0;
  }

  process(inputs) {
    if (!this._capturing) return true;
    const input = inputs[0];
    if (!input || input.length === 0 || !input[0]) return true;

    const frames = input[0].length;
    let offset = 0;
    while (offset < frames) {
      const space = this._chunkFrames - this._fill;
      const take = Math.min(space, frames - offset);
      for (let c = 0; c < this._channelCount; c++) {
        const src = input[c];
        const dst = this._buffers[c];
        if (src) {
          dst.set(src.subarray(offset, offset + take), this._fill);
        } else {
          dst.fill(0, this._fill, this._fill + take);
        }
      }
      this._fill += take;
      offset += take;
      if (this._fill >= this._chunkFrames) this._flush(false);
    }
    return true;
  }
}

registerProcessor('pcm-capture', PcmCaptureProcessor);
