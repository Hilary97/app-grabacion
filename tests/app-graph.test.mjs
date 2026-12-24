import test from 'node:test';
import assert from 'node:assert/strict';
import { meterPosition } from '../src/level.js';
import { loadApp, makeStream, makeDevices } from './helpers/app-harness.mjs';

const dev = makeDevices();

const BASE_AUDIO_CONSTRAINTS = {
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
  channelCount: { ideal: 2 },
  sampleRate: { ideal: 48000 },
};

test('sin dispositivos: el selector queda vacío y no se manda deviceId', async (t) => {
  const h = await loadApp({ devices: [] });
  t.after(() => h.restore());

  const select = h.ui('device-select');
  assert.equal(select.options.length, 1);
  assert.equal(select.options[0].textContent, '— sin dispositivos —');
  assert.equal(select.value, '');

  await h.click('btn-connect');
  assert.equal(h.calls.getUserMedia.length, 1);
  assert.deepEqual(h.calls.getUserMedia[0], {
    audio: BASE_AUDIO_CONSTRAINTS,
    video: false,
  });
});

test('con una entrada enumerada la selecciona y pide deviceId exact', async (t) => {
  const h = await loadApp({ devices: [dev.audioinput('usb-1', 'USB Audio CODEC')] });
  t.after(() => h.restore());

  const select = h.ui('device-select');
  assert.equal(select.value, 'usb-1');
  assert.equal(select.options[0].textContent, 'USB Audio CODEC');

  await h.click('btn-connect');
  assert.deepEqual(h.calls.getUserMedia[0], {
    audio: { ...BASE_AUDIO_CONSTRAINTS, deviceId: { exact: 'usb-1' } },
    video: false,
  });
});

test('el grafo de audio queda source → worklet → gain silencioso → destination', async (t) => {
  const h = await loadApp({ devices: [dev.audioinput('usb-1', 'USB Audio CODEC')] });
  t.after(() => h.restore());

  await h.click('btn-connect');

  assert.equal(h.contexts.length, 1);
  const ctx = h.contexts[0];
  assert.deepEqual(ctx.options, { sampleRate: 48000 });
  assert.deepEqual(ctx.modules, ['./src/pcm-worklet.js']);

  assert.equal(h.workletNodes.length, 1);
  const worklet = h.workletNodes[0];
  assert.equal(worklet.name, 'pcm-capture');
  assert.deepEqual(worklet.options, { numberOfInputs: 1, numberOfOutputs: 1 });

  assert.deepEqual(h.edges, [
    { from: 'source', to: 'worklet' },
    { from: 'worklet', to: 'gain' },
    { from: 'gain', to: 'destination' },
  ]);
  assert.equal(ctx.gainNode.gain.value, 0);
  assert.deepEqual(worklet.port.posted, [
    { type: 'start', channels: 2, chunkFrames: 4096 },
  ]);

  assert.equal(h.ui('status-pill').textContent, 'Listo');
  assert.equal(h.ui('status-pill').className, 'pill pill-ready');
  assert.equal(h.ui('rec-status').textContent, 'Listo. Ajustá el nivel y grabá.');
  assert.equal(h.ui('btn-connect').hidden, true);
  assert.equal(h.ui('btn-disconnect').hidden, false);
  assert.equal(h.ui('gain-slider').disabled, false);
});

test('adapta los canales a lo que reporta la pista (6 → 2, ausente → 2, 1 → 1)', async (t) => {
  const cases = [
    { settings: { channelCount: 6 }, expected: 2 },
    { settings: {}, expected: 2 },
    { settings: { channelCount: 1 }, expected: 1 },
  ];
  for (const { settings, expected } of cases) {
    const h = await loadApp({
      devices: [dev.audioinput('usb-1', 'USB Audio CODEC')],
      stream: makeStream({ settings }),
    });
    t.after(() => h.restore());

    await h.click('btn-connect');
    assert.deepEqual(h.workletNodes[0].port.posted[0], {
      type: 'start',
      channels: expected,
      chunkFrames: 4096,
    });
  }
});

test('si el AudioContext rechaza 48 kHz, cae al contexto por defecto y usa su frecuencia real', async (t) => {
  const h = await loadApp({
    devices: [dev.audioinput('usb-1', 'USB Audio CODEC')],
    contextThrowsOnce: true,
    contextSampleRate: 44100,
  });
  t.after(() => h.restore());

  await h.click('btn-connect');
  assert.equal(h.contexts.length, 1);
  assert.equal(h.contexts[0].options, undefined);

  await h.click('btn-record');
  assert.match(h.ui('rec-status').textContent, /^Grabando 16-bit · 44\.1 kHz · estéreo$/);
});

