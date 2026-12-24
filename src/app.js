import { dbToLinear, linearToDb, blockPeak, blockRms } from './meter.js';
import {
  HIGH_GAIN_DB,
  autoGain,
  clampGain,
  levelStatus,
  meterPosition,
} from './level.js';
import { Limiter } from './limiter.js';
import { WavWriter } from './wav.js';

const MAX_SECONDS = 240;
const CHUNK_FRAMES = 4096;
const MEASURE_SECONDS = 10;
const GAIN_RAMP_FRAMES = 1024;
const LEVEL_DECAY_DB = 24; // per second, meter bars
const HOLD_DECAY_DB = 4; // per second, peak markers and advice
const CLIP_HOLD_MS = 2000;
const CLIP_LEVEL = 0.999;

const el = (id) => document.getElementById(id);

const ui = {
  statusPill: el('status-pill'),
  btnConnect: el('btn-connect'),
  btnDisconnect: el('btn-disconnect'),
  deviceSelect: el('device-select'),
  btnRefresh: el('btn-refresh-devices'),
  deviceLine: el('device-line'),
  deviceWarning: el('device-warning'),
  inputBarL: el('input-bar-l'),
  inputBarR: el('input-bar-r'),
  inputPeakL: el('input-peak-l'),
  inputPeakR: el('input-peak-r'),
  inputValueL: el('input-value-l'),
  inputValueR: el('input-value-r'),
  meterBarL: el('meter-bar-l'),
  meterBarR: el('meter-bar-r'),
  meterPeakL: el('meter-peak-l'),
  meterPeakR: el('meter-peak-r'),
  meterValueL: el('meter-value-l'),
  meterValueR: el('meter-value-r'),
  peakReadout: el('peak-readout'),
  rmsReadout: el('rms-readout'),
  ledClip: el('led-clip'),
  ledClipOut: el('led-clip-out'),
  limitValue: el('limit-value'),
  levelStatus: el('level-status'),
  levelAdvice: el('level-advice'),
  btnGainDown: el('btn-gain-down'),
  btnGainUp: el('btn-gain-up'),
  btnGainReset: el('btn-gain-reset'),
  gainWarning: el('gain-warning'),
  btnAuto: el('btn-auto'),
  autoStatus: el('auto-status'),
  settings: el('settings'),
  btnSettings: el('btn-settings'),
  btnSettingsClose: el('btn-settings-close'),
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

// Peaks per channel [L, R]: since the last frame, on the bar, and held.
const newMeter = () => ({ blocks: [0, 0], levels: [0, 0], holds: [0, 0] });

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
  appliedGain: 1, // linear gain at the end of the last block
  measuring: null, // { frames, peak } while Ajustar nivel listens
  limiterEnabled: true,
  connected: false,
  recording: false,
  writer: null,
  maxFrames: 0,
  framesRecorded: 0,
  input: newMeter(),
  output: newMeter(),
  blockRms: 0,
  meterRms: 0,
  reductionDb: 0,
  lastFrame: 0,
  clipUntil: 0,
  clipOutUntil: 0,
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
  const format = `${state.channels === 2 ? 'estéreo' : 'mono'}, ${state.sampleRate / 1000} kHz`;
  ui.deviceLine.textContent = `${label || 'Entrada sin nombre'}, ${format}`;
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
    state.appliedGain = dbToLinear(state.gainDb);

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
    ui.btnAuto.disabled = false;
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
  cancelMeasure();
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
  ui.btnAuto.disabled = true;
  ui.deviceSelect.disabled = true;
  ui.deviceLine.textContent = 'Conectá la consola al iPhone con el cable USB.';
  ui.deviceWarning.hidden = true;
  ui.recStatus.textContent = 'Conectá la entrada para habilitar la grabación.';
  setStatusPill('Sin entrada', 'idle');
  state.input = newMeter();
  state.output = newMeter();
  state.meterRms = 0;
  state.blockRms = 0;
  state.reductionDb = 0;
  state.clipUntil = 0;
  state.clipOutUntil = 0;
}

