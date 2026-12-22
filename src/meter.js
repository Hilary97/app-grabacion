// Pure dBFS metering helpers. No DOM, no Web Audio: safe to unit test in Node.

export function dbToLinear(db) {
  if (db === -Infinity) return 0;
  return Math.pow(10, db / 20);
}

export function linearToDb(lin) {
  if (!(lin > 0)) return -Infinity;
  return 20 * Math.log10(lin);
}

export function blockPeak(channels) {
  let peak = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      const a = Math.abs(ch[i]);
      if (a > peak) peak = a;
    }
  }
  return peak;
}

export function blockRms(channels) {
  let sum = 0;
  let count = 0;
  for (const ch of channels) {
    for (let i = 0; i < ch.length; i++) {
      const s = ch[i];
      sum += s * s;
      count++;
    }
  }
  return count === 0 ? 0 : Math.sqrt(sum / count);
}
