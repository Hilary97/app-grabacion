import test from 'node:test';
import assert from 'node:assert/strict';
import { WavWriter } from '../src/wav.js';

function readAscii(bytes, offset, length) {
  return String.fromCharCode(...bytes.slice(offset, offset + length));
}

test('writes a valid 16-bit stereo RIFF header', () => {
  const w = new WavWriter({ sampleRate: 48000, channels: 2, bitDepth: 16, maxFrames: 10 });
  const left = new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const right = new Float32Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  w.write([left, right], 10);
  const { header, data, frames } = w.close();

  assert.equal(frames, 10);
  assert.equal(readAscii(header, 0, 4), 'RIFF');
  assert.equal(readAscii(header, 8, 4), 'WAVE');
  assert.equal(readAscii(header, 12, 4), 'fmt ');
  assert.equal(readAscii(header, 36, 4), 'data');

  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  assert.equal(view.getUint32(4, true), 36 + data.length); // RIFF chunk size
  assert.equal(view.getUint16(20, true), 1); // PCM
  assert.equal(view.getUint16(22, true), 2); // channels
  assert.equal(view.getUint32(24, true), 48000); // sample rate
  assert.equal(view.getUint16(34, true), 16); // bits per sample
  assert.equal(view.getUint16(32, true), 4); // block align = 2 ch * 2 bytes
  assert.equal(view.getUint32(28, true), 48000 * 4); // byte rate
  assert.equal(view.getUint32(40, true), data.length); // data size
});

test('encodes 16-bit samples little-endian', () => {
  const w = new WavWriter({ sampleRate: 48000, channels: 1, bitDepth: 16, maxFrames: 4 });
  const ch = new Float32Array([0, 0.5, -0.5, 1]);
  w.write([ch], 4);
  const { data } = w.close();
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  assert.equal(view.getInt16(0, true), 0);
  assert.equal(view.getInt16(2, true), Math.round(0.5 * 32767));
  assert.equal(view.getInt16(4, true), Math.round(-0.5 * 32767));
  assert.equal(view.getInt16(6, true), 32767);
});

test('encodes 24-bit samples in 3 bytes little-endian', () => {
  const w = new WavWriter({ sampleRate: 48000, channels: 1, bitDepth: 24, maxFrames: 2 });
  const ch = new Float32Array([1, -1]);
  w.write([ch], 2);
  const { data, header } = w.close();

  const hv = new DataView(header.buffer, header.byteOffset, header.byteLength);
  assert.equal(hv.getUint16(34, true), 24);
  assert.equal(hv.getUint16(32, true), 3);
  assert.equal(data.length, 6);

  // +8388607 en 24 bits LE = 0xFF 0xFF 0x7F
  assert.equal(data[0], 0xff);
  assert.equal(data[1], 0xff);
  assert.equal(data[2], 0x7f);
  // -8388607 en 24 bits LE (complemento a dos) = 0x01 0x00 0x80
  assert.equal(data[3], 0x01);
  assert.equal(data[4], 0x00);
  assert.equal(data[5], 0x80);
});

test('clamps writes beyond capacity and reports written frames', () => {
  const w = new WavWriter({ sampleRate: 48000, channels: 1, bitDepth: 16, maxFrames: 3 });
  const ch = new Float32Array([0.1, 0.2, 0.3, 0.4, 0.5]);
  const written = w.write([ch], 5);
  assert.equal(written, 3);
  const { frames, data } = w.close();
  assert.equal(frames, 3);
  assert.equal(data.length, 6);
});

test('interleaves stereo frames left then right', () => {
  const w = new WavWriter({ sampleRate: 48000, channels: 2, bitDepth: 16, maxFrames: 2 });
  const left = new Float32Array([1, 0]);
  const right = new Float32Array([0, 1]);
  w.write([left, right], 2);
  const { data } = w.close();
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  assert.equal(view.getInt16(0, true), 32767); // L[0]
  assert.equal(view.getInt16(2, true), 0); // R[0]
  assert.equal(view.getInt16(4, true), 0); // L[1]
  assert.equal(view.getInt16(6, true), 32767); // R[1]
});
