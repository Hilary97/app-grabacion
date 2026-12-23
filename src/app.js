import { dbToLinear, linearToDb, blockPeak, blockRms } from './meter.js';
import { Limiter } from './limiter.js';
import { WavWriter } from './wav.js';

const MAX_SECONDS = 240;
const CHUNK_FRAMES = 4096;
const METER_FLOOR_DB = -60;

const el = (id) => document.getElementById(id);

const ui = {
  statusPill: el('status-pill'),
  btnConnect: el('btn-connect'),
  btnDisconnect: el('btn-disconnect'),
  deviceSelect: el('device-select'),
  btnRefresh: el('btn-refresh-devices'),
  deviceLine: el('device-line'),
  deviceWarning: el('device-warning'),
  meterBarL: el('meter-bar-l'),
  meterBarR: el('meter-bar-r'),
  meterPeakL: el('meter-peak-l'),
  meterPeakR: el('meter-peak-r'),
  meterValueL: el('meter-value-l'),
  meterValueR: el('meter-value-r'),
  peakReadout: el('peak-readout'),
  rmsReadout: el('rms-readout'),
  ledClip: el('led-clip'),
  ledLimit: el('led-limit'),
  gainSlider: el('gain-slider'),
  gainValue: el('gain-value'),
  limiterToggle: el('limiter-toggle'),
  bitDepthSelect: el('bit-depth-select'),
  btnRecord: el('btn-record'),
  btnStop: el('btn-stop'),
  recFill: el('rec-fill'),
  recTime: el('rec-time'),
  recStatus: el('rec-status'),
  resultCard: el('result-card'),
  preview: el('preview'),
  resultInfo: el('result-info'),
  btnShare: el('btn-share'),
  linkDownload: el('link-download'),
};

const state = {
  ctx: null,
  stream: null,
  sourceNode: null,
  workletNode: null,
  silentGain: null,
  sampleRate: 48000,
  channels: 2,
  limiter: new Limiter({ sampleRate: 48000, thresholdDb: -1 }),
  gainDb: 0,
  limiterEnabled: true,
  connected: false,
  recording: false,
  writer: null,
  maxFrames: 0,
  framesRecorded: 0,
  // meter state (peaks are per channel: [L, R])
  blockPeaks: [0, 0],
  blockRms: 0,
  meterPeaks: [0, 0],
  meterRms: 0,
  lastFrame: 0,
  clipUntil: 0,
  limitUntil: 0,
  wakeLock: null,
  resultUrl: null,
  resultBlob: null,
  resultName: 'grabacion.wav',
};

// ---------- helpers ----------

function fmtDb(lin) {
  const db = linearToDb(lin);
  if (!Number.isFinite(db) || db <= -120) return '−∞';
  const rounded = db.toFixed(1);
  return rounded.startsWith('-') ? '−' + rounded.slice(1) : rounded;
}

function fmtTime(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function setStatusPill(text, kind) {
  ui.statusPill.textContent = text;
  ui.statusPill.className = `pill pill-${kind}`;
}

// ---------- device handling ----------

async function refreshDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  let devices = [];
  try {
    devices = await navigator.mediaDevices.enumerateDevices();
  } catch {
    return;
  }
  const inputs = devices.filter((d) => d.kind === 'audioinput');
  const current = ui.deviceSelect.value;
  ui.deviceSelect.innerHTML = '';
  if (inputs.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '— sin dispositivos —';
    ui.deviceSelect.appendChild(opt);
    return;
  }
  inputs.forEach((d, i) => {
    const opt = document.createElement('option');
    opt.value = d.deviceId;
    opt.textContent = d.label || `Entrada ${i + 1}`;
    ui.deviceSelect.appendChild(opt);
  });
  if (current && inputs.some((d) => d.deviceId === current)) {
    ui.deviceSelect.value = current;
  }
}

function looksBuiltIn(label) {
  if (!label) return false;
  const l = label.toLowerCase();
  const usb =
    /(usb|console|consola|yamaha|behringer|soundcraft|allen|mackie|steinberg|focusrite|scarlett|presonus|pre-sonus|interface|interfaz|motu|zoom|tascam)/.test(
      l
    );
  const builtin = /(iphone|ipad|macbook|built-?in|interno|internal|micr|microphone)/.test(l);
  return builtin && !usb;
}

function renderDeviceInfo(label) {
  ui.deviceLine.textContent = label
    ? `Entrada activa: ${label}`
    : 'Entrada activa: (sin etiqueta, el navegador no la expone)';
  if (looksBuiltIn(label)) {
    ui.deviceWarning.hidden = false;
    ui.deviceWarning.textContent =
      'Parece el micrófono interno del iPhone, no la consola USB. Revisá el cable USB-B o elegí la entrada correcta en el selector.';
  } else {
    ui.deviceWarning.hidden = true;
  }
}

