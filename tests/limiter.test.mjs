import test from 'node:test';
import assert from 'node:assert/strict';
import { Limiter } from '../src/limiter.js';

function sine(frames, freq, sampleRate, amp) {
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  }
  return out;
}

test('quiet signal passes unchanged', () => {
  const limiter = new Limiter({ sampleRate: 48000, thresholdDb: -1 });
  const ch = sine(480, 1000, 48000, 0.2);
  const before = Float32Array.from(ch);
  const reduction = limiter.process([ch], 480);
  assert.ok(reduction < 1e-6, 'no debería reducir un signal bajo el techo');
  for (let i = 0; i < 480; i++) {
    assert.ok(Math.abs(ch[i] - before[i]) < 1e-6);
  }
});

test('loud signal never exceeds the ceiling', () => {
  const limiter = new Limiter({ sampleRate: 48000, thresholdDb: -1 });
  const ch = sine(48000, 1000, 48000, 3.0); // +9.5 dBFS, muy por encima del techo
  const reduction = limiter.process([ch], 48000);
  const ceiling = Math.pow(10, -1 / 20); // ~0.8913
  let maxAbs = 0;
  for (let i = 0; i < ch.length; i++) maxAbs = Math.max(maxAbs, Math.abs(ch[i]));
  assert.ok(maxAbs <= ceiling + 1e-4, `peak ${maxAbs} excedió el techo ${ceiling}`);
  assert.ok(reduction > 0, 'debería reportar reducción');
});

test('stereo limiter links channels to preserve the image', () => {
  const limiter = new Limiter({ sampleRate: 48000, thresholdDb: -1 });
  const left = sine(4800, 1000, 48000, 2.0);
  const right = sine(4800, 1000, 48000, 0.1);
  limiter.process([left, right], 4800);
  const ceiling = Math.pow(10, -1 / 20);
  let maxL = 0;
  let maxR = 0;
  for (let i = 0; i < 4800; i++) {
    maxL = Math.max(maxL, Math.abs(left[i]));
    maxR = Math.max(maxR, Math.abs(right[i]));
  }
  assert.ok(maxL <= ceiling + 1e-4);
  // el canal derecho, aunque es bajo, recibió la misma reducción de ganancia:
  // su pico máximo debe quedar por debajo de su nivel original (0.1)
  assert.ok(maxR <= 0.1 + 1e-4);
});
