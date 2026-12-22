// Streaming WAV writer: preallocates the RIFF buffer for a known max duration,
// writes PCM samples per incoming block, then patches the header on close().
// Pure JS (no Blob, no DOM): unit testable in Node.

export class WavWriter {
  constructor({ sampleRate, channels, bitDepth = 16, maxFrames }) {
    if (bitDepth !== 16 && bitDepth !== 24) {
      throw new Error('bitDepth must be 16 or 24');
    }
    if (!(maxFrames > 0)) throw new Error('maxFrames must be positive');
    this.sampleRate = sampleRate;
    this.channels = channels;
    this.bitDepth = bitDepth;
    this.bytesPerSample = bitDepth / 8;
    this.maxFrames = maxFrames;
    this.framesWritten = 0;
    this._dataOffset = 44;
    this._capacity = maxFrames * channels * this.bytesPerSample;
    this._buf = new Uint8Array(this._dataOffset + this._capacity);
    this._view = new DataView(this._buf.buffer);
    this._writeHeader(0);
  }

  _writeAscii(offset, str) {
    for (let i = 0; i < str.length; i++) this._buf[offset + i] = str.charCodeAt(i);
  }

  _writeHeader(dataSize) {
    const v = this._view;
    const blockAlign = this.channels * this.bytesPerSample;
    const byteRate = this.sampleRate * blockAlign;
    this._writeAscii(0, 'RIFF');
    v.setUint32(4, 36 + dataSize, true);
    this._writeAscii(8, 'WAVE');
    this._writeAscii(12, 'fmt ');
    v.setUint32(16, 16, true);
    v.setUint16(20, 1, true); // PCM
    v.setUint16(22, this.channels, true);
    v.setUint32(24, this.sampleRate, true);
    v.setUint32(28, byteRate, true);
    v.setUint16(32, blockAlign, true);
    v.setUint16(34, this.bitDepth, true);
    this._writeAscii(36, 'data');
    v.setUint32(40, dataSize, true);
  }

  _writeSample(sample, pos) {
    let s = sample;
    if (s > 1) s = 1;
    else if (s < -1) s = -1;

    if (this.bitDepth === 16) {
      const v = Math.max(-32768, Math.min(32767, Math.round(s * 32767)));
      this._view.setInt16(pos, v, true);
      return pos + 2;
    }

    let v = Math.round(s * 8388607);
    if (v < 0) v += 0x1000000;
    this._buf[pos] = v & 0xff;
    this._buf[pos + 1] = (v >> 8) & 0xff;
    this._buf[pos + 2] = (v >> 16) & 0xff;
    return pos + 3;
  }

  // Writes interleaved frames from planar channel blocks. Returns frames written.
  write(blockChannels, frames) {
    const remaining = this.maxFrames - this.framesWritten;
    const n = Math.min(frames, remaining);
    if (n <= 0) return 0;

    let pos =
      this._dataOffset + this.framesWritten * this.channels * this.bytesPerSample;
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < this.channels; c++) {
        const block = blockChannels[c];
        const sample = block && i < block.length ? block[i] : 0;
        pos = this._writeSample(sample, pos);
      }
    }
    this.framesWritten += n;
    return n;
  }

  remainingFrames() {
    return this.maxFrames - this.framesWritten;
  }

  close() {
    const dataSize = this.framesWritten * this.channels * this.bytesPerSample;
    this._writeHeader(dataSize);
    return {
      header: this._buf.slice(0, this._dataOffset),
      data: this._buf.subarray(this._dataOffset, this._dataOffset + dataSize),
      frames: this.framesWritten,
      sampleRate: this.sampleRate,
      channels: this.channels,
      bitDepth: this.bitDepth,
    };
  }
}