// ---------- audio graph ----------

async function connect() {
  if (state.connected) return;
  if (!navigator.mediaDevices?.getUserMedia) {
    ui.deviceLine.textContent =
      'Este navegador no soporta captura de audio. Necesitás Safari iOS 14.5+ o Chrome.';
    return;
  }
  if (typeof AudioWorkletNode === 'undefined') {
    ui.deviceLine.textContent =
      'Este navegador no soporta AudioWorklet. Actualizá el sistema o probá con Chrome.';
    return;
  }

  const deviceId = ui.deviceSelect.value || undefined;
  const constraints = {
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: { ideal: 2 },
      sampleRate: { ideal: 48000 },
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    },
    video: false,
  };

  setStatusPill('Conectando…', 'idle');
  ui.btnConnect.disabled = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    state.stream = stream;

    let ctx;
    try {
      ctx = new AudioContext({ sampleRate: 48000 });
    } catch {
      ctx = new AudioContext();
    }
    state.ctx = ctx;
    if (ctx.state === 'suspended') await ctx.resume();

    state.sampleRate = ctx.sampleRate;
    state.limiter = new Limiter({ sampleRate: state.sampleRate, thresholdDb: -1 });

    const track = stream.getAudioTracks()[0];
    const settings = track.getSettings ? track.getSettings() : {};
    const detected = Number(settings.channelCount) || 2;
    state.channels = Math.max(1, Math.min(2, detected));

    await ctx.audioWorklet.addModule('./src/pcm-worklet.js');

    const sourceNode = ctx.createMediaStreamSource(stream);
    const workletNode = new AudioWorkletNode(ctx, 'pcm-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
    });
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;

    sourceNode.connect(workletNode);
    workletNode.connect(silentGain);
    silentGain.connect(ctx.destination);

    workletNode.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg || msg.type !== 'pcm') return;
      processBlock(msg);
    };

    state.sourceNode = sourceNode;
    state.workletNode = workletNode;
    state.silentGain = silentGain;
    state.connected = true;

    workletNode.port.postMessage({
      type: 'start',
      channels: state.channels,
      chunkFrames: CHUNK_FRAMES,
    });

    track.onended = () => disconnect();

    await refreshDevices();
    if (settings.deviceId) {
      ui.deviceSelect.value = settings.deviceId;
    }
    ui.deviceSelect.disabled = false;
    renderDeviceInfo(track.label);
    ui.btnConnect.hidden = true;
    ui.btnDisconnect.hidden = false;
    ui.btnRecord.disabled = false;
    ui.recStatus.textContent = 'Listo. Ajustá el nivel y grabá.';
    setStatusPill('Listo', 'ready');
    ui.gainSlider.disabled = false;
    ui.limiterToggle.disabled = false;
    ui.bitDepthSelect.disabled = false;
  } catch (err) {
    console.error(err);
    state.connected = false;
    ui.btnConnect.disabled = false;
    setStatusPill('Sin entrada', 'idle');
    const name = err && err.name ? err.name : '';
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      ui.deviceLine.textContent = 'Permiso de micrófono denegado. Habilitalo en Ajustes del navegador.';
    } else if (name === 'NotFoundError') {
      ui.deviceLine.textContent = 'No se encontró ninguna entrada de audio conectada.';
    } else {
      ui.deviceLine.textContent = `No se pudo conectar la entrada: ${err?.message || err}`;
    }
  }
}

async function disconnect() {
  if (state.recording) stopRecording(false);
  state.connected = false;
  try {
    state.workletNode?.port.postMessage({ type: 'stop' });
  } catch {}
  try {
    state.sourceNode?.disconnect();
    state.workletNode?.disconnect();
    state.silentGain?.disconnect();
  } catch {}
  try {
    state.stream?.getTracks().forEach((t) => t.stop());
  } catch {}
  try {
    await state.ctx?.close();
  } catch {}
  state.ctx = null;
  state.stream = null;
  state.sourceNode = null;
  state.workletNode = null;
  state.silentGain = null;

  ui.btnConnect.hidden = false;
  ui.btnConnect.disabled = false;
  ui.btnDisconnect.hidden = true;
  ui.btnRecord.disabled = true;
  ui.deviceSelect.disabled = true;
  ui.deviceLine.textContent = 'Sin entrada activa.';
  ui.deviceWarning.hidden = true;
  ui.recStatus.textContent = 'Conectá la entrada para habilitar la grabación.';
  setStatusPill('Sin entrada', 'idle');
  state.meterPeaks = [0, 0];
  state.meterRms = 0;
  state.blockPeaks = [0, 0];
  state.blockRms = 0;
}