// ---------- gain ----------

function setGain(db) {
  cancelMeasure();
  state.gainDb = clampGain(db);
  // the held output peak belongs to the previous gain
  state.output.holds = [0, 0];
  const v = state.gainDb;
  ui.gainSlider.value = String(v);
  ui.gainValue.textContent = `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)} dB`;
  ui.gainWarning.hidden = v <= HIGH_GAIN_DB;
}

function cancelMeasure() {
  if (!state.measuring) return;
  state.measuring = null;
  ui.btnAuto.textContent = 'Ajustar nivel';
  ui.autoStatus.textContent = 'Medición cancelada.';
}

function toggleMeasure() {
  if (state.measuring) {
    cancelMeasure();
    return;
  }
  if (!state.connected || state.recording) return;
  state.measuring = { frames: 0, peak: 0 };
  ui.btnAuto.textContent = `Cancelar (${MEASURE_SECONDS} s)`;
  ui.autoStatus.textContent = 'Escuchando. Tocá la parte más fuerte.';
}

function measureBlock(peak, frames) {
  const m = state.measuring;
  m.peak = Math.max(m.peak, peak);
  m.frames += frames;
  const left = MEASURE_SECONDS - m.frames / state.sampleRate;
  if (left > 0) {
    ui.btnAuto.textContent = `Cancelar (${Math.ceil(left)} s)`;
    return;
  }
  const gainDb = autoGain(m.peak);
  if (gainDb !== null) setGain(gainDb);
  state.measuring = null;
  ui.btnAuto.textContent = 'Ajustar nivel';
  if (gainDb === null) {
    ui.autoStatus.textContent = 'No llegó señal. Revisá la salida USB de la consola y probá de nuevo.';
  } else if (m.peak >= CLIP_LEVEL) {
    ui.autoStatus.textContent = 'La consola saturó durante la medición. Bajala ahí y medí de nuevo.';
  } else {
    ui.autoStatus.textContent = `Ganancia ajustada a ${ui.gainValue.textContent}.`;
  }
}

// ---------- per-block DSP ----------

function trackPeaks(meter, channels) {
  // a mono input drives both bars
  const [left, right = left] = channels;
  const peaks = [blockPeak([left]), blockPeak([right])];
  meter.blocks = meter.blocks.map((peak, i) => Math.max(peak, peaks[i]));
  return Math.max(...peaks);
}

// Ramps from the previous gain so a change never clicks in the recording.
function applyGain(channels, frames) {
  const from = state.appliedGain;
  const to = dbToLinear(state.gainDb);
  state.appliedGain = to;
  if (from === 1 && to === 1) return;
  const ramp = Math.min(GAIN_RAMP_FRAMES, frames);
  for (const ch of channels) {
    for (let i = 0; i < ramp; i++) ch[i] *= from + ((to - from) * (i + 1)) / ramp;
    for (let i = ramp; i < frames; i++) ch[i] *= to;
  }
}

