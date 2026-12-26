import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';

// Load the shared TS engines by type-stripping them into a temp tree that
// mirrors src/lib, rewriting relative specifiers to .mjs.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spotitube-playback-'));
for (const dir of ['src/lib/playback', 'src/lib/local-music']) {
  fs.mkdirSync(path.join(tmp, dir), { recursive: true });
  for (const file of fs.readdirSync(path.join(root, dir)).filter(f => f.endsWith('.ts'))) {
    let code = stripTypeScriptTypes(fs.readFileSync(path.join(root, dir, file), 'utf8'));
    code = code.replace(/(from\s+['"])(\.\.?\/[^'"]+?)(['"])/g, (_m, a, spec, z) =>
      a + spec.replace(/\.ts$/, '') + (spec.endsWith('.ts') || !path.extname(spec) ? '.mjs' : '') + z);
    fs.writeFileSync(path.join(tmp, dir, file.replace(/\.ts$/, '.mjs')), code);
  }
}
const load = rel => import(pathToFileURL(path.join(tmp, rel)).href);
const adaptive = await load('src/lib/playback/adaptive-buffer.mjs');
const scheduler = await load('src/lib/playback/preparation-scheduler.mjs');
const sources = await load('src/lib/playback/source-selection.mjs');
const metrics = await load('src/lib/playback/playback-metrics.mjs');
const matching = await load('src/lib/local-music/matching.mjs');
const catalogLogic = await load('src/lib/local-music/catalog.mjs');
const cachePolicy = await load('src/lib/local-music/cache-policy.mjs');
const offlineMix = await load('src/lib/local-music/offline-mix.mjs');
const storageSettings = await load('src/lib/local-music/storage-settings.mjs');

test('adaptive profiles match the plan table', () => {
  assert.deepEqual(adaptive.BUFFER_PROFILES.excellent, { startupMs: 750, recoveryMs: 3000, forwardMs: 60000 });
  assert.deepEqual(adaptive.BUFFER_PROFILES.good, { startupMs: 1500, recoveryMs: 5000, forwardMs: 60000 });
  assert.deepEqual(adaptive.BUFFER_PROFILES.average, { startupMs: 3000, recoveryMs: 10000, forwardMs: 90000 });
  assert.deepEqual(adaptive.BUFFER_PROFILES.poor, { startupMs: 6000, recoveryMs: 15000, forwardMs: 120000 });
  assert.deepEqual(adaptive.BUFFER_PROFILES.unstable, { startupMs: 10000, recoveryMs: 25000, forwardMs: 120000 });
});

test('classification uses bitrate ratio and interruptions demote', () => {
  assert.equal(adaptive.classifyConnection({ speedBps: 10_000_000 / 8, bitrateBps: 320_000 }), 'excellent');
  assert.equal(adaptive.classifyConnection({ speedBps: 320_000 / 8, bitrateBps: 320_000 }), 'poor');
  assert.equal(adaptive.classifyConnection({ speedBps: 10_000_000 / 8, bitrateBps: 320_000, interruptions: 1 }), 'good');
  assert.equal(adaptive.classifyConnection({ speedBps: 10_000_000 / 8, online: false }), 'unstable');
});

test('hysteresis downgrades immediately and upgrades only after a streak', () => {
  const c = new adaptive.AdaptiveBufferController();
  c.update({ speedBps: 10_000_000 / 8, bitrateBps: 320_000 }, 0);
  assert.equal(c.current(), 'good');
  c.update({ speedBps: 10_000_000 / 8, bitrateBps: 320_000 }, 2000);
  assert.equal(c.current(), 'excellent');
  c.update({ speedBps: 1, bitrateBps: 320_000, interruptions: 3 }, 3000);
  assert.equal(c.current(), 'unstable');
});

test('targets cap at the remaining track and scale with playback rate', () => {
  const good = { adaptiveBuffering: true };
  assert.equal(adaptive.bufferTargets({ quality: 'good', settings: good, remainingMs: 200_000 }).requiredMs, 1500);
  assert.equal(adaptive.bufferTargets({ quality: 'good', settings: good, remainingMs: 800 }).requiredMs, 800);
  assert.equal(adaptive.bufferTargets({ quality: 'good', settings: good, remainingMs: 200_000, playbackRate: 2 }).requiredMs, 3000);
  assert.equal(adaptive.bufferTargets({ quality: 'good', settings: good, remainingMs: 200_000, mode: 'recovery' }).requiredMs, 5000);
  assert.equal(adaptive.bufferTargets({ quality: 'excellent', settings: { adaptiveBuffering: false }, remainingMs: 200_000 }).requiredMs, 5000);
});