// ---------- per-block DSP ----------

function processBlock(msg) {
  const channels = msg.channels || [];
  const frames = msg.frames | 0;
  if (frames <= 0 || channels.length === 0) return;

  // 1. digital gain (safe: in place on the transferred block)
  const gain = dbToLinear(state.gainDb);
  if (gain !== 1) {
    for (const ch of channels) {
      for (let i = 0; i < frames; i++) ch[i] *= gain;
    }
  }

  // 2. pre-limiter peak (to know if the console/USB input is over)
  const preLimitPeak = blockPeak(channels);

  // 3. limiter
  let reduction = 0;
  if (state.limiterEnabled) {
    reduction = state.limiter.process(channels, frames);
  }

  // 4. meter on what actually gets recorded (post-limiter)
  const rms = blockRms(channels);
  // a mono input drives both bars
  const [left, right = left] = channels;
  state.blockPeaks[0] = Math.max(state.blockPeaks[0], blockPeak([left]));
  state.blockPeaks[1] = Math.max(state.blockPeaks[1], blockPeak([right]));
  state.blockRms = rms;

  const now = performance.now();
  if (preLimitPeak >= 0.999) state.clipUntil = now + 400;
  if (reduction > 0.02 || preLimitPeak > state.limiter.threshold * 1.02) {
    state.limitUntil = now + 400;
  }

  // 5. record
  if (state.recording && state.writer) {
    const written = state.writer.write(channels, frames);
    state.framesRecorded += written;
    if (state.framesRecorded >= state.maxFrames) {
      stopRecording(true);
    }
  }
}

// ---------- meter render loop ----------

function meterLoop(ts) {
  if (!state.lastFrame) state.lastFrame = ts;
  const dt = Math.min(0.1, (ts - state.lastFrame) / 1000);
  state.lastFrame = ts;

  // decay ballistics
  const decay = Math.pow(10, (-24 * dt) / 20);
  state.meterPeaks = state.meterPeaks.map((peak, i) => Math.max(state.blockPeaks[i], peak * decay));
  state.meterRms = Math.max(state.blockRms, state.meterRms * decay);
  state.blockPeaks = [0, 0];

  const [peakL, peakR] = state.meterPeaks;

  const pos = (db) => {
    if (!Number.isFinite(db)) return 0;
    const pct = ((db - METER_FLOOR_DB) / (0 - METER_FLOOR_DB)) * 100;
    return Math.max(0, Math.min(100, pct));
  };

  if (state.connected) {
    ui.meterBarL.style.width = `${pos(linearToDb(peakL))}%`;
    ui.meterBarR.style.width = `${pos(linearToDb(peakR))}%`;
    ui.meterPeakL.style.left = `${pos(linearToDb(peakL))}%`;
    ui.meterPeakR.style.left = `${pos(linearToDb(peakR))}%`;
    ui.meterValueL.textContent = fmtDb(peakL);
    ui.meterValueR.textContent = fmtDb(peakR);
    ui.peakReadout.textContent = fmtDb(Math.max(peakL, peakR));
    ui.rmsReadout.textContent = fmtDb(state.meterRms);
    const now = performance.now();
    ui.ledClip.hidden = now > state.clipUntil;
    ui.ledLimit.hidden = now > state.limitUntil || !state.limiterEnabled;
  } else {
    ui.meterBarL.style.width = '0%';
    ui.meterBarR.style.width = '0%';
    ui.meterPeakL.style.left = '0%';
    ui.meterPeakR.style.left = '0%';
    ui.meterValueL.textContent = '−∞';
    ui.meterValueR.textContent = '−∞';
    ui.peakReadout.textContent = '−∞';
    ui.rmsReadout.textContent = '−∞';
    ui.ledClip.hidden = true;
    ui.ledLimit.hidden = true;
  }

  // recording timer
  if (state.recording) {
    const elapsed = state.framesRecorded / state.sampleRate;
    ui.recTime.textContent = fmtTime(elapsed);
    ui.recFill.style.width = `${Math.min(100, (elapsed / MAX_SECONDS) * 100)}%`;
  }

  requestAnimationFrame(meterLoop);
}

// ---------- recording ----------

async function acquireWakeLock() {
  try {
    if ('wakeLock' in navigator) {
      state.wakeLock = await navigator.wakeLock.request('screen');
    }
  } catch {
    /* wake lock unavailable: not fatal */
  }
}

