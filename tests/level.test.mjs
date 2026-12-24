import test from 'node:test';
import assert from 'node:assert/strict';
import { clampGain, autoGain, meterPosition, levelStatus } from '../src/level.js';

const lin = (db) => 10 ** (db / 20);

test('clampGain keeps the gain between -12 and +36 dB', () => {
  assert.equal(clampGain(-40), -12);
  assert.equal(clampGain(50), 36);
  assert.equal(clampGain(7.5), 7.5);
  assert.equal(clampGain(NaN), 0);
});

test('autoGain brings the measured peak to about -9 dBFS', () => {
  assert.equal(autoGain(lin(-20)), 11);
  assert.equal(autoGain(lin(-3)), -6);
  // rounds down, so the peak never lands above the target
  assert.equal(autoGain(lin(-20.3)), 11);
  assert.equal(autoGain(lin(-50)), 36);
});

test('autoGain refuses to amplify silence', () => {
  assert.equal(autoGain(0), null);
  assert.equal(autoGain(lin(-61)), null);
});

test('meterPosition gives the top 24 dB most of the scale', () => {
  const cases = [[-Infinity, 0], [-70, 0], [-60, 0], [-24, 40], [-12, 70], [-6, 85], [0, 100], [6, 100]];
  for (const [db, expected] of cases) {
    assert.ok(Math.abs(meterPosition(db) - expected) < 1e-9, `${db} dB`);
  }
});

test('levelStatus classifies the recorded level', () => {
  const kind = (outputDb, extra = {}) =>
    levelStatus({ outputDb, inputDb: outputDb, inputClip: false, outputClip: false, ...extra }).kind;
  assert.equal(kind(-Infinity), 'silent');
  assert.equal(kind(-12.5), 'low');
  assert.equal(kind(-12), 'good');
  assert.equal(kind(-6), 'good');
  assert.equal(kind(-5), 'high');
});

test('levelStatus says where to turn the level down', () => {
  const base = { outputDb: -1, inputDb: -20, inputClip: false, outputClip: false };
  assert.match(levelStatus(base).advice, /ganancia en la app/);
  assert.match(levelStatus({ ...base, inputDb: -2 }).advice, /en la consola/);
  // console clipping wins even when the app gain hides it
  const clipped = levelStatus({ outputDb: -12, inputDb: 0, inputClip: true, outputClip: false });
  assert.equal(clipped.kind, 'high');
  assert.match(clipped.advice, /consola está saturando/);
  assert.match(levelStatus({ ...base, outputClip: true }).advice, /grabación está saturando/);
});
