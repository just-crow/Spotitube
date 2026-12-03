import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spotifyPlaylistId, readSpotifyPlaylist, matchSpotifyPlaylist } from '../../src/lib/spotify.ts';

const id = '37i9dQZF1DXcBWIGoYBM5M';
test('Spotify playlist links and embeds must identify the same playlist', () => {
  assert.equal(spotifyPlaylistId('https://open.spotify.com/intl-pl/playlist/' + id + '?si=abc'), id);
  assert.equal(spotifyPlaylistId('spotify:playlist:' + id), id);
  assert.equal(spotifyPlaylistId('https://open.spotify.com.example/playlist/' + id), undefined);
  const entity = { uri: 'spotify:playlist:' + id, title: 'Road trip', trackList: [
    { entityType: 'track', title: 'Track', subtitle: 'Artist', duration: 180000 },
    { entityType: 'episode', title: 'Podcast', subtitle: 'Host' },
  ] };
  const data = { props: { pageProps: { state: { data: { entity } } } } };
  const html = '<script id="__NEXT_DATA__" type="application/json">' + JSON.stringify(data) + '</script>';
  assert.deepEqual(readSpotifyPlaylist(html, id), { name: 'Road trip', tracks: [{ title: 'Track', artist: 'Artist', duration: 180 }], exposed: 2 });
  assert.throws(() => readSpotifyPlaylist(html, 'aaaaaaaaaaaaaaaaaaaaaa'));
});

test('keeps repeated songs in source order, rejects weak matches, and reports search failures', async () => {
  const song = { title: 'Café', artist: 'Artist', duration: 180 };
  const tracks = [song, { ...song, title: 'Missing' }, song, { ...song, title: 'Failed' }];
  let calls = 0;
  const result = await matchSpotifyPlaylist(tracks, async query => {
    calls++;
    if (query.startsWith('Failed')) throw Error();
    if (query.startsWith('Missing')) return [{ id: 'x', title: 'Missing', author_name: 'Someone else', duration: 180 }];
    return [{ id: 'bad', title: 'Artist - Cafe', author_name: 'Artist', duration: 350 },
      { id: 'good', title: 'Artist - Cafe (Official Music Video)', author_name: 'Artist - Topic', duration: 182 }];
  }, () => {});
  assert.deepEqual(result.videos.map(video => video.id), ['good', 'good']);
  assert.deepEqual(result.missed, ['Missing — Artist', 'Failed — Artist']);
  assert.equal(result.failures, 1);
  assert.equal(calls, 3);
});
