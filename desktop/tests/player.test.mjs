import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

globalThis.window = new EventTarget();
Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
const instances = [];
class FakeAudio extends EventTarget {
  constructor() { super(); this.src = ''; this.paused = true; this.currentTime = 0; this.duration = 120; this.buffered = { length: 1, start: () => 0, end: () => 60 }; instances.push(this); }
  load() {}
  pause() { this.paused = true; }
  play() { this.paused = false; this.dispatchEvent(new Event('playing')); return Promise.resolve(); }
  removeAttribute() { this.src = ''; this.currentTime = 0; }
  getAttribute() { return this.src; }
}
globalThis.Audio = FakeAudio;
const node = () => ({ connect() {}, gain: { setTargetAtTime() {} }, threshold: {}, ratio: {} });
globalThis.AudioContext = class { currentTime = 0; destination = {}; createGain = node; createDynamicsCompressor = node; createMediaElementSource = node; resume = async () => {}; };
const source = stripTypeScriptTypes(fs.readFileSync('src/lib/desktop.ts', 'utf8'));
const { createDesktopBridge } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const tick = () => new Promise(r => setImmediate(r));
const item = (key, id = 'aaaaaaaaaaa') => ({ id, key, title: key, author_name: 'Artist' });
const api = resolve => ({ invoke: async (method, args) => method === 'bootstrap' ? { version: 'test', jobs: [] } : resolve(args), onDownloads() {} });

test('duplicate entries keep independent keys; edits retain current position and paused state', async () => {
  const bridge = createDesktopBridge(api(async ({ id }) => ({ url: 'https://example.invalid/' + id, format: 'test' })));
  bridge.playQueue(JSON.stringify([item('first'), item('second'), item('third')]), 0, 0);
  await tick(); bridge.control('seek', 35); bridge.control('pause');
  bridge.editQueue('third', -1); bridge.editQueue('second', 0);
  let state = JSON.parse(bridge.state());
  assert.equal(state.time, 35); assert.equal(state.key, 'first'); assert.equal(state.playing, false); assert.equal(state.count, 2);
  bridge.control('next'); await tick(); state = JSON.parse(bridge.state());
  assert.equal(state.key, 'third'); assert.equal(state.playing, true);
});

test('late resolution cannot replace a new selection; pause while preparing stays paused', async () => {
  const pending = new Map();
  const bridge = createDesktopBridge(api(({ id }) => new Promise(resolve => pending.set(id, resolve))));
  bridge.playQueue(JSON.stringify([item('old', 'aaaaaaaaaaa')]), 0, 0);
  bridge.playQueue(JSON.stringify([item('new', 'bbbbbbbbbbb')]), 0, 0);
  bridge.control('pause');
  pending.get('bbbbbbbbbbb')({ url: 'https://example.invalid/new', format: 'test' }); await tick();
  pending.get('aaaaaaaaaaa')({ url: 'https://example.invalid/old', format: 'test' }); await tick();
  assert.equal(JSON.parse(bridge.state()).key, 'new');
  assert.equal(JSON.parse(bridge.state()).playing, false);
  const audio = instances.at(-2); assert.equal(audio.src, 'https://example.invalid/new'); assert.equal(audio.paused, true);
});

test('automatic transition and repeat keep the selected queue occurrence', async () => {
  const bridge = createDesktopBridge(api(async ({ id }) => ({ url: 'https://example.invalid/' + id, format: 'test' })));
  bridge.playQueue(JSON.stringify([item('first'), item('duplicate')]), 0, 0); await tick();
  const audio = instances.at(-2); audio.dispatchEvent(new Event('ended')); await tick();
  assert.equal(JSON.parse(bridge.state()).key, 'duplicate');
  bridge.setRepeat(2); audio.currentTime = 120; audio.dispatchEvent(new Event('ended')); await tick();
  assert.equal(JSON.parse(bridge.state()).key, 'duplicate'); assert.equal(JSON.parse(bridge.state()).time, 0);
  bridge.control('pause');
});