function processBlock(msg) {
  const channels = msg.channels || [];
  const frames = msg.frames | 0;
  if (frames <= 0 || channels.length === 0) return;

  const now = performance.now();

  // 1. what the console sends, before touching it
  const inputPeak = trackPeaks(state.input, channels);
  if (inputPeak >= CLIP_LEVEL) state.clipUntil = now + CLIP_HOLD_MS;
  if (state.measuring) measureBlock(inputPeak, frames);

  // 2. digital gain (in place on the transferred block)
  applyGain(channels, frames);

  // 3. limiter
  if (state.limiterEnabled) {
    const reduction = state.limiter.process(channels, frames);
    state.reductionDb = Math.max(state.reductionDb, reduction);
  }

  // 4. what actually gets recorded
  const outputPeak = trackPeaks(state.output, channels);
  if (outputPeak >= CLIP_LEVEL) state.clipOutUntil = now + CLIP_HOLD_MS;
  state.blockRms = blockRms(channels);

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

function decayMeter(meter, dt) {
  const level = dbToLinear(-LEVEL_DECAY_DB * dt);
  const hold = dbToLinear(-HOLD_DECAY_DB * dt);
  meter.levels = meter.levels.map((peak, i) => Math.max(meter.blocks[i], peak * level));
  meter.holds = meter.holds.map((peak, i) => Math.max(meter.blocks[i], peak * hold));
  meter.blocks = [0, 0];
}

function renderChannel(level, hold, bar, marker, value) {
  bar.style.height = `${meterPosition(linearToDb(level))}%`;
  marker.style.bottom = `${meterPosition(linearToDb(hold))}%`;
  value.textContent = fmtDb(level);
}

// Live regions announce every write, so only write on change.
function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function renderLevelStatus(inputClip, outputClip) {
  const status = state.connected
    ? levelStatus({
        inputDb: linearToDb(Math.max(...state.input.holds)),
        outputDb: linearToDb(Math.max(...state.output.holds)),
        inputClip,
        outputClip,
      })
    : { kind: 'silent', label: 'Sin entrada', advice: 'Conectá la consola para ver el nivel.' };
  setText(ui.levelStatus, status.label);
  setText(ui.levelAdvice, status.advice);
  ui.levelStatus.className = `level-status is-${status.kind}`;
}

function meterLoop(ts) {
  if (!state.lastFrame) state.lastFrame = ts;
  const dt = Math.min(0.1, (ts - state.lastFrame) / 1000);
  state.lastFrame = ts;

  const { input, output } = state;
  decayMeter(input, dt);
  decayMeter(output, dt);
  state.meterRms = Math.max(state.blockRms, state.meterRms * dbToLinear(-LEVEL_DECAY_DB * dt));

  renderChannel(input.levels[0], input.holds[0], ui.inputBarL, ui.inputPeakL, ui.inputValueL);
  renderChannel(input.levels[1], input.holds[1], ui.inputBarR, ui.inputPeakR, ui.inputValueR);
  renderChannel(output.levels[0], output.holds[0], ui.meterBarL, ui.meterPeakL, ui.meterValueL);
  renderChannel(output.levels[1], output.holds[1], ui.meterBarR, ui.meterPeakR, ui.meterValueR);
  ui.peakReadout.textContent = fmtDb(Math.max(...output.levels));
  ui.rmsReadout.textContent = fmtDb(state.meterRms);

  const now = performance.now();
  const inputClip = now < state.clipUntil;
  const outputClip = now < state.clipOutUntil;
  ui.ledClip.hidden = !inputClip;
  ui.ledClipOut.hidden = !outputClip;
  renderLevelStatus(inputClip, outputClip);

  if (state.limiterEnabled) {
    const shown = state.reductionDb >= 0.05 ? state.reductionDb : 0;
    ui.limitValue.textContent = `${shown ? '−' : ''}${shown.toFixed(1)} dB`;
  } else {
    ui.limitValue.textContent = 'apagado';
  }
  state.reductionDb = Math.max(0, state.reductionDb - LEVEL_DECAY_DB * dt);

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
  cancelMeasure();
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
  ui.btnAuto.disabled = true;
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
  ui.btnAuto.disabled = !state.connected;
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
  ui.resultCard.scrollIntoView?.({ block: 'nearest' });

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

ui.gainSlider.addEventListener('input', () => setGain(ui.gainSlider.value));
ui.btnGainDown.addEventListener('click', () => setGain(state.gainDb - 1));
ui.btnGainUp.addEventListener('click', () => setGain(state.gainDb + 1));
ui.btnGainReset.addEventListener('click', () => setGain(0));
ui.btnAuto.addEventListener('click', toggleMeasure);

ui.btnSettings.addEventListener('click', () => ui.settings.showModal());
ui.btnSettingsClose.addEventListener('click', () => ui.settings.close());
ui.settings.addEventListener('click', (event) => {
  // the dialog itself is only hit on its backdrop
  if (event.target === ui.settings) ui.settings.close();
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
setGain(0);
requestAnimationFrame(meterLoop);
refreshDevices();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