test('un AudioContext suspendido se reanuda antes de armar el grafo', async (t) => {
  const h = await loadApp({
    devices: [dev.audioinput('usb-1', 'USB Audio CODEC')],
    contextInitialState: 'suspended',
  });
  t.after(() => h.restore());

  await h.click('btn-connect');
  assert.equal(h.contexts[0].resumed, 1);
  assert.equal(h.contexts[0].state, 'running');
});

test('NotFoundError deja la app reintentable y explica que no hay entrada', async (t) => {
  t.mock.method(console, 'error', () => {});
  const h = await loadApp({
    devices: [dev.audioinput('usb-1', 'USB Audio CODEC')],
    getUserMedia: async () => {
      const err = new Error('Requested device not found');
      err.name = 'NotFoundError';
      throw err;
    },
  });
  t.after(() => h.restore());

  await h.click('btn-connect');

  assert.equal(h.ui('status-pill').textContent, 'Sin entrada');
  assert.equal(h.ui('status-pill').className, 'pill pill-idle');
  assert.equal(
    h.ui('device-line').textContent,
    'No se encontró ninguna entrada de audio conectada.'
  );
  assert.equal(h.ui('btn-connect').disabled, false);
  assert.equal(h.ui('btn-connect').hidden, false);
  assert.equal(h.ui('btn-disconnect').hidden, true);
  assert.equal(h.workletNodes.length, 0);
});

test('NotAllowedError explica cómo habilitar el permiso', async (t) => {
  t.mock.method(console, 'error', () => {});
  const h = await loadApp({
    devices: [dev.audioinput('usb-1', 'USB Audio CODEC')],
    getUserMedia: async () => {
      const err = new Error('Permission denied');
      err.name = 'NotAllowedError';
      throw err;
    },
  });
  t.after(() => h.restore());

  await h.click('btn-connect');
  assert.equal(
    h.ui('device-line').textContent,
    'Permiso de micrófono denegado. Habilitalo en Ajustes del navegador.'
  );
  assert.equal(h.ui('status-pill').textContent, 'Sin entrada');
});

test('cualquier otro error de captura muestra el mensaje', async (t) => {
  t.mock.method(console, 'error', () => {});
  const h = await loadApp({
    devices: [dev.audioinput('usb-1', 'USB Audio CODEC')],
    getUserMedia: async () => {
      throw new Error('boom');
    },
  });
  t.after(() => h.restore());

  await h.click('btn-connect');
  assert.equal(h.ui('device-line').textContent, 'No se pudo conectar la entrada: boom');
});

test('una entrada con etiqueta de micrófono interno dispara el aviso de USB', async (t) => {
  const h = await loadApp({
    devices: [dev.audioinput('mic-1', 'iPhone Microphone')],
    stream: makeStream({ label: 'iPhone Microphone', deviceId: 'mic-1' }),
  });
  t.after(() => h.restore());

  await h.click('btn-connect');

  assert.equal(h.ui('device-warning').hidden, false);
  assert.match(h.ui('device-warning').textContent, /micrófono interno del iPhone/);
  assert.match(h.ui('device-warning').textContent, /cable USB-B/);
  assert.equal(h.ui('device-line').textContent, 'iPhone Microphone, estéreo, 48 kHz');
});

test('una entrada USB se muestra sin aviso', async (t) => {
  const h = await loadApp({
    devices: [dev.audioinput('usb-1', 'USB Audio CODEC')],
    stream: makeStream({ label: 'USB Audio CODEC', deviceId: 'usb-1' }),
  });
  t.after(() => h.restore());

  await h.click('btn-connect');

  assert.equal(h.ui('device-warning').hidden, true);
  assert.equal(h.ui('device-line').textContent, 'USB Audio CODEC, estéreo, 48 kHz');
});

test('refreshDevices lista solo audioinput y conserva la selección actual', async (t) => {
  const h = await loadApp({
    devices: [
      dev.audioinput('usb-1', 'USB Audio CODEC'),
      dev.audioinput('mic-1', 'iPhone Microphone'),
      dev.audiooutput(),
      dev.videoinput(),
    ],
  });
  t.after(() => h.restore());

  const select = h.ui('device-select');
  assert.deepEqual(
    select.options.map((o) => [o.value, o.textContent]),
    [
      ['usb-1', 'USB Audio CODEC'],
      ['mic-1', 'iPhone Microphone'],
    ]
  );
  assert.equal(select.value, 'usb-1');

  select.value = 'mic-1';
  await h.click('btn-refresh-devices');
  assert.equal(select.value, 'mic-1');
});

test('sin AudioWorklet avisa y no pide permiso de micrófono', async (t) => {
  const h = await loadApp({
    devices: [dev.audioinput('usb-1', 'USB Audio CODEC')],
    workletAvailable: false,
  });
  t.after(() => h.restore());

  await h.click('btn-connect');

  assert.equal(
    h.ui('device-line').textContent,
    'Este navegador no soporta AudioWorklet. Actualizá el sistema o probá con Chrome.'
  );
  assert.equal(h.calls.getUserMedia.length, 0);
});

