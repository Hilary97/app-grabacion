// Minimal DOM + Web Audio fakes so src/app.js can be imported in Node and its
// wiring (constraints, audio graph, fallbacks) can be exercised without a browser.
const APP_URL = new URL('../../src/app.js', import.meta.url);

let moduleCounter = 0;

class FakeElement {
  constructor(id, tag = 'div') {
    this.id = id;
    this.tagName = tag.toUpperCase();
    this.textContent = '';
    this.className = '';
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.checked = false;
    this.style = {};
    this.attributes = new Map();
    this.children = [];
    this.listeners = new Map();
  }

  addEventListener(type, fn) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  async dispatch(type) {
    const results = [];
    for (const fn of this.listeners.get(type) ?? []) results.push(await fn({ target: this }));
    return results;
  }

  appendChild(child) {
    this.children.push(child);
    return child;
  }

  setAttribute(name, value) {
    this.attributes.set(name, value);
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  click() {
    this.clicked = (this.clicked ?? 0) + 1;
  }

  set innerHTML(value) {
    if (value === '') this.children = [];
  }

  get innerHTML() {
    return '';
  }
}

// Emulates the <select> behaviours app.js relies on: clearing via innerHTML and
// selecting the first option once options exist.
class FakeSelect extends FakeElement {
  constructor(id) {
    super(id, 'select');
    this.options = [];
    this.value = '';
  }

  appendChild(option) {
    this.options.push(option);
    this.children.push(option);
    if (this.options.length === 1) this.value = option.value;
    return option;
  }

  set innerHTML(value) {
    if (value === '') {
      this.options = [];
      this.children = [];
      this.value = '';
    }
  }