test('advancing reuses the prepared audio element without another resolution', async () => {
  let resolutions = 0;
  const bridge = createDesktopBridge({ invoke: async (method, args) => {
    if (method === 'bootstrap') return { version: 'test', jobs: [] };
    if (method !== 'resolve') return true;
    resolutions++; return { url: 'https://example.invalid/' + args.id, format: 'test' };
  }, onDownloads() {} });
  bridge.playQueue(JSON.stringify([item('first'), item('second', 'bbbbbbbbbbb')]), 0, 0);
  await tick();
  const prepared = instances.at(-1); prepared.readyState = 4;
  assert.equal(prepared.src, 'https://example.invalid/bbbbbbbbbbb');
  const before = resolutions;
  bridge.control('next'); await tick();
  assert.equal(resolutions, before); assert.equal(prepared.paused, false);
  assert.equal(JSON.parse(bridge.state()).key, 'second');
  bridge.control('pause');
});

test('manual next promotes an in-flight preload instead of resolving again', async () => {
  let resolutions = 0;
  const pending = new Map();
  const bridge = createDesktopBridge({ invoke: async (method, args) => {
    if (method === 'bootstrap') return { version: 'test', jobs: [] };
    if (method !== 'resolve') return true;
    resolutions++;
    return new Promise(resolve => pending.set(args.id + ':' + args.purpose, resolve));
  }, onDownloads() {} });
  bridge.playQueue(JSON.stringify([item('first'), item('second', 'bbbbbbbbbbb')]), 0, 0);
  await tick();
  pending.get('aaaaaaaaaaa:playback')({ url: 'https://example.invalid/aaaaaaaaaaa', format: 'test' });
  await tick(); await tick();
  // Preload for the second song is now in flight; press Next before it lands.
  assert.ok(pending.has('bbbbbbbbbbb:preload'));
  const before = resolutions;
  bridge.control('next');
  await tick();
  pending.get('bbbbbbbbbbb:preload')({ url: 'https://example.invalid/bbbbbbbbbbb', format: 'test' });
  await tick(); await tick();
  assert.equal(resolutions, before, 'no second resolution for the promoted preload');
  const state = JSON.parse(bridge.state());
  assert.equal(state.key, 'second');
  assert.equal(state.playing, true);
  assert.equal(instances.at(-2).src, 'https://example.invalid/bbbbbbbbbbb');
  bridge.control('pause');
});

test('adaptive preparation preference gates speculative preloads', async () => {
  let preloads = 0, playback = 0;
  const bridge = createDesktopBridge({ invoke: async (method, args) => {
    if (method === 'bootstrap') return { version: 'test', jobs: [] };
    if (method !== 'resolve') return true;
    if (args.purpose === 'preload') preloads++; else playback++;
    return { url: 'https://example.invalid/' + args.id, format: 'test' };
  }, onDownloads() {} });
  bridge.setPlaybackPreferences(JSON.stringify({ adaptivePreparation: false }));
  bridge.playQueue(JSON.stringify([item('first'), item('second', 'bbbbbbbbbbb')]), 0, 0);
  await tick(); await tick();
  assert.equal(playback, 1);
  assert.equal(preloads, 0);
  bridge.control('pause');
});

test('playback rate, equalizer and crossfade controls apply without breaking playback', async () => {
  const bridge = createDesktopBridge(api(async ({ id }) => ({ url: 'https://example.invalid/' + id, format: 'test' })));
  bridge.playQueue(JSON.stringify([item('first'), item('second', 'bbbbbbbbbbb')]), 0, 0);
  await tick();
  const audio = instances.at(-2);
  bridge.control('rate', 1.5);
  assert.equal(audio.playbackRate, 1.5);
  bridge.control('rate', 99); // out of range resets to normal speed
  assert.equal(audio.playbackRate, 1);
  bridge.setEqualizer(6, -3, 4); // mock AudioContext has no biquads: must be a safe no-op
  bridge.setCrossfade(6);
  bridge.control('next'); await tick();
  assert.equal(JSON.parse(bridge.state()).key, 'second');
  bridge.control('pause');
});