test('sin getUserMedia avisa que el navegador no soporta captura', async (t) => {
  const h = await loadApp({ devices: [], getUserMediaAvailable: false });
  t.after(() => h.restore());

  await h.click('btn-connect');

  assert.equal(
    h.ui('device-line').textContent,
    'Este navegador no soporta captura de audio. Necesitás Safari iOS 14.5+ o Chrome.'
  );
  assert.equal(h.ui('btn-connect').disabled, false);
});

function sendBlock(h, ...levels) {
  const channels = levels.map((level) => new Float32Array(4096).fill(level));
  h.workletNodes[0].port.onmessage({ data: { type: 'pcm', channels, frames: 4096 } });
  return channels;
}

const renderMeter = (h, ts) => h.rafCallbacks.at(-1)(ts);

test('el medidor muestra L y R por separado y el pico general es el mayor', async (t) => {
  for (const { levels, left, right } of [
    { levels: [0.5, 0.05], left: '−6.0', right: '−26.0' },
    { levels: [0.05, 0.5], left: '−26.0', right: '−6.0' },
    { levels: [0.5, 0], left: '−6.0', right: '−∞' },
  ]) {
    const h = await loadApp({ devices: [dev.audioinput('usb-1', 'USB Audio CODEC')] });
    t.after(() => h.restore());
    await h.click('btn-connect');
    sendBlock(h, ...levels);
    renderMeter(h, 1000);

    assert.equal(h.ui('meter-value-l').textContent, left);
    assert.equal(h.ui('meter-value-r').textContent, right);
    assert.equal(h.ui('peak-readout').textContent, '−6.0');
    for (const [side, level] of [['l', levels[0]], ['r', levels[1]]]) {
      const expected = meterPosition(20 * Math.log10(level));
      assert.ok(Math.abs(parseFloat(h.ui(`meter-bar-${side}`).style.height) - expected) < 0.01);
      assert.ok(Math.abs(parseFloat(h.ui(`meter-peak-${side}`).style.bottom) - expected) < 0.01);
    }
  }
});

test('cada canal del medidor decae por su cuenta', async (t) => {
  const h = await loadApp({ devices: [dev.audioinput('usb-1', 'USB Audio CODEC')] });
  t.after(() => h.restore());
  await h.click('btn-connect');
  sendBlock(h, 0.5, 0.5);
  renderMeter(h, 1000);
  sendBlock(h, 0.5, 0);
  renderMeter(h, 1100);

  assert.equal(h.ui('meter-value-l').textContent, '−6.0');
  assert.equal(h.ui('meter-value-r').textContent, '−8.4');
});

test('una entrada mono muestra el mismo nivel en L y R', async (t) => {
  const h = await loadApp({
    devices: [dev.audioinput('usb-1', 'USB Audio CODEC')],
    stream: makeStream({ settings: { channelCount: 1 } }),
  });
  t.after(() => h.restore());
  await h.click('btn-connect');
  sendBlock(h, 0.5);
  renderMeter(h, 1000);

  assert.equal(h.ui('meter-value-l').textContent, '−6.0');
  assert.equal(h.ui('meter-value-r').textContent, '−6.0');
});

async function connectedApp(t, options = {}) {
  const h = await loadApp({ devices: [dev.audioinput('usb-1', 'USB Audio CODEC')], ...options });
  t.after(() => h.restore());
  await h.click('btn-connect');
  return h;
}

async function setGain(h, db) {
  h.ui('gain-slider').value = String(db);
  await h.ui('gain-slider').dispatch('input');
}

// 10 s at 48 kHz in 4096-frame blocks
const MEASURE_BLOCKS = Math.ceil((10 * 48000) / 4096);

test('la entrada se mide antes de la ganancia y la salida después', async (t) => {
  const h = await connectedApp(t);
  await setGain(h, 6);
  sendBlock(h, 0.1, 0.05);
  renderMeter(h, 1000);

  assert.equal(h.ui('input-value-l').textContent, '−20.0');
  assert.equal(h.ui('input-value-r').textContent, '−26.0');
  assert.equal(h.ui('meter-value-l').textContent, '−14.0');
  assert.equal(h.ui('meter-value-r').textContent, '−20.0');
});

test('la ganancia de la app no prende CLIP; muestra cuánto baja el limitador', async (t) => {
  const h = await connectedApp(t);
  await setGain(h, 12);
  sendBlock(h, 0.5, 0.5);
  renderMeter(h, 1000);

  assert.equal(h.ui('led-clip').hidden, true);
  assert.equal(h.ui('limit-value').textContent, '−7.0 dB');
  assert.match(h.ui('level-advice').textContent, /ganancia en la app/);
});

