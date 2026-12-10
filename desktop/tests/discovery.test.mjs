import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

// discovery.ts only imports types, so it loads standalone.
const discoverySource = stripTypeScriptTypes(fs.readFileSync('src/lib/discovery.ts', 'utf8'));
const discovery = await import('data:text/javascript;base64,' + Buffer.from(discoverySource).toString('base64'));

// sync-merge.ts imports storage.ts at runtime; inline that helper's source shape by
// loading storage first is not possible via data URLs with relative imports, so we
// evaluate sync-merge with a shimmed withPlaylistIds.
const formatSource = stripTypeScriptTypes(fs.readFileSync('src/lib/format.ts', 'utf8'));
globalThis.__spotFormat = await import('data:text/javascript;base64,' + Buffer.from(formatSource).toString('base64'));
let storageSource = stripTypeScriptTypes(fs.readFileSync('src/lib/storage.ts', 'utf8'));
storageSource = storageSource.replace(
  /import\s*\{ uuid \}\s*from\s*['"]\.\/format['"];?/,
  'const { uuid } = globalThis.__spotFormat;',
);
const storageModule = await import('data:text/javascript;base64,' + Buffer.from(storageSource).toString('base64'));
let mergeSource = stripTypeScriptTypes(fs.readFileSync('src/lib/sync-merge.ts', 'utf8'));
mergeSource = mergeSource.replace(
  /import\s*\{ withPlaylistIds \}\s*from\s*['"]\.\/storage['"];?/,
  `const { withPlaylistIds } = globalThis.__spotStorage;`,
).replace(/import type[^\n]*\n/g, '');
globalThis.__spotStorage = storageModule;
const merge = await import('data:text/javascript;base64,' + Buffer.from(mergeSource).toString('base64'));

const video = (id, extra = {}) => ({
  id, title: 'Song ' + id, author_name: 'Artist ' + id,
  thumbnail_url: 'https://i.ytimg.com/vi/' + id + '/mqdefault.jpg', ...extra,
});
const ids = (...values) => values.map((value) => String(value).padStart(11, 'a'));

test('weighted shuffle puts heavy weights first on average and stays a permutation', () => {
  const items = ['light', 'heavy', 'mid'];
  const weight = (item) => ({ light: 0.1, heavy: 10, mid: 1 })[item];
  let heavyFirst = 0;
  for (let seed = 1; seed <= 300; seed++) {
    const out = discovery.weightedShuffle(items, weight, discovery.seededRng(seed));
    assert.deepEqual([...out].sort(), [...items].sort());
    if (out[0] === 'heavy') heavyFirst++;
  }
  assert.ok(heavyFirst > 240, `heavy first in ${heavyFirst}/300 runs`);
});

test('seeded rng is deterministic and day seed changes per day', () => {
  const a = discovery.seededRng(42);
  const b = discovery.seededRng(42);
  assert.deepEqual([a(), a(), a()], [b(), b(), b()]);
  assert.equal(discovery.daySeed(new Date(2026, 0, 2)), 20260102);
});

test('skip and counted-play thresholds', () => {
  assert.equal(discovery.isCountedPlay(30, 200), true);
  assert.equal(discovery.isCountedPlay(29, 200), false);
  assert.equal(discovery.isCountedPlay(20, 40), true); // half of a short track
  assert.equal(discovery.isSkip(10, 200), true);
  assert.equal(discovery.isSkip(1, 200), false); // accidental tap, not a skip signal
  assert.equal(discovery.isSkip(45, 200), false); // counted as a play
  assert.equal(discovery.isSkip(10, 0), false); // unknown duration
});

test('daily mix excludes repeat skips and blocked items, is stable for a day, and respects the limit', () => {
  const [a, b, c, d, e, f] = ids('a', 'b', 'c', 'd', 'e', 'f');
  const videos = [a, b, c, d, e, f].map((id) => video(id));
  const signals = {
    likes: [a],
    playCounts: new Map([[b, 20]]),
    skips: { [c]: 5, [d]: 1 },
  };
  const mix = discovery.buildDailyMix(videos, signals, { seed: 20260102, limit: 3 });
  assert.equal(mix.length, 3);
  assert.ok(!mix.some((item) => item.id === c), 'repeat-skipped song excluded');
  const again = discovery.buildDailyMix(videos, signals, { seed: 20260102, limit: 3 });
  assert.deepEqual(mix.map((item) => item.id), again.map((item) => item.id), 'same day, same mix');
  const filtered = discovery.buildDailyMix(videos, signals, {
    seed: 1, limit: 25, allowed: (item) => item.id !== b,
  });
  assert.ok(!filtered.some((item) => item.id === b), 'blocked filter applies');
  assert.ok(filtered.some((item) => item.id === d), 'single skip only sinks, never excludes');
});

test('taste weight rises with likes/plays and sinks with skips', () => {
  const [liked, played, skipped, plain] = ids('l', 'p', 's', 'n');
  const signals = { likes: [liked], playCounts: { [played]: 4 }, skips: { [skipped]: 2 } };
  assert.ok(discovery.tasteWeight(video(liked), signals) > discovery.tasteWeight(video(plain), signals));
  assert.ok(discovery.tasteWeight(video(played), signals) > discovery.tasteWeight(video(plain), signals));
  assert.ok(discovery.tasteWeight(video(skipped), signals) < discovery.tasteWeight(video(plain), signals));
});

test('share playlist round-trips unicode titles and rejects garbage', () => {
  const [a, b] = ids('a', 'b');
  const videos = [
    video(a, { title: 'Björk — Jóga (live) «東京»', duration: 312, channel_url: 'https://www.youtube.com/@bjork' }),
    video(b),
  ];
  const encoded = discovery.encodeSharePlaylist('My “mix” 🎧', videos);
  assert.match(encoded, /^[A-Za-z0-9_-]+$/);
  const decoded = discovery.decodeSharePlaylist(encoded);
  assert.equal(decoded.name, 'My “mix” 🎧');
  assert.equal(decoded.videos.length, 2);
  assert.equal(decoded.videos[0].title, 'Björk — Jóga (live) «東京»');
  assert.equal(decoded.videos[0].duration, 312);
  assert.equal(decoded.videos[0].channel_url, 'https://www.youtube.com/@bjork');
  assert.equal(discovery.decodeSharePlaylist('not-base64!!!'), null);
  assert.equal(discovery.decodeSharePlaylist('eyJuIjoieCIsInYiOltdfQ'), null); // {"n":"x","v":[]}
  assert.equal(discovery.trackShareUrl(video(a)), 'https://www.youtube.com/watch?v=' + a);
});

test('followed artist toggle adds and removes by channel key', () => {
  const artist = { key: 'https://www.youtube.com/@a', name: 'A', channel_url: 'https://www.youtube.com/@a', followedAt: 1 };
  const added = discovery.toggleFollowedArtist([], artist);
  assert.equal(added.length, 1);
  assert.equal(discovery.toggleFollowedArtist(added, artist).length, 0);
  assert.equal(discovery.channelKeyOf({ channel_url: 'https://www.youtube.com/@a?x=1' }), 'https://www.youtube.com/@a');
});

test('sync merge unions likes/history/recent instead of overwriting', () => {
  const [a, b, c] = ids('a', 'b', 'c');
  const merged = merge.mergeSyncState(
    { likes: [a], history: [a, b], recent: [video(a)], playlists: [], resume: null },
    { likes: [b], history: [b, c], recent: [video(b), video(a)], playlists: [], resume: { id: b, title: 't', author_name: '', thumbnail_url: '', time: 5, at: 10 } },
  );
  assert.deepEqual(merged.likes, [a, b]);
  assert.deepEqual(merged.history, [a, b, c]);
  assert.deepEqual(merged.recent.map((item) => item.id), [a, b]);
  assert.equal(merged.resume.id, b);
});

test('sync merge keeps the newer resume position and union-merges playlists by id', () => {
  const [a, b, c] = ids('a', 'b', 'c');
  const localResume = { id: a, title: 't', author_name: '', thumbnail_url: '', time: 1, at: 100 };
  const remoteResume = { id: b, title: 't', author_name: '', thumbnail_url: '', time: 1, at: 50 };
  const merged = merge.mergeSyncState(
    {
      likes: [], history: [], recent: [], resume: localResume,
      playlists: [
        { id: 'pl1', name: 'Local name', ids: [a, b], updatedAt: 10 },
        { id: 'pl-local', name: 'Only local', ids: [a] },
      ],
    },
    {
      likes: [], history: [], recent: [], resume: remoteResume,
      playlists: [
        { id: 'pl1', name: 'Remote name', ids: [b, c], updatedAt: 20 },
        { id: 'pl-remote', name: 'Only remote', ids: [c] },
      ],
    },
  );
  assert.equal(merged.resume.id, a, 'most recent listen wins');
  assert.deepEqual(merged.playlists.map((item) => item.id), ['pl1', 'pl-local', 'pl-remote']);
  const shared = merged.playlists[0];
  assert.equal(shared.name, 'Remote name', 'newer updatedAt wins the name');
  assert.deepEqual(shared.ids, [a, b, c], 'track lists union in local order');
  assert.equal(shared.entries.length, 3, 'entries rebuilt for the merged ids');
  assert.equal(shared.updatedAt, 20);
});