function releaseWakeLock() {
  try {
    state.wakeLock?.release?.();
  } catch {}
  state.wakeLock = null;
}

function startRecording() {
  if (!state.connected || state.recording) return;
  const bitDepth = Number(ui.bitDepthSelect.value) || 16;
  const sampleRate = state.sampleRate;
  const maxFrames = MAX_SECONDS * sampleRate;

  state.writer = new WavWriter({
    sampleRate,
    channels: state.channels,
    bitDepth,
    maxFrames,
  });
  state.maxFrames = maxFrames;
  state.framesRecorded = 0;
  state.recording = true;

  ui.btnRecord.hidden = true;
  ui.btnStop.hidden = false;
  ui.recStatus.textContent = `Grabando ${bitDepth}-bit · ${(sampleRate / 1000).toFixed(1)} kHz · ${
    state.channels === 2 ? 'estéreo' : 'mono'
  }`;
  setStatusPill('Grabando', 'rec');
  ui.recFill.style.width = '0%';
  ui.recTime.textContent = '00:00';
  acquireWakeLock();
}

function stopRecording(hitLimit) {
  if (!state.recording) return;
  state.recording = false;
  releaseWakeLock();
  ui.btnStop.hidden = true;
  ui.btnRecord.hidden = false;
  setStatusPill('Listo', 'ready');

  const writer = state.writer;
  state.writer = null;
  if (!writer) return;

  const result = writer.close();
  const blob = new Blob([result.header, result.data], { type: 'audio/wav' });
  const duration = result.frames / result.sampleRate;
  const kb = blob.size / 1024;
  const sizeStr = kb > 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${kb.toFixed(0)} KB`;

  const now = new Date();
  const stamp = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
    now.getDate()
  ).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(
    now.getMinutes()
  ).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
  state.resultName = `grabacion-${stamp}.wav`;
  state.resultBlob = blob;
  if (state.resultUrl) URL.revokeObjectURL(state.resultUrl);
  state.resultUrl = URL.createObjectURL(blob);

  ui.preview.src = state.resultUrl;
  ui.resultInfo.textContent = `${fmtTime(duration)} · ${(result.sampleRate / 1000).toFixed(
    1
  )} kHz · ${result.channels === 2 ? 'estéreo' : 'mono'} · ${result.bitDepth}-bit · ${sizeStr}`;
  ui.linkDownload.href = state.resultUrl;
  ui.linkDownload.setAttribute('download', state.resultName);
  ui.resultCard.hidden = false;

  ui.recFill.style.width = `${Math.min(100, (duration / MAX_SECONDS) * 100)}%`;
  ui.recTime.textContent = fmtTime(duration);
  ui.recStatus.textContent = hitLimit
    ? 'Se alcanzó el máximo de 4 minutos y se cerró la toma.'
    : 'Toma finalizada.';
}

async function shareResult() {
  if (!state.resultBlob) return;
  const file = new File([state.resultBlob], state.resultName, { type: 'audio/wav' });
  if (navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share) {
    try {
      await navigator.share({ files: [file], title: state.resultName });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  // fallback: direct download
  ui.linkDownload.click();
}

// ---------- wiring ----------

ui.btnConnect.addEventListener('click', connect);
ui.btnDisconnect.addEventListener('click', disconnect);
ui.btnRefresh.addEventListener('click', refreshDevices);

ui.deviceSelect.addEventListener('change', async () => {
  if (!state.connected) return;
  const wanted = ui.deviceSelect.value;
  await disconnect();
  ui.deviceSelect.value = wanted;
  await connect();
});

ui.gainSlider.addEventListener('input', () => {
  state.gainDb = Number(ui.gainSlider.value) || 0;
  const v = state.gainDb;
  ui.gainValue.textContent = `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)} dB`;
});

ui.limiterToggle.addEventListener('change', () => {
  state.limiterEnabled = ui.limiterToggle.checked;
  if (!state.limiterEnabled) state.limiter.reset();
});

ui.btnRecord.addEventListener('click', startRecording);
ui.btnStop.addEventListener('click', () => stopRecording(false));
ui.btnShare.addEventListener('click', shareResult);

if (navigator.mediaDevices?.addEventListener) {
  navigator.mediaDevices.addEventListener('devicechange', () => {
    refreshDevices();
  });
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden && state.recording) {
    ui.recStatus.textContent =
      'La app pasó a segundo plano: iOS puede suspender la grabación. Volvé a primer plano.';
  }
});

// init
ui.gainValue.textContent = '+0.0 dB';
requestAnimationFrame(meterLoop);
refreshDevices();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
