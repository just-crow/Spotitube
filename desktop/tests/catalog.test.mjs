import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Catalog } from '../catalog.mjs';

const sample = { url: 'https://test.googlevideo.com/audio', acodec: 'opus', abr: 135, http_headers: {} };
test('waits for stream readiness and reuses the verified address without extracting again', async () => {
  let extractions = 0, probes = 0, probeAt = 0;
  const start = Date.now();
  const catalog = new Catalog('', { activationDelayMs: 25, fetcher: async (_url, init) => {
    probes++; probeAt = Date.now(); assert.equal(init.headers.Range, 'bytes=0-1023');
    return new Response('audio', { status: 206, headers: { 'Content-Type': 'audio/webm' } });
  } });
  catalog.run = async () => { extractions++; return sample; };
  const first = await catalog.resolve('aaaaaaaaaaa');
  assert.ok(probeAt - start >= 20);
  assert.equal(await catalog.resolve('aaaaaaaaaaa'), first);
  assert.equal(extractions, 1); assert.equal(probes, 1);
});
test('canceling obsolete preparation prevents probe and cache writes', async () => {
  let probes = 0;
  const catalog = new Catalog('', { activationDelayMs: 100, fetcher: async () => { probes++; return new Response(); } });
  catalog.run = async () => sample;
  const controller = new AbortController();
  const result = catalog.resolve('aaaaaaaaaaa', false, controller.signal);
  controller.abort(); await assert.rejects(result, { name: 'AbortError' });
  assert.equal(probes, 0); assert.equal(catalog.streams.size, 0);
});
test('rejected streams never enter the successful-address cache', async () => {
  const catalog = new Catalog('', { activationDelayMs: 0, fetcher: async () => new Response('', { status: 404 }) });
  catalog.run = async () => sample;
  await assert.rejects(catalog.resolve('aaaaaaaaaaa'), /rejected.*404/);
  assert.equal(catalog.streams.size, 0);
});

test('a 403 during activation is retried until the stream answers', async () => {
  let probes = 0;
  const catalog = new Catalog('', { activationDelayMs: 5, fetcher: async () => {
    probes++;
    return probes < 3 ? new Response('', { status: 403 }) : new Response('audio', { status: 206, headers: { 'Content-Type': 'audio/webm' } });
  } });
  catalog.run = async () => sample;
  const stream = await catalog.resolve('aaaaaaaaaaa');
  assert.equal(probes, 3);
  assert.ok(stream.until > Date.now() + 4 * 60 * 60 * 1000, 'no expire in URL falls back to a long cache');
});

test('cache lifetime follows the URL expiry instead of five minutes', async () => {
  const expire = Math.floor(Date.now() / 1000) + 6 * 3600;
  const catalog = new Catalog('', { activationDelayMs: 0, fetcher: async () => new Response('audio', { status: 206, headers: { 'Content-Type': 'audio/webm' } }) });
  catalog.run = async () => ({ ...sample, url: 'https://test.googlevideo.com/audio?expire=' + expire });
  const stream = await catalog.resolve('aaaaaaaaaaa');
  assert.ok(stream.until > Date.now() + 5 * 3600 * 1000 - 60000, 'expires about five hours out, not five minutes');
  assert.ok(stream.until < expire * 1000, 'kept a safety margin inside the URL expiry');
});

test('resolved streams survive a restart through the disk cache', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'spotitube-cache-'));
  const cachePath = path.join(directory, 'streams.json');
  const first = new Catalog('', { activationDelayMs: 0, cachePath, fetcher: async () => new Response('audio', { status: 206, headers: { 'Content-Type': 'audio/webm' } }) });
  first.run = async () => ({ ...sample, url: 'https://test.googlevideo.com/audio?expire=' + (Math.floor(Date.now() / 1000) + 7200) });
  await first.resolve('bbbbbbbbbbb');
  await new Promise(resolve => setTimeout(resolve, 900));

  const second = new Catalog('', { activationDelayMs: 0, cachePath, fetcher: async () => { throw new Error('cache hit must not probe'); } });
  second.run = async () => { throw new Error('cache hit must not extract'); };
  const stream = await second.resolve('bbbbbbbbbbb');
  assert.equal(stream.url.includes('bbbbbbbbbbb') || stream.url.includes('expire'), true);
  assert.ok(stream.until > Date.now());
  fs.rmSync(directory, { recursive: true, force: true });
});
