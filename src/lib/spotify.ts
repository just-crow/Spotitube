import type { Video } from '../types';

type SpotifyTrack = { title: string; artist: string; duration: number };

export function spotifyPlaylistId(input: string): string | undefined {
  const uri = /^spotify:playlist:([A-Za-z0-9]{22})$/.exec(input.trim());
  if (uri) return uri[1];
  try {
    const url = new URL(input.trim());
    if (url.origin !== 'https://open.spotify.com') return;
    return /^\/(?:intl-[a-z-]+\/|embed\/)?playlist\/([A-Za-z0-9]{22})\/?$/i.exec(url.pathname)?.[1];
  } catch { return undefined; }
}

export function readSpotifyPlaylist(html: string, id: string) {
  const data = /<script\b[^>]*\bid="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i.exec(html)?.[1];
  const entity = data && JSON.parse(data).props?.pageProps?.state?.data?.entity;
  if (entity?.uri !== 'spotify:playlist:' + id || !Array.isArray(entity.trackList)) {
    throw new Error('Spotify did not expose this playlist. Make it public and copy its playlist link again.');
  }
  const tracks: SpotifyTrack[] = [];
  for (const row of entity.trackList) {
    if (row?.entityType !== 'track' || typeof row.title !== 'string' || typeof row.subtitle !== 'string' || !row.title.trim() || !row.subtitle.trim()) continue;
    tracks.push({ title: row.title, artist: row.subtitle, duration: Number(row.duration) / 1000 || 0 });
  }
  return { name: String(entity.title || entity.name || 'Spotify playlist'), tracks, exposed: entity.trackList.length };
}

function normalize(text: string) {
  return text.replace(/[([]\s*(?:(?:feat\.?|ft\.?)\s+|from\s+)[^\])]*[\])]/gi, ' ')
    .normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/\b(?:official (?:music )?video|official audio|lyrics? video|lyrics|visualizer|hd|4k)\b/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

export function matchSpotifyTrack(track: SpotifyTrack, videos: Video[]): Video | undefined {
  const title = normalize(track.title);
  const artist = normalize(track.artist.split(/,\s+|\s+(?:feat\.?|ft\.?)\s+/i)[0]);
  const allArtists = normalize(track.artist);
  if (!title || !artist) return;
  let best: Video | undefined;
  let bestScore = -Infinity;
  for (const video of videos) {
    const candidate = normalize(video.title);
    const author = normalize(video.author_name || '').replace(/\s+(topic|vevo)$/, '');
    const durationDifference = video.duration && track.duration ? Math.abs(track.duration - video.duration) : undefined;
    if (durationDifference !== undefined && durationDifference > Math.max(18, track.duration * 0.10)) continue;
    const exact = candidate === title || [artist, allArtists].some(credit =>
      candidate === credit + ' ' + title || candidate === title + ' ' + credit);
    const sameArtist = author === artist || author === artist + 'vevo';
    if (!exact || (!sameArtist && candidate === title)) continue;
    const score = (sameArtist ? 30 : 0) - (durationDifference ?? 15);
    if (score > bestScore) { best = video; bestScore = score; }
  }
  return best;
}

export async function matchSpotifyPlaylist(tracks: SpotifyTrack[], search: (query: string) => Promise<Video[]>, progress: (done: number) => void) {
  const requests = new Map<string, Promise<Video[]>>();
  const matches: (Video | undefined)[] = [];
  const missed: string[] = [];
  let offset = 0, done = 0, failures = 0;
  await Promise.all(Array.from({ length: Math.min(tracks.length, 3) }, async () => {
    while (offset < tracks.length) {
      const index = offset++;
      const track = tracks[index];
      const query = (track.title + ' ' + track.artist.split(/,\s+/)[0]).slice(0, 120);
      if (!requests.has(query)) requests.set(query, search(query));
      try { matches[index] = matchSpotifyTrack(track, await requests.get(query)!); }
      catch { failures++; }
      progress(++done);
    }
  }));
  tracks.forEach((track, index) => { if (!matches[index]) missed.push(track.title + ' — ' + track.artist); });
  return { videos: matches.filter((video): video is Video => Boolean(video)), missed, failures };
}
