import type { Playlist, Video } from '../types';
import { read, scoped } from './storage';

/**
 * Spotitube Wrapped ledger.
 *
 * The existing `spotitube-listens` log is deliberately pruned to 30 days and
 * only records that a track qualified, not how long it played. Wrapped needs a
 * year of real listening, so this module keeps its own compact per-year ledger.
 *
 * Everything is local to the device, exactly like the listen log, and lives
 * under a single key so it survives app updates without touching any existing
 * storage, queue keys, playlist offsets or native bridge contracts.
 */

export const WRAPPED_KEY = 'spotitube-wrapped-v1';
const KEEP_YEARS = 3;
const KEEP_TRACKS = 700;
const FLUSH_MS = 5000;

export type WrappedTrack = {
  id: string;
  title: string;
  artist: string;
  thumb: string;
  duration?: number;
  channelUrl?: string;
  plays: number;
  seconds: number;
  first: number;
  last: number;
  months: number[];
};

export type WrappedArtist = {
  name: string;
  plays: number;
  seconds: number;
  months: number[];
  tracks: number;
  first: number;
  last: number;
  thumb?: string;
  channelUrl?: string;
};

export type WrappedYear = {
  year: number;
  seconds: number;
  plays: number;
  tracks: Record<string, WrappedTrack>;
  artists: Record<string, WrappedArtist>;
  months: number[];
  hours: number[];
  weekdays: number[];
  days: Record<string, number>;
  first?: { id: string; title: string; artist: string; thumb: string; at: number };
  last?: { id: string; title: string; artist: string; thumb: string; at: number };
  migrated?: boolean;
};

export type WrappedLedger = {
  version: 1;
  years: Record<string, WrappedYear>;
};

type PendingTrack = { video: Video; seconds: number; plays: number };
type Pending = {
  tracks: Map<string, PendingTrack>;
  startedAt: number;
};

let buffer: Pending | null = null;
let flushTimer: ReturnType<typeof setTimeout> | undefined;
let cached: WrappedLedger | null = null;
let cachedRaw = '';

const twelve = () => Array.from({ length: 12 }, () => 0);
const twentyFour = () => Array.from({ length: 24 }, () => 0);
const seven = () => Array.from({ length: 7 }, () => 0);

export function emptyYear(year = new Date().getFullYear()): WrappedYear {
  return {
    year,
    seconds: 0,
    plays: 0,
    tracks: {},
    artists: {},
    months: twelve(),
    hours: twentyFour(),
    weekdays: seven(),
    days: {},
  };
}

