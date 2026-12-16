import assert from 'node:assert/strict';
import { createAudioEngine } from '../js/audio.js';
import { createDrivetrain } from '../js/drivetrain.js';

// Count connected nodes and scheduled events, independent of the host audio driver.
export async function audioBudget(bank) {
  const { window, AudioWorkletNode, __REDLINE_ENGINE_BANKS__ } = globalThis;
  let ctx, targets = 0, cancellations = 0;
  const ramps = [], nodes = new Set();
  const param = () => ({
    value: 0, setTargetAtTime() { targets++; }, setValueAtTime() {}, cancelScheduledValues() { cancellations++; },
    linearRampToValueAtTime(value, time) { ramps.push({ value, time }); }, exponentialRampToValueAtTime() {},
  });
  class Node {
    constructor() {
      for (const key of 'gain frequency Q playbackRate delayTime threshold knee ratio attack release positionX positionY positionZ forwardX forwardY forwardZ upX upY upZ'.split(' ')) this[key] = param();
      this.outputs = new Set();
    }
    connect(to) { this.outputs.add(to); nodes.add(this); }
    disconnect() { this.outputs.clear(); nodes.delete(this); }
    start() {}
    stop() { this.disconnect(); }
  }
  class MockContext {
    constructor(opts) {
      ctx = this;
      this.options = opts;
      this.state = 'running';
      this.currentTime = 1;
      this.sampleRate = 24000;
      this.destination = new Node();
      this.listener = new Node();
      this.audioWorklet = { async addModule() {} };
    }
    createBuffer(ch, len) { return { getChannelData: () => new Float32Array(len) }; }
  }
  for (const type of ['Gain','DynamicsCompressor','BiquadFilter','Convolver','WaveShaper','BufferSource','Oscillator','Delay','Panner']) {
    MockContext.prototype['create' + type] = () => Object.assign(new Node(), { kind: type });
  }
  globalThis.window = { AudioContext: MockContext, location: { hash: '' } };
  globalThis.AudioWorkletNode = class extends Node {
    kind = 'Worklet';
    port = { postMessage() {} };
    parameters = new Map('cyl stroke lope rasp turbo ers exhaustHz rpm load shiftCut limiter pop running'.split(' ').map(k => [k, param()]));
  };
  globalThis.__REDLINE_ENGINE_BANKS__ = { manifest: { families: {} } };
  try {
    const engine = createAudioEngine(), tier = { id: 'gp', vmax: 320 };
    if (bank) engine.loadEngineBank('gp', { zones: [2000,4000,6000,8000,10000].map(rpm => ({ rpm, onLoad: { duration: 1 } })) });
    await engine.setEnabled(true);
    const cars = Array.from({ length: 10 }, (_, id) => ({
      id, x: id * 12, y: 2, v: 45, vLon: 45, in: { thr: 0.8 }, p: id, pitState: 'none',
      drivetrain: { ...createDrivetrain('gp', 90), rpm: 7500, running: 1, load: 0.8, shaftSpeed: 45 },
    }));
    const R = { cars, G: { L: 1000 }, L: 5 };
    const tick = (rate = 1, dt = 1 / 60) => engine.update(R, tier, { mode: 'trackside', camX: 0 }, 'racing', 0, rate, dt);
    tick();
    targets = cancellations = 0;
    for (let i = 1; i <= 60; i++) {
      ctx.currentTime = R.t = 1 + i / 60;
      for (const c of cars) { c.x -= 0.75; c.drivetrain.rpm += 5; }
      tick();
    }
    const live = new Set([ctx.destination]);
    for (const output of live) for (const n of nodes) if (n.outputs.has(output)) live.add(n);
    const count = kind => [...live].filter(n => n.kind === kind).length;
    const calls = targets, cancelled = cancellations;
    for (let i = 1; i <= 4; i++) {
      ctx.currentTime = R.t = 2 + i * 0.25;
      Object.assign(cars[3].drivetrain, { shiftCount: i, gear: i + 1, lastShiftDir: 1, shiftCutT: 0 });
      tick();
      tick();
    }
    Object.assign(cars[3].drivetrain, { shiftCount: 6, gear: 7 });
    R.t += 0.4;
    ctx.currentTime += 0.04;
    tick(10, 0.04);
    Object.assign(cars[3].drivetrain, { shiftCount: 7, gear: 6, lastShiftDir: -1 });
    tick();
    R.t = 0;
    Object.assign(cars[3].drivetrain, { shiftCount: 0, gear: 1 });
    tick();
    const cuts = ramps.filter(r => r.value === 0.14);
    console.log(`${bank ? 'WAV' : 'Worklet'} | connected=${live.size - 1} panners=${count('Panner')} loops=${count('BufferSource')} targets/s=${calls} cancels/s=${cancelled} cuts=${cuts.length}/6`);
    assert.equal(ctx.options.latencyHint, 'balanced');
    assert.equal(count('Convolver'), 1);
    assert.equal(count('Panner'), 12);
    assert.equal(count('Worklet'), bank ? 0 : 4);
    assert.ok(count('BufferSource') <= 26 && calls < 8000);
    assert.equal(cuts.length, 6);
    assert.ok(cuts[5].time - cuts[4].time >= 0.039);
    assert.ok([...live].every(n => n.kind !== 'Panner' || n.panningModel === 'equalpower'));
    for (const cut of cuts) assert.ok(ramps.some(r => r.value === 1 && Math.abs(r.time - cut.time - 0.034) < 1e-6));
    for (const car of cars) car.x += 1500;
    for (let i = 0; i < 10; i++) { ctx.currentTime += 0.02; tick(); }
    assert.ok(![...nodes].some(n => n.kind === 'Panner' || n.kind === 'Worklet'));
  } finally {
    Object.assign(globalThis, { window, AudioWorkletNode, __REDLINE_ENGINE_BANKS__ });
  }
}
