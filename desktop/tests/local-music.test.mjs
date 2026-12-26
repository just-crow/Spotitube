import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalMusic, parseProbeOutput } from '../local-music.mjs';
import { SmartCache } from '../smart-cache.mjs';
import { Catalog } from '../catalog.mjs';
import { createMediaServer } from '../media-server.mjs';

test('ffmpeg probe output parses duration and tags', () => {
  const parsed = parseProbeOutput('  Duration: 00:03:21.45, start: 0, bitrate: 320 kb/s\n    title           : Blue Monday\n    artist          : New Order\n    album           : Power, Corruption & Lies');
  assert.equal(parsed.durationSec, 201);
  assert.equal(parsed.title, 'Blue Monday');
  assert.equal(parsed.artist, 'New Order');
});

test('scan indexes supported files, stays incremental and resolves matches', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spotitube-local-'));
  const music = path.join(dir, 'music');
  fs.mkdirSync(path.join(music, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(music, 'Artist - Song.mp3'), 'fake-audio');
  fs.writeFileSync(path.join(music, 'sub', 'other.flac'), 'fake-audio-2');
  fs.writeFileSync(path.join(music, 'notes.txt'), 'ignore me');
  let probes = 0;
  const catalog = new LocalMusic(path.join(dir, 'index.json'), {
    probe: async () => { probes++; return { durationSec: 187, title: 'Probed Title', artist: 'Probed Artist', album: '', bitrateKbps: 320 }; },
  });
  catalog.addFolders([music]);
  const first = await catalog.scan();
  assert.equal(first.total, 2);
  assert.equal(probes, 2);
  const recs = catalog.snapshot().recordings;
  assert.equal(recs.length, 2);
  const rec = recs.find(r => r.path.endsWith('.mp3'));
  const flac = recs.find(r => r.path.endsWith('.flac'));
  assert.ok(rec && flac);
  assert.equal(rec.format, '.mp3');
  assert.equal(flac.format, '.flac');
  assert.equal(catalog.fileFor(rec.id), rec.path);
  catalog.setMatch(rec.id, 'aaaaaaaaaaa');
  assert.equal(catalog.fileFor('aaaaaaaaaaa'), rec.path);
  const probesBefore = probes;
  const second = await catalog.scan();
  assert.deepEqual([second.added, second.changed, second.removed], [0, 0, 0]);
  assert.equal(probes, probesBefore, 'unchanged files are not re-probed');
  // Deleted file disappears from the catalog.
  fs.rmSync(rec.path);
  await catalog.scan();
  assert.equal(catalog.fileFor('aaaaaaaaaaa'), null);
  catalog.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('smart cache copies once, evicts lowest score first, and clears', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spotitube-cache-'));
  const source = path.join(dir, 'song.mp3');
  fs.writeFileSync(source, 'audio-bytes');
  const cache = new SmartCache(path.join(dir, 'cache'));
  await cache.register('aaaaaaaaaaa', source, 1);
  await cache.register('aaaaaaaaaaa', source, 9); // duplicate prevented
  assert.equal(cache.list().length, 1);
  await cache.register('bbbbbbbbbbb', source, 10);
  const evicted = cache.enforce({ limitBytes: 15, minFreeBytes: 0, freeBytes: null });
  assert.deepEqual(evicted, ['aaaaaaaaaaa']);
  assert.equal(cache.fileFor('aaaaaaaaaaa'), null);
  cache.clear();
  assert.deepEqual(cache.list(), []);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('media server serves the source selected by the playback resolver', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spotitube-media-'));
  const localFile = path.join(dir, 'local.mp3');
  const offlineFile = path.join(dir, 'offline.mp3');
  const cacheFile = path.join(dir, 'cache.mp3');
  fs.writeFileSync(localFile, 'LOCAL');
  fs.writeFileSync(offlineFile, 'OFFLINE');
  fs.writeFileSync(cacheFile, 'CACHE');
  const id = 'aaaaaaaaaaa';
  const downloads = { local: target => target === id ? offlineFile : null, mime: () => 'audio/mpeg' };
  const localMusic = {
    localFileFor: target => target === id ? localFile : null,
    cacheFileFor: target => target === id ? cacheFile : null,
    fileFor: target => target === id ? localFile : null,
    mimeFor: () => 'audio/mpeg',
  };
  const server = await createMediaServer(
    { resolve: async () => { throw new Error('online resolve must not run'); } },
    downloads,
    async () => { throw new Error('online fetch must not run'); },
    localMusic,
  );
  try {
    for (const [source, expected] of [['local', 'LOCAL'], ['offline', 'OFFLINE'], ['cache', 'CACHE']]) {
      const response = await fetch(server.url(id) + '?v=' + source);
      assert.equal(response.status, 200, source);
      assert.equal(await response.text(), expected, source);
    }
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('concurrent resolves share one extraction; aborting one waiter keeps the other', async () => {
  let extractions = 0;
  const catalog = new Catalog('', {
    activationDelayMs: 0,
    fetcher: async () => new Response('audio', { status: 206, headers: { 'Content-Type': 'audio/webm' } }),
  });
  catalog.run = async () => { extractions++; await new Promise(r => setTimeout(r, 30)); return { url: 'https://test.googlevideo.com/audio', acodec: 'opus', abr: 128, http_headers: {} }; };
  const c1 = new AbortController();
  const first = catalog.resolve('aaaaaaaaaaa', false, c1.signal);
  const second = catalog.resolve('aaaaaaaaaaa');
  c1.abort();
  await assert.rejects(first, { name: 'AbortError' });
  const stream = await second;
  assert.equal(extractions, 1);
  assert.ok(stream.prepareMs >= 30);
  assert.ok('extractMs' in stream && 'activationMs' in stream);
  catalog.close();
});