function dayKey(d: Date): string {
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

/**
 * Pull the last 30 days of the legacy listen log into the current year so the
 * very first Wrapped is not empty. Qualifying a listen proves at least 30s (or
 * half the track), so a conservative 60% of duration is used for the estimate.
 */
function migrateListens(ledger: WrappedLedger): boolean {
  const listens = read<{ video: Video; at: number }[]>('spotitube-listens', []);
  if (!Array.isArray(listens) || !listens.length) return false;
  const now = new Date().getFullYear();
  let changed = false;
  for (const row of listens) {
    if (!row?.video?.id || !Number.isFinite(row.at)) continue;
    const at = new Date(row.at);
    if (at.getFullYear() !== now) continue;
    const year = ensureYear(ledger, now);
    const track = ensureTrack(year, row.video);
    const estimate = Math.min(row.video.duration || 180, Math.max(30, (row.video.duration || 180) * 0.6));
    year.plays += 1;
    year.seconds += estimate;
    track.plays += 1;
    track.seconds += estimate;
    track.first = Math.min(track.first || at.getTime(), at.getTime());
    track.last = Math.max(track.last, at.getTime());
    track.months[at.getMonth()] += estimate;
    const artist = ensureArtist(year, row.video.author_name || 'Unknown artist', row.video);
    artist.plays += 1;
    artist.seconds += estimate;
    artist.first = Math.min(artist.first || at.getTime(), at.getTime());
    artist.last = Math.max(artist.last, at.getTime());
    artist.months[at.getMonth()] += estimate;
    year.months[at.getMonth()] += estimate;
    year.hours[at.getHours()] += estimate;
    year.weekdays[at.getDay()] += estimate;
    const key = dayKey(at);
    year.days[key] = (year.days[key] || 0) + estimate;
    if (!year.first || at.getTime() < year.first.at) {
      year.first = { id: row.video.id, title: row.video.title, artist: row.video.author_name, thumb: row.video.thumbnail_url, at: at.getTime() };
    }
    if (!year.last || at.getTime() > year.last.at) {
      year.last = { id: row.video.id, title: row.video.title, artist: row.video.author_name, thumb: row.video.thumbnail_url, at: at.getTime() };
    }
    changed = true;
  }
  if (changed) ledger.years[String(now)].migrated = true;
  return changed;
}

function ensureYear(ledger: WrappedLedger, year: number): WrappedYear {
  const key = String(year);
  if (!ledger.years[key]) ledger.years[key] = emptyYear(year);
  const row = ledger.years[key];
  if (!Array.isArray(row.months) || row.months.length !== 12) row.months = twelve();
  if (!Array.isArray(row.hours) || row.hours.length !== 24) row.hours = twentyFour();
  if (!Array.isArray(row.weekdays) || row.weekdays.length !== 7) row.weekdays = seven();
  if (!row.tracks) row.tracks = {};
  if (!row.artists) row.artists = {};
  if (!row.days) row.days = {};
  return row;
}

function ensureTrack(year: WrappedYear, video: Video): WrappedTrack {
  let track = year.tracks[video.id];
  if (!track) {
    track = {
      id: video.id,
      title: video.title,
      artist: video.author_name,
      thumb: video.thumbnail_url,
      duration: video.duration,
      channelUrl: video.channel_url,
      plays: 0,
      seconds: 0,
      first: 0,
      last: 0,
      months: twelve(),
    };
    year.tracks[video.id] = track;
  }
  track.title = video.title || track.title;
  track.artist = video.author_name || track.artist;
  track.thumb = video.thumbnail_url || track.thumb;
  track.duration = video.duration ?? track.duration;
  return track;
}

function ensureArtist(year: WrappedYear, name: string, video?: Video): WrappedArtist {
  let artist = year.artists[name];
  if (!artist) {
    artist = {
      name,
      plays: 0,
      seconds: 0,
      months: twelve(),
      tracks: 0,
      first: 0,
      last: 0,
      thumb: video?.thumbnail_url,
      channelUrl: video?.channel_url,
    };
    year.artists[name] = artist;
  }
  if (video?.thumbnail_url) artist.thumb = artist.thumb || video.thumbnail_url;
  if (video?.channel_url) artist.channelUrl = artist.channelUrl || video.channel_url;
  return artist;
}

/** Read the ledger, running one-time migration and keeping only recent years. */
export function loadLedger(): WrappedLedger {
  const raw = (() => {
    try { return localStorage.getItem(scoped(WRAPPED_KEY)) || ''; } catch { return ''; }
  })();
  if (cached && raw === cachedRaw) return cached;
  let ledger: WrappedLedger;
  try {
    const parsed = JSON.parse(raw || 'null');
    ledger = parsed && parsed.version === 1 && parsed.years ? parsed : { version: 1, years: {} };
  } catch {
    ledger = { version: 1, years: {} };
  }
  const current = new Date().getFullYear();
  const hasCurrent = Boolean(ledger.years[String(current)]);
  if (!hasCurrent || Object.keys(ledger.years).length === 0) {
    if (!migrateListens(ledger)) migrateListens(ledger);
  }
  cached = ledger;
  cachedRaw = raw;
  return ledger;
}

function persist(ledger: WrappedLedger) {
  const years = Object.values(ledger.years).sort((a, b) => b.year - a.year).slice(0, KEEP_YEARS);
  const trimmed: WrappedLedger = { version: 1, years: {} };
  for (const year of years) {
    const tracks = Object.values(year.tracks).sort((a, b) => b.seconds - a.seconds).slice(0, KEEP_TRACKS);
    year.tracks = Object.fromEntries(tracks.map((track) => [track.id, track]));
    trimmed.years[String(year.year)] = year;
  }
  cached = trimmed;
  try {
    const value = JSON.stringify(trimmed);
    localStorage.setItem(scoped(WRAPPED_KEY), value);
    cachedRaw = value;
  } catch {
    // Storage full: keep playing, just skip persisting this batch.
  }
}

export function flushWrapped(): void {
  if (flushTimer !== undefined) {
    clearTimeout(flushTimer);
    flushTimer = undefined;
  }
  const pending = buffer;
  buffer = null;
  if (!pending) return;
  let seconds = 0;
  let plays = 0;
  for (const row of pending.tracks.values()) {
    seconds += row.seconds;
    plays += row.plays;
  }
  if (seconds <= 0 && plays <= 0) return;

  const ledger = loadLedger();
  const now = new Date();
  const year = ensureYear(ledger, now.getFullYear());
  for (const row of pending.tracks.values()) {
    const track = ensureTrack(year, row.video);
    track.seconds += row.seconds;
    track.plays += row.plays;
    track.first = track.first || pending.startedAt;
    track.last = Math.max(track.last, pending.startedAt);
    track.months[now.getMonth()] += row.seconds;
    const artist = ensureArtist(year, row.video.author_name || 'Unknown artist', row.video);
    artist.seconds += row.seconds;
    artist.plays += row.plays;
    artist.first = artist.first || pending.startedAt;
    artist.last = Math.max(artist.last, pending.startedAt);
    artist.months[now.getMonth()] += row.seconds;
  }
  const distinct = new Set(Array.from(pending.tracks.values(), (row) => row.video.author_name || 'Unknown artist'));
  year.seconds += seconds;
  year.plays += plays;
  year.months[now.getMonth()] += seconds;
  year.hours[now.getHours()] += seconds;
  year.weekdays[now.getDay()] += seconds;
  const key = dayKey(now);
  year.days[key] = (year.days[key] || 0) + seconds;
  for (const name of distinct) {
    const artist = year.artists[name];
    if (artist) artist.tracks = Object.values(year.tracks).filter((track) => track.artist === name).length;
  }
  persist(ledger);
}

function schedule() {
  if (flushTimer !== undefined) return;
  flushTimer = setTimeout(() => {
    flushTimer = undefined;
    flushWrapped();
  }, FLUSH_MS);
}

/** Real elapsed playback seconds, already filtered for seeks/pauses by the caller. */
export function trackListening(video: Video, seconds: number): void {
  if (!video?.id || !(seconds > 0) || seconds > 30) return;
  if (!buffer) buffer = { tracks: new Map(), startedAt: Date.now() };
  const row = buffer.tracks.get(video.id);
  if (row) row.seconds += seconds;
  else buffer.tracks.set(video.id, { video, seconds, plays: 0 });
  schedule();
}

/** A qualified play (30s or half the track). */
export function trackPlay(video: Video): void {
  if (!video?.id) return;
  if (!buffer) buffer = { tracks: new Map(), startedAt: Date.now() };
  const row = buffer.tracks.get(video.id);
  if (row) row.plays += 1;
  else buffer.tracks.set(video.id, { video, seconds: 0, plays: 1 });
  schedule();
}

/* ------------------------------------------------------------------ */
/* Derived view                                                        */
/* ------------------------------------------------------------------ */

export type SoundStatus = {
  key: string;
  name: string;
  tagline: string;
  body: string;
  accent: string;
  ink: string;
};

export type ListeningPlace = {
  key: string;
  name: string;
  body: string;
  gradient: string;
};

export type WrappedData = {
  year: number;
  hasData: boolean;
  seconds: number;
  minutes: number;
  days: number;
  plays: number;
  trackCount: number;
  artistCount: number;
  tracks: WrappedTrack[];
  artists: WrappedArtist[];
  playlists: { id: string; name: string; plays: number; seconds: number; tracks: number; ids: string[]; art: string[] }[];
  months: number[];
  hours: number[];
  weekdays: number[];
  daySeconds: Record<string, number>;
  first?: WrappedYear['first'];
  last?: WrappedYear['last'];
  biggestDay: { key: string; seconds: number } | null;
  biggestMonth: { index: number; seconds: number } | null;
  peakHour: number;
  peakWeekday: number;
  streak: number;
  repeatRate: number;
  discoveryRate: number;
  topShare: number;
  status: SoundStatus;
  place: ListeningPlace;
  book: { title: string; subtitle: string };
  totalArtistsAll: number;
};

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export const monthName = (index: number) => MONTH_NAMES[index] ?? '';
export const weekdayName = (index: number) => WEEKDAYS[index] ?? '';

function hourBucket(hour: number): { label: string; emoji: string } {
  if (hour <= 4) return { label: 'the small hours', emoji: '🌙' };
  if (hour <= 8) return { label: 'early morning', emoji: '🌅' };
  if (hour <= 12) return { label: 'late morning', emoji: '☀️' };
  if (hour <= 16) return { label: 'the afternoon', emoji: '🌤️' };
  if (hour <= 19) return { label: 'golden hour', emoji: '🌇' };
  if (hour <= 21) return { label: 'the evening', emoji: '🌆' };
  return { label: 'late at night', emoji: '✨' };
}

function pickStatus(data: Omit<WrappedData, 'status' | 'place' | 'book'>): SoundStatus {
  const { repeatRate, discoveryRate, topShare, artistCount, tracks } = data;
  const topTwo = data.artists.slice(0, 2);
  const twoShare = topTwo.reduce((sum, artist) => sum + artist.seconds, 0) / Math.max(1, data.seconds);
  const closeness = topTwo.length === 2 ? Math.min(topTwo[0].seconds, topTwo[1].seconds) / Math.max(1, topTwo[0].seconds) : 0;
  const loveTriangle = topTwo.length === 2 && twoShare >= 0.5 && closeness >= 0.55;
  const soulmate = topShare >= 0.42 && repeatRate >= 0.35;
  const open = artistCount >= 40 && topShare < 0.18;
  const longDistance = artistCount >= 12 && topShare >= 0.24 && twoShare < 0.5;
  const single = discoveryRate >= 0.6 && repeatRate < 0.3;
  const situationship = discoveryRate >= 0.42 && repeatRate < 0.45 && !single;

  if (soulmate) {
    return {
      key: 'soulmate',
      name: 'Soulmate',
      tagline: 'One artist, all year.',
      body: `${topTwo[0]?.name ?? 'One artist'} had you in a chokehold — ${Math.round(topShare * 100)}% of everything you played.`,
      accent: '#ff5c8a',
      ink: '#1b0710',
    };
  }
  if (loveTriangle) {
    return {
      key: 'love-triangle',
      name: 'Love Triangle',
      tagline: 'Two favourites, no closure.',
      body: `${topTwo[0].name} and ${topTwo[1].name} traded the top spot all year. You never picked a side.`,
      accent: '#c9a7ff',
      ink: '#150a24',
    };
  }
  if (open) {
    return {
      key: 'open',
      name: 'Open Relationship',
      tagline: 'Too much good music to commit.',
      body: `${artistCount} artists, no single obsession. Your library is a group chat, not a diary.`,
      accent: '#b8ff5c',
      ink: '#101a06',
    };
  }
  if (longDistance) {
    return {
      key: 'long-distance',
      name: 'Long Distance',
      tagline: 'Loyal, but always exploring.',
      body: `${topTwo[0]?.name ?? 'Your favourite'} stayed close while ${artistCount} artists kept things interesting.`,
      accent: '#8fd3ff',
      ink: '#06131c',
    };
  }
  if (single) {
    return {
      key: 'single',
      name: 'Single',
      tagline: 'Playing the field.',
      body: `${Math.round(discoveryRate * 100)}% of your tracks were one-and-done. New sound, who dis?`,
      accent: '#ffd166',
      ink: '#1c1403',
    };
  }
  if (situationship) {
    return {
      key: 'situationship',
      name: 'Situationship',
      tagline: "It's complicated.",
      body: `You circled back to ${topTwo[0]?.name ?? 'the same few artists'} while ${tracks.filter((t) => t.plays === 1).length} tracks stayed a one-night stand.`,
      accent: '#ff8f6b',
      ink: '#1d0a05',
    };
  }
  return {
    key: 'committed',
    name: 'Committed',
    tagline: 'Steady, with room to grow.',
    body: `${topTwo[0]?.name ?? 'Your favourites'} on repeat, plus ${artistCount} artists along for the ride.`,
    accent: '#7ef0c4',
    ink: '#04170f',
  };
}

const PLACES = {
  night: { key: 'midnight-kitchen', name: 'The Midnight Kitchen', body: 'Headphones on, lights off, one more song.', gradient: 'linear-gradient(160deg,#0a0f2e,#1b1450 45%,#3d1a4d)' },
  dawn: { key: 'sunrise-commute', name: 'The Sunrise Commute', body: 'The city waking up, you already three songs deep.', gradient: 'linear-gradient(160deg,#2a1330,#7a2b3a 55%,#f0a06a)' },
  morning: { key: 'studio-morning', name: 'The Morning Studio', body: 'Coffee, window light, and a playlist that means business.', gradient: 'linear-gradient(160deg,#123027,#2f6b4f 55%,#bfe07a)' },
  afternoon: { key: 'rooftop-noon', name: 'The Rooftop at Noon', body: 'Sun on the concrete and something loud on the speakers.', gradient: 'linear-gradient(160deg,#0c2740,#1f5f86 55%,#8fd3ff)' },
  golden: { key: 'golden-hour-drive', name: 'The Golden Hour Drive', body: 'Windows down, nowhere urgent to be.', gradient: 'linear-gradient(160deg,#2a1030,#8a3a1f 55%,#ffc46b)' },
  evening: { key: 'living-room-session', name: 'The Living Room Session', body: 'Low lamps, good speakers, no plans.', gradient: 'linear-gradient(160deg,#170d2b,#402060 55%,#b48cff)' },
  late: { key: 'last-train-home', name: 'The Last Train Home', body: 'One earphone in, city lights sliding past.', gradient: 'linear-gradient(160deg,#050b20,#122a4d 55%,#4f8fd6)' },
} as const;

function pickPlace(data: Omit<WrappedData, 'status' | 'place' | 'book'>): ListeningPlace {
  const hour = data.peakHour;
  const weekend = data.peakWeekday === 0 || data.peakWeekday === 6;
  const clock = `${hour % 12 === 0 ? 12 : hour % 12}${hour < 12 ? 'AM' : 'PM'}`;
  let place: ListeningPlace;
  if (hour <= 4) place = PLACES.night;
  else if (hour <= 8) place = PLACES.dawn;
  else if (hour <= 11) place = PLACES.morning;
  else if (hour <= 16) place = PLACES.afternoon;
  else if (hour <= 19) place = PLACES.golden;
  else if (hour <= 21) place = PLACES.evening;
  else place = PLACES.late;
  if (weekend && place.key === 'studio-morning') place = PLACES.evening;
  return { ...place, body: `${place.body} Most of it landed around ${clock} on ${weekdayName(data.peakWeekday)}s.` };
}

function pickBook(data: Omit<WrappedData, 'status' | 'place' | 'book'>): { title: string; subtitle: string } {
  const topTrack = data.tracks[0];
  const topArtist = data.artists[0];
  const stadium = data.artistCount > 30;
  const titles = [
    topTrack ? `A Study in “${topTrack.title}”` : 'A Study in Silence',
    topArtist ? `The ${topArtist.name} Year` : 'The Year of the Playlist',
    stadium ? 'Everything, Everywhere, All at Once' : 'The Same Three Songs',
    data.biggestMonth ? `${monthName(data.biggestMonth.index)} Was a Whole Era` : 'Twelve Months, One Mood',
    data.minutes > 60 * 60 * 24 ? 'Days, Not Minutes' : 'A Short and Sweet Chapter',
    'Notes From a Bedroom Studio',
  ];
  const seed = Math.round(data.seconds + data.plays * 7 + data.artistCount * 31) % titles.length;
  const title = titles[seed] || titles[0];
  const subtitle = topArtist
    ? `${Math.round(data.minutes).toLocaleString()} minutes, ${data.plays.toLocaleString()} plays, and one artist you could not quit.`
    : `${Math.round(data.minutes).toLocaleString()} minutes across ${data.plays.toLocaleString()} plays.`;
  return { title, subtitle };
}

function streakOf(days: Record<string, number>): number {
  const keys = Object.keys(days).filter((key) => days[key] >= 60).sort();
  let best = 0;
  let run = 0;
  let previous: number | null = null;
  for (const key of keys) {
    const time = new Date(key + 'T12:00:00').getTime();
    if (previous !== null && Math.round((time - previous) / 86400000) === 1) run += 1;
    else run = 1;
    previous = time;
    best = Math.max(best, run);
  }
  return best;
}

export function deriveYear(year: number, playlists: Playlist[] = []): WrappedData {
  const ledger = loadLedger();
  const row = ledger.years[String(year)] ?? emptyYear(year);
  const tracks = Object.values(row.tracks).sort((a, b) => (b.plays - a.plays) || (b.seconds - a.seconds));
  const artists = Object.values(row.artists).sort((a, b) => b.seconds - a.seconds);
  const total = Math.max(1, row.seconds);
  const seconds = row.seconds;
  const sql = Math.max(1, row.plays || tracks.reduce((sum, track) => sum + track.plays, 0));

  const bySeconds = (a: number, b: number) => b - a;
  const biggestMonthIndex = row.months.indexOf(Math.max(...row.months));
  const biggestHour = row.hours.indexOf(Math.max(...row.hours));
  const biggestWeekday = row.weekdays.indexOf(Math.max(...row.weekdays));
  const dayEntries = Object.entries(row.days).sort((a, b) => b[1] - a[1]);

  const base = {
    year,
    hasData: seconds > 0 || row.plays > 0,
    seconds,
    minutes: Math.round(seconds / 60),
    days: seconds / 86400,
    plays: row.plays || tracks.reduce((sum, track) => sum + track.plays, 0),
    trackCount: tracks.length,
    artistCount: artists.length,
    tracks,
    artists,
    playlists: playlists
      .map((playlist) => {
        const inside = tracks.filter((track) => playlist.ids.includes(track.id));
        const art = inside.slice(0, 4).map((track) => track.thumb).filter(Boolean);
        return {
          id: playlist.id,
          name: playlist.name,
          plays: inside.reduce((sum, track) => sum + track.plays, 0),
          seconds: inside.reduce((sum, track) => sum + track.seconds, 0),
          tracks: inside.length,
          ids: playlist.ids,
          art,
        };
      })
      .filter((playlist) => playlist.plays > 0)
      .sort((a, b) => b.plays - a.plays || b.seconds - a.seconds)
      .slice(0, 5),
    months: row.months.length === 12 ? row.months : twelve(),
    hours: row.hours.length === 24 ? row.hours : twentyFour(),
    weekdays: row.weekdays.length === 7 ? row.weekdays : seven(),
    daySeconds: row.days || {},
    first: row.first,
    last: row.last,
    biggestDay: dayEntries.length ? { key: dayEntries[0][0], seconds: dayEntries[0][1] } : null,
    biggestMonth: Math.max(...row.months) > 0 ? { index: biggestMonthIndex, seconds: row.months[biggestMonthIndex] } : null,
    peakHour: Math.max(...row.hours) > 0 ? biggestHour : 20,
    peakWeekday: Math.max(...row.weekdays) > 0 ? biggestWeekday : 5,
    streak: streakOf(row.days),
    repeatRate: tracks.length ? tracks.filter((track) => track.plays > 1).length / tracks.length : 0,
    discoveryRate: tracks.length ? tracks.filter((track) => track.plays === 1).length / tracks.length : 0,
    topShare: artists.length ? artists[0].seconds / total : 0,
    totalArtistsAll: artists.length,
  };
  const status = pickStatus(base);
  const place = pickPlace(base);
  const book = pickBook(base);
  return { ...base, status, place, book };
}

export function listeningPower(artist: WrappedArtist, data: WrappedData): number {
  if (!data.seconds || !data.artists.length) return 1;
  const top = data.artists[0].seconds || 1;
  const share = artist.seconds / top;
  return Math.max(1, Math.min(1000, Math.round(share * 1000)));
}

export function wrappedYears(): number[] {
  const ledger = loadLedger();
  const years = Object.keys(ledger.years).map(Number).filter((year) => Number.isFinite(year));
  const current = new Date().getFullYear();
  if (!years.includes(current)) years.push(current);
  return years.sort((a, b) => b - a);
}