test('preloading is allowed when the remainder is fully buffered', () => {
  assert.equal(adaptive.canPreloadNext(12_000, 12_000, 30_000), true);
  assert.equal(adaptive.canPreloadNext(5_000, 120_000, 30_000), false);
  assert.equal(adaptive.canStartPlayback(800, 800, 1500), true);
});

test('scheduler dedupes by key, promotes priority and cancels obsolete work', async () => {
  const s = new scheduler.PreparationScheduler(1);
  let runs = 0;
  const task = priority => ({ key: 'b', priority, run: async () => { runs++; return 'stream-b'; } });
  const first = s.enqueue(task('high'));
  const second = s.enqueue(task('critical'));
  assert.equal(first, second);
  assert.equal(s.status('b').priority, 'critical');
  assert.equal(await first, 'stream-b');
  assert.equal(runs, 1);
  let aborted = false;
  const slow = s.enqueue({ key: 'c', priority: 'high', run: signal => new Promise((_res, rej) => signal.addEventListener('abort', () => { aborted = true; rej(new Error('x')); })) });
  await new Promise(r => setImmediate(r)); // let the queued task start
  s.cancelObsolete(['b']);
  await assert.rejects(slow);
  assert.equal(aborted, true);
});

test('scheduler gates speculative work by context', () => {
  assert.equal(scheduler.priorityAllowed('background', { playbackHealthy: true, metered: true, reduceMobileData: true }), false);
  assert.equal(scheduler.priorityAllowed('background', { playbackHealthy: true, batterySaver: true, batterySaverAware: true }), false);
  assert.equal(scheduler.priorityAllowed('high', { playbackRecovering: true }), false);
  assert.equal(scheduler.priorityAllowed('critical', { playbackRecovering: true, online: true }), true);
  assert.equal(scheduler.priorityAllowed('low', { playbackHealthy: true }), true);
  assert.equal(scheduler.priorityAllowed('low', { online: false }), false);
});

test('source selection order and online fallback', () => {
  const all = { localRef: 'file.mp3', offlineRef: 'dl', cacheRef: 'cache', preparedRef: 'prep' };
  assert.deepEqual(sources.selectPlaybackSources(all).map(s => s.kind), ['local', 'offline', 'cache', 'prepared', 'online']);
  assert.deepEqual(sources.selectPlaybackSources({}, { onlineRef: 'net' }), [{ kind: 'online', ref: 'net' }]);
  assert.deepEqual(sources.firstAvailableSource({ preparedRef: 'prep' }, { preferLocal: false }), { kind: 'prepared', ref: 'prep' });
  assert.equal(sources.firstAvailableSource({ localRef: 'x', onlineAvailable: false }).kind, 'local');
});

test('metrics snapshot contains labels and timings only', () => {
  const m = new metrics.PlaybackMetrics();
  m.preparationStarted(1000);
  m.preparationFinished('prepared', 'opus · 160 kbps', 1400);
  m.loadStarted(1500);
  m.firstAudio(1700);
  m.setBuffered(42.26);
  const snap = m.snapshot();
  assert.equal(snap.source, 'prepared');
  assert.equal(snap.format, 'opus · 160 kbps');
  assert.equal(snap.prepareMs, 400);
  assert.equal(snap.timeToFirstAudioMs, 200);
  assert.equal(snap.bufferedSec, 42.3);
  assert.equal(snap.cacheEffectiveness, 1);
  assert.equal(Object.keys(snap).some(k => /url|token|secret/i.test(k)), false);
});

test('matching weights title/artist/duration/version', () => {
  const local = { id: 'x', path: 'x', title: 'Blue Monday', artist: 'New Order', durationSec: 260 };
  const exact = matching.scoreMatch(local, { title: 'New Order - Blue Monday (Official Audio)', artist: 'New Order', durationSec: 261 });
  assert.ok(exact.confidence >= 90, JSON.stringify(exact));
  assert.equal(exact.decision, 'auto');
  const live = matching.scoreMatch(local, { title: 'Blue Monday (Live)', artist: 'New Order', durationSec: 261 });
  assert.equal(live.decision, 'none');
  const wrongSong = matching.scoreMatch(local, { title: 'Blue Monday', artist: 'Someone Else', durationSec: 95 });
  assert.equal(wrongSong.decision, 'none');
});