  get innerHTML() {
    return '';
  }
}

export function makeOption(value, textContent) {
  const option = new FakeElement('option', 'option');
  option.value = value;
  option.textContent = textContent;
  return option;
}

export function makeStream({ label = 'USB Audio CODEC', settings = { channelCount: 2 }, deviceId = 'usb-1' } = {}) {
  const track = {
    label,
    getSettings: () => settings,
    onended: null,
    stopped: 0,
    stop() {
      track.stopped += 1;
    },
  };
  return {
    track,
    getAudioTracks: () => [track],
    getTracks: () => [track],
  };
}

export function makeDevices() {
  return {
    audioinput: (deviceId, label) => ({ kind: 'audioinput', deviceId, label }),
    audiooutput: (deviceId = 'out-1') => ({ kind: 'audiooutput', deviceId, label: 'Speaker' }),
    videoinput: (deviceId = 'cam-1') => ({ kind: 'videoinput', deviceId, label: 'Camera' }),
  };
}

/**
 * Loads a fresh instance of src/app.js with fake DOM, navigator and Web Audio.
 * Returns handles to the elements, the recorded calls and every audio object
 * the app built.
 */
export async function loadApp({
  devices = [],
  stream = makeStream(),
  getUserMedia,
  contextSampleRate = null,
  contextThrowsOnce = false,
  contextInitialState = 'running',
  getUserMediaAvailable = true,
  workletAvailable = true,
} = {}) {
  // --- DOM ---
  const elements = new Map();
  // mirrors the initial markup of index.html
  const seeded = {
    'gain-slider': { value: '0' },
    'limiter-toggle': { checked: true },
    'bit-depth-select': { value: '16' },
    'device-select': { value: '' },
    'btn-disconnect': { hidden: true },
    'device-warning': { hidden: true },
    'led-clip': { hidden: true },
    'led-limit': { hidden: true },
    'btn-stop': { hidden: true },
    'result-card': { hidden: true },
  };

  const getElement = (id) => {
    if (elements.has(id)) return elements.get(id);
    const select = id === 'device-select' || id === 'bit-depth-select';
    const element = select ? new FakeSelect(id) : new FakeElement(id);
    const seed = seeded[id];
    if (seed) Object.assign(element, seed);
    elements.set(id, element);
    return element;
  };

  const documentStub = {
    hidden: false,
    getElementById: getElement,
    createElement: (tag) => new FakeElement(tag, tag),
    addEventListener: () => {},
  };

  // --- navigator ---
  const calls = { getUserMedia: [], enumerateDevices: 0 };

  const enumerateDevices = async () => {
    calls.enumerateDevices += 1;
    return typeof devices === 'function' ? devices() : devices;
  };

  const defaultGetUserMedia = async (constraints) => {
    calls.getUserMedia.push(constraints);
    return typeof stream === 'function' ? stream(constraints) : stream;
  };

  const mediaGetUserMedia = async (constraints) => {
    if (getUserMedia) {
      calls.getUserMedia.push(constraints);
      return getUserMedia(constraints);
    }
    return defaultGetUserMedia(constraints);
  };

  const mediaDevices = {
    enumerateDevices,
    addEventListener: () => {},
  };
  if (getUserMediaAvailable) mediaDevices.getUserMedia = mediaGetUserMedia;

  const navigatorStub = { mediaDevices };

  // --- Web Audio ---
  const contexts = [];
  const workletNodes = [];
  const edges = [];

  const makeNode = (ctx, kind, extra = {}) => ({
    kind,
    ...extra,
    connected: [],
    disconnected: 0,
    connect(target) {
      this.connected.push(target);
      edges.push({ from: kind, to: target.kind ?? 'destination' });
      return target;
    },
    disconnect() {
      this.disconnected += 1;
    },
  });

  class FakeAudioContext {
    constructor(options) {
      if (FakeAudioContext.throwOnConstruct) {
        FakeAudioContext.throwOnConstruct = false;
        throw new Error('requested sampleRate is not supported');
      }
      this.options = options;
      this.sampleRate =
        FakeAudioContext.forcedSampleRate ?? options?.sampleRate ?? FakeAudioContext.fallbackSampleRate;
      this.state = FakeAudioContext.initialState;
      this.destination = { kind: 'destination' };
      this.edges = edges;
      this.modules = [];
      this.resumed = 0;
      this.closed = 0;
      this.audioWorklet = {
        addModule: async (path) => {
          this.modules.push(path);
        },
      };
      contexts.push(this);
    }

    createMediaStreamSource(sourceStream) {
      this.sourceNode = makeNode(this, 'source', { stream: sourceStream });
      return this.sourceNode;
    }

    createGain() {
      this.gainNode = makeNode(this, 'gain', { gain: { value: 1 } });
      return this.gainNode;
    }

    async resume() {
      this.resumed += 1;
      this.state = 'running';
    }

    async close() {
      this.closed += 1;
      this.state = 'closed';
    }
  }

  FakeAudioContext.throwOnConstruct = contextThrowsOnce;
  FakeAudioContext.forcedSampleRate = contextSampleRate;
  FakeAudioContext.fallbackSampleRate = 48000;
  FakeAudioContext.initialState = contextInitialState;

  class FakeAudioWorkletNode {
    constructor(ctx, name, options) {
      this.kind = 'worklet';
      this.ctx = ctx;
      this.name = name;
      this.options = options;
      this.connected = [];
      const port = {
        onmessage: null,
        posted: [],
        postMessage: (message) => port.posted.push(message),
      };
      this.port = port;
      workletNodes.push(this);
    }

    connect(target) {
      this.connected.push(target);
      edges.push({ from: 'worklet', to: target.kind ?? 'destination' });
      return target;
    }

    disconnect() {
      this.disconnected = (this.disconnected ?? 0) + 1;
    }
  }

  const rafCallbacks = [];
  const requestAnimationFrameStub = (cb) => {
    rafCallbacks.push(cb);
    return rafCallbacks.length;
  };

  // --- install globals ---
  const previous = {
    document: globalThis.document,
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    AudioContext: globalThis.AudioContext,
    AudioWorkletNode: globalThis.AudioWorkletNode,
    requestAnimationFrame: globalThis.requestAnimationFrame,
  };

  const define = (name, value) =>
    Object.defineProperty(globalThis, name, {
      value,
      configurable: true,
      writable: true,
    });

  define('document', documentStub);
  define('navigator', navigatorStub);
  define('AudioContext', FakeAudioContext);
  define('requestAnimationFrame', requestAnimationFrameStub);
  if (workletAvailable) define('AudioWorkletNode', FakeAudioWorkletNode);
  else define('AudioWorkletNode', undefined);

  moduleCounter += 1;
  const appUrl = `${APP_URL.href}?instance=${moduleCounter}`;
  await import(appUrl);
  // let the init-time refreshDevices() settle
  await new Promise((resolve) => setImmediate(resolve));

  return {
    elements,
    ui: getElement,
    calls,
    contexts,
    workletNodes,
    edges,
    rafCallbacks,
    documentStub,
    AudioContextFake: FakeAudioContext,
    click: (id) => getElement(id).dispatch('click'),
    change: async (id) => getElement(id).dispatch('change'),
    restore() {
      define('document', previous.document);
      if (previous.navigator) Object.defineProperty(globalThis, 'navigator', previous.navigator);
      else delete globalThis.navigator;
      define('AudioContext', previous.AudioContext);
      define('AudioWorkletNode', previous.AudioWorkletNode);
      define('requestAnimationFrame', previous.requestAnimationFrame);
    },
  };
}