test('una consola saturada prende CLIP aunque la ganancia de la app la baje', async (t) => {
  const h = await connectedApp(t);
  await setGain(h, -12);
  sendBlock(h, 1, 0.1);
  renderMeter(h, 1000);

  assert.equal(h.ui('led-clip').hidden, false);
  assert.match(h.ui('level-advice').textContent, /consola está saturando/);
});

test('sin limitador avisa que satura la grabación, no la consola', async (t) => {
  const h = await connectedApp(t);
  h.ui('limiter-toggle').checked = false;
  await h.change('limiter-toggle');
  await setGain(h, 12);
  sendBlock(h, 0.5, 0.5);
  renderMeter(h, 1000);

  assert.equal(h.ui('led-clip').hidden, true);
  assert.equal(h.ui('led-clip-out').hidden, false);
  assert.equal(h.ui('limit-value').textContent, 'apagado');
  assert.match(h.ui('level-advice').textContent, /grabación está saturando/);
});

test('los botones de ganancia mueven 1 dB, respetan el tope y vuelven a 0', async (t) => {
  const h = await connectedApp(t);
  await h.click('btn-gain-up');
  await h.click('btn-gain-up');
  await h.click('btn-gain-down');
  assert.equal(h.ui('gain-value').textContent, '+1.0 dB');
  assert.equal(Number(h.ui('gain-slider').value), 1);

  await setGain(h, 36);
  await h.click('btn-gain-up');
  assert.equal(h.ui('gain-value').textContent, '+36.0 dB');
  assert.equal(h.ui('gain-warning').hidden, false);

  await h.click('btn-gain-reset');
  assert.equal(h.ui('gain-value').textContent, '+0.0 dB');
  assert.equal(h.ui('gain-warning').hidden, true);
});

test('un cambio de ganancia entra en rampa, sin salto', async (t) => {
  const h = await connectedApp(t);
  sendBlock(h, 0.1, 0.1);
  await setGain(h, 12);
  const [left] = sendBlock(h, 0.1, 0.1);

  assert.ok(Math.abs(left[0] - 0.1) < 0.001);
  assert.ok(Math.abs(left.at(-1) - 0.1 * 10 ** (12 / 20)) < 1e-6);
  for (let i = 1; i < left.length; i++) assert.ok(Math.abs(left[i] - left[i - 1]) < 0.001);
});

test('Ajustar nivel mide 10 segundos y lleva el pico a −9 dBFS', async (t) => {
  const h = await connectedApp(t);
  await setGain(h, 3);
  await h.click('btn-auto');
  for (let i = 0; i < MEASURE_BLOCKS - 1; i++) sendBlock(h, i === 5 ? 0.1 : 0.02, 0.01);
  assert.equal(h.ui('gain-value').textContent, '+3.0 dB');
  sendBlock(h, 0.02, 0.01);

  assert.equal(h.ui('gain-value').textContent, '+11.0 dB');
  assert.equal(h.ui('btn-auto').textContent, 'Ajustar nivel');
});

test('Ajustar nivel no toca la ganancia si no hay señal', async (t) => {
  const h = await connectedApp(t);
  await setGain(h, 3);
  await h.click('btn-auto');
  for (let i = 0; i < MEASURE_BLOCKS; i++) sendBlock(h, 0, 0);

  assert.equal(h.ui('gain-value').textContent, '+3.0 dB');
  assert.match(h.ui('auto-status').textContent, /No llegó señal/);
});

test('grabar, mover la ganancia o tocar de nuevo cancela la medición', async (t) => {
  for (const cancel of [
    (h) => h.click('btn-auto'),
    (h) => h.click('btn-gain-up'),
    (h) => h.click('btn-record'),
  ]) {
    const h = await connectedApp(t);
    await h.click('btn-auto');
    sendBlock(h, 0.01, 0.01);
    await cancel(h);
    const gain = h.ui('gain-value').textContent;
    for (let i = 0; i < MEASURE_BLOCKS; i++) sendBlock(h, 0.01, 0.01);
    assert.equal(h.ui('gain-value').textContent, gain);
    assert.equal(h.ui('btn-auto').textContent, 'Ajustar nivel');
  }
});

test('Ajustar nivel solo está disponible conectado y sin grabar', async (t) => {
  const h = await connectedApp(t);
  assert.equal(h.ui('btn-auto').disabled, false);
  await h.click('btn-record');
  assert.equal(h.ui('btn-auto').disabled, true);
  await h.click('btn-stop');
  assert.equal(h.ui('btn-auto').disabled, false);
  await h.click('btn-disconnect');
  assert.equal(h.ui('btn-auto').disabled, true);
});
