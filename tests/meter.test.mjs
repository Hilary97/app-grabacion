import test from 'node:test';
import assert from 'node:assert/strict';
import { dbToLinear, linearToDb, blockPeak, blockRms } from '../src/meter.js';

test('dbToLinear converts dB to linear gain', () => {
  assert.ok(Math.abs(dbToLinear(0) - 1) < 1e-9);
  assert.ok(Math.abs(dbToLinear(6) - 1.9952623149688795) < 1e-9);
  assert.ok(Math.abs(dbToLinear(-6) - 0.5011872336272722) < 1e-9);
  assert.equal(dbToLinear(-Infinity), 0);
});

test('linearToDb converts linear to dB and clamps silence', () => {
  assert.ok(Math.abs(linearToDb(1)) < 1e-9);
  assert.ok(Math.abs(linearToDb(0.5) - -6.020599913279624) < 1e-9);
  assert.equal(linearToDb(0), -Infinity);
});

test('blockPeak returns max absolute sample across channels', () => {
  const channels = [
    new Float32Array([0.1, -0.5, 0.2]),
    new Float32Array([0.3, 0.2, -0.9]),
  ];
  assert.ok(Math.abs(blockPeak(channels) - 0.9) < 1e-6);
});

test('blockRms computes root mean square across all channels', () => {
  const left = new Float32Array([1, -1, 1, -1]);
  const right = new Float32Array([1, -1, 1, -1]);
  // mean of squares = 1, rms = 1
  assert.ok(Math.abs(blockRms([left, right]) - 1) < 1e-9);

  const quiet = new Float32Array([0.5, -0.5]);
  // mean of squares = 0.25, rms = 0.5
  assert.ok(Math.abs(blockRms([quiet]) - 0.5) < 1e-6);
});

test('blockRms handles empty input', () => {
  assert.equal(blockRms([]), 0);
});