test('catalog diff detects added/changed/removed and duplicates', () => {
  const prev = [
    { id: '1', path: '/m/a.mp3', title: 'A', artist: 'X', sizeBytes: 10, mtimeMs: 1 },
    { id: '2', path: '/m/b.mp3', title: 'B', artist: 'Y', sizeBytes: 10, mtimeMs: 1 },
  ];
  const next = [
    { id: '1', path: '/m/a.mp3', title: 'A', artist: 'X', sizeBytes: 11, mtimeMs: 2 },
    { id: '3', path: '/m/c.mp3', title: 'C', artist: 'Z', sizeBytes: 10, mtimeMs: 1 },
  ];
  const diff = catalogLogic.diffCatalog(prev, next);
  assert.equal(diff.changed.length, 1);
  assert.equal(diff.added.length, 1);
  assert.equal(diff.removed.length, 1);
  const dupes = catalogLogic.findDuplicates([
    { id: '1', path: '/a.mp3', title: 'Song', artist: 'Artist', durationSec: 200 },
    { id: '2', path: '/b.flac', title: 'Song', artist: 'Artist', durationSec: 201 },
    { id: '3', path: '/c.mp3', title: 'Song', artist: 'Artist', durationSec: 320 },
  ]);
  assert.equal(dupes.length, 1);
  assert.equal(dupes[0].length, 2);
  assert.equal(catalogLogic.isSupportedAudioFile('x.OPUS'), true);
  assert.equal(catalogLogic.isSupportedAudioFile('x.mp4'), false);
  assert.deepEqual(catalogLogic.parseFilenameMetadata('Artist - Title.mp3'), { title: 'Title', artist: 'Artist' });
});

test('cache policy protects manual downloads and evicts lowest retention first', () => {
  const entries = [
    { id: 'manual', sizeBytes: 100, manual: true },
    { id: 'loved', sizeBytes: 100, automatic: true, stats: { plays: 50, liked: true, lastPlayedAt: Date.now() } },
    { id: 'stale', sizeBytes: 100, automatic: true, stats: { plays: 1, skips: 9, lastPlayedAt: Date.now() - 200 * 86400000 } },
  ];
  const plan = cachePolicy.planEvictions(entries, {
    cacheLimitBytes: 150, minFreeBytes: 0, autoCleanup: true, protectManualDownloads: true,
  });
  assert.deepEqual(plan.evictIds, ['stale']);
  assert.ok(cachePolicy.retentionScore({ plays: 20, liked: true }) > cachePolicy.retentionScore({ skips: 5 }));
  assert.equal(cachePolicy.autoCacheEligibility(
    { sourceAuthorized: false, onWifi: true }, storageSettings.DEFAULT_STORAGE_SETTINGS).eligible, false);
  assert.equal(cachePolicy.autoCacheEligibility(
    { sourceAuthorized: true, onWifi: false }, storageSettings.DEFAULT_STORAGE_SETTINGS).eligible, false);
  assert.equal(cachePolicy.autoCacheEligibility(
    { sourceAuthorized: true, onWifi: true, freeBytes: storageSettings.GB, sizeBytes: 10, cacheUsedBytes: 0 },
    storageSettings.DEFAULT_STORAGE_SETTINGS).eligible, false); // below 2 GB free floor
  assert.equal(cachePolicy.autoCacheEligibility(
    { sourceAuthorized: true, onWifi: true, freeBytes: 10 * storageSettings.GB, sizeBytes: 10, cacheUsedBytes: 0 },
    storageSettings.DEFAULT_STORAGE_SETTINGS).eligible, true);
});

test('offline mix only includes available recordings, best first', () => {
  const mix = offlineMix.buildOfflineMix([
    { id: 'online-only', available: false, stats: { plays: 99, liked: true } },
    { id: 'fav', available: true, stats: { plays: 30, liked: true, lastPlayedAt: 5000 } },
    { id: 'rare', available: true, stats: { plays: 1, lastPlayedAt: 1000 } },
  ], 30, 100000);
  assert.deepEqual(mix, ['fav', 'rare']);
});
