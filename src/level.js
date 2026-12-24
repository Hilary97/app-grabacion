// Level decisions: gain range, auto gain, meter scale and advice.
// No DOM, no Web Audio: safe to unit test in Node.
import { linearToDb } from './meter.js';

export const MIN_GAIN_DB = -12;
export const MAX_GAIN_DB = 36;
// Above this the console is sending too little and the noise comes up with it.
export const HIGH_GAIN_DB = 24;
const SILENCE_DB = -60;
const ZONE_LOW_DB = -12;
const ZONE_HIGH_DB = -6;
const TARGET_PEAK_DB = -9;

export function clampGain(db) {
  return Math.min(MAX_GAIN_DB, Math.max(MIN_GAIN_DB, Number(db) || 0));
}

// Gain that brings a measured linear peak to the target, or null for silence.
// Rounds down to 0.5 dB so the peak never lands above the target.
export function autoGain(peak) {
  const peakDb = linearToDb(peak);
  if (peakDb <= SILENCE_DB) return null;
  return clampGain(Math.floor((TARGET_PEAK_DB - peakDb) * 2 + 1e-6) / 2);
}

// Position on the meter in percent. The top 24 dB take 60% of the height,
// because that is where the level gets set.
export function meterPosition(db) {
  if (db <= -60) return 0;
  if (db >= 0) return 100;
  return db < -24 ? ((db + 60) / 36) * 40 : 40 + ((db + 24) / 24) * 60;
}

export function levelStatus({ inputDb, outputDb, inputClip, outputClip }) {
  if (inputClip) {
    return {
      kind: 'high',
      label: 'Muy alto',
      advice: 'La consola está saturando. Bajá el nivel en la consola: desde la app no se arregla.',
    };
  }
  if (outputClip) {
    return {
      kind: 'high',
      label: 'Muy alto',
      advice: 'La grabación está saturando. Bajá la ganancia o prendé el limitador.',
    };
  }
  if (outputDb <= SILENCE_DB) {
    return { kind: 'silent', label: 'Sin señal', advice: 'Mandá audio desde la consola.' };
  }
  if (outputDb < ZONE_LOW_DB) {
    return {
      kind: 'low',
      label: 'Bajo',
      advice:
        inputDb < TARGET_PEAK_DB - HIGH_GAIN_DB
          ? 'La consola manda poco nivel. Subilo primero ahí.'
          : 'Subí la ganancia o tocá Ajustar nivel.',
    };
  }
  if (outputDb <= ZONE_HIGH_DB) {
    return { kind: 'good', label: 'Bien', advice: 'Los picos están en la zona justa.' };
  }
  return {
    kind: 'high',
    label: 'Muy alto',
    advice:
      inputDb > ZONE_HIGH_DB
        ? 'Bajá un poco el nivel en la consola.'
        : 'Bajá un poco la ganancia en la app.',
  };
}
