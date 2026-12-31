import type { Entry, NativeState, Video } from '../types';
import type { PlaybackSettings } from './playback/playback-settings';
import { createDesktopBridge, desktopAPI } from './desktop';

/**
 * Dual native bridge.
 * - Android: synchronous @JavascriptInterface (window.SpotitubeAndroid).
 * - iOS: WKWebView message handler (window.webkit.messageHandlers.spotitube) —
 *   no synchronous return exists, so calls are promise-based with ids, and
 *   state/events are pushed in via __spotMessage / __spotEvent globals.
 */

type AndroidBridge = {
  state(): string;
  playQueue(json: string, startIndex: number, startPositionMs: number): void;
  updateQueue?(json:string, current:string):void;
  enqueue(json: string): void;
  setRepeat(mode: number): void;
  control(action: string, value?: number): void;
  search(query: string, request: number, musicOnly: boolean): void;
  radio(id: string, request: number, musicOnly: boolean): void;
  importPlaylist(id: string): void;
  spotifyPlaylist?(id: string, request: number): void;
  metadata(id: string): string | Promise<string>;
  download(id: string, title: string, artist: string, thumb: string): void;
  deleteDownload(id: string): void;
  downloads(): string;
  downloadQueue(): string;
  artist(url: string, request: number): void;
  setNormalize(enabled: boolean): void;
  setEqualizer?(bassMb: number, midMb: number, trebleMb: number): void;
  appVersion(): string;
  checkUpdates(): void;
  editQueue(key: string, direction: number): void;
  cancelDownload(id: string): void;
  retryDownload(id: string): void;
  setRoomKeepAlive?(active: boolean, code: string): void;
  pickMusicFolder?(): void;
  localMusic?(): string;
  scanLocalMusic?(): void;
  setLocalMatch?(localId: string, videoId: string): void;
  setAdaptiveBuffering?(enabled: boolean): void;
  cacheAudio?(id: string, title: string, artist: string, thumb: string): void;
  setPlaybackPreferences?(json: string): void;
  removeMusicFolder?(folder: string): void;
  smartCacheStatus?(): string;
  enforceSmartCache?(limitBytes: number, scoresJson: string, minFreeBytes: number): string;
  clearSmartCache?(): number;
};

type IosMessage = {
  id?: number;
  method?: string;
  args?: Record<string, unknown>;
};

const androidBridge: AndroidBridge | undefined = desktopAPI ? createDesktopBridge(desktopAPI)
  : (window as unknown as { SpotitubeAndroid?: AndroidBridge }).SpotitubeAndroid;

const iosBridge: { postMessage(message: IosMessage): void } | undefined =
  (window as unknown as { webkit?: { messageHandlers?: { spotitube?: { postMessage(m: IosMessage): void } } } })
    .webkit?.messageHandlers?.spotitube;

export const isDesktop = Boolean(desktopAPI);
export const isAndroidNative = Boolean(androidBridge) && !isDesktop;

export function androidPlaybackReporting() {
  if (!isAndroidNative) return undefined;
  const bridge = androidBridge as AndroidBridge & {
    configurePlaybackReports?: (enabled: boolean) => void;
    pendingPlaybackReports?: () => string;
    acknowledgePlaybackReport?: (id: string) => void;
  };
  if (!bridge.configurePlaybackReports || !bridge.pendingPlaybackReports || !bridge.acknowledgePlaybackReport) return;
  return {
    configure: (enabled: boolean) => bridge.configurePlaybackReports!(enabled),
    pending: (): string => bridge.pendingPlaybackReports!(),
    acknowledge: (id: string) => bridge.acknowledgePlaybackReport!(id),
  };
}
export const isIOS = Boolean(iosBridge);
export const isNative = Boolean(androidBridge) || isIOS;
export const canImportSpotify = isDesktop || Boolean(androidBridge?.spotifyPlaylist) || (!isNative && import.meta.env.DEV);

if (isAndroidNative) document.documentElement.classList.add('android-app');
if (isDesktop) document.documentElement.classList.add('desktop-app');
if (iosBridge) document.documentElement.classList.add('ios-app');

export type SearchEvent = { request: number; videos: Video[] | null };
export type RadioEvent = { request: number; seed?: string; videos: Video[] | null };
export type DownloadEvent = {
  id: string;
  status: 'downloading' | 'done' | 'error' | 'removed';
  progress: number;
  received: number;
  total: number;
};
export type ArtistPlaylist = { id: string; title: string; count: number; thumbnail_url: string };
export type ArtistInfo = {
  name: string;
  description: string;
  avatar_url: string;
  channel_url: string;
  subscribers?: number;
  uploads: Video[];
  playlists: ArtistPlaylist[];
};
export type ArtistEvent = { request: number; artist: ArtistInfo | null };

/* ---------- downloads queue (push-updated by the native side) ---------- */

export type DownloadJob = {
  id: string;
  title: string;
  author_name: string;
  thumbnail_url: string;
  status: 'queued' | 'preparing' | 'downloading' | 'completed' | 'failed' | 'canceled';
  received: number;
  total: number;
  at: number;
};

let cachedDownloadJobs: DownloadJob[] = [];
let appVersion = 'development';
window.addEventListener(
  'spotitube-downloads',
  ((event: CustomEvent<DownloadJob[]>) => {
    cachedDownloadJobs = Array.isArray(event.detail) ? event.detail : [];
  }) as EventListener,
);
window.addEventListener(
  'spotitube-state',
  ((event: CustomEvent<NativeState & { version?: string }>) => {
    if (event.detail?.version) appVersion = event.detail.version;
  }) as EventListener,
);

export function nativeDownloadQueue(): DownloadJob[] {
  if (androidBridge?.downloadQueue) {
    try {
      const parsed = JSON.parse(androidBridge.downloadQueue());
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return cachedDownloadJobs;
}

export function nativeCancelDownload(id: string): void {
  if (androidBridge) return androidBridge.cancelDownload(id);
  iosBridge?.postMessage({ method: 'cancelDownload', args: { id } });
}

export function nativeRetryDownload(id: string): void {
  if (androidBridge) return androidBridge.retryDownload(id);
  iosBridge?.postMessage({ method: 'retryDownload', args: { id } });
}

export function nativeEditQueue(key: string, direction: number): void {
  if (androidBridge) return androidBridge.editQueue(key, direction);
  iosBridge?.postMessage({ method: 'editQueue', args: { key, direction } });
}

/**
 * Android only: hold a lightweight foreground service while in a room so
 * minimizing the app doesn't freeze/kill the WebView process (and its
 * realtime socket) mid-room. No-op on desktop/iOS/web.
 */
export function nativeSetRoomKeepAlive(active: boolean, code: string): void {
  try {
    androidBridge?.setRoomKeepAlive?.(active, code);
  } catch { /* keep-alive is best-effort; the JS reconnect paths still apply */ }
}

export function nativeAppVersion(): string {
  if (androidBridge) return androidBridge.appVersion();
  return appVersion;
}

export function nativeCheckUpdates(): void {
  if (androidBridge) return androidBridge.checkUpdates();
  iosBridge?.postMessage({ method: 'checkUpdates', args: {} });
}

export function onNativeEvent<T>(name: string, handler: (detail: T) => void): () => void {
  const listener = (event: Event) => handler((event as CustomEvent<T>).detail);
  window.addEventListener(name, listener);
  return () => window.removeEventListener(name, listener);
}

// Import requests use negative IDs so their results cannot replace an open search.
let importRequest = 0;
function importReply<T>(event: string, send: (request: number) => void) {
  const request = --importRequest;
  return new Promise<T>((resolve, reject) => {
    const cleanup = onNativeEvent<T & { request: number }>(event, value => {
      if (value.request !== request) return;
      clearTimeout(timeout);
      cleanup();
      resolve(value);
    });
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error('Playlist import request timed out.'));
    }, 25000);
    try { send(request); }
    catch (error) { clearTimeout(timeout); cleanup(); reject(error); }
  });
}

export async function spotifyPlaylistHtml(id: string): Promise<string> {
  if (desktopAPI) return desktopAPI.invoke('spotifyPlaylist', { id });
  if (androidBridge?.spotifyPlaylist) {
    const { html } = await importReply<{ html: string | null }>('spotitube-spotify', request => androidBridge.spotifyPlaylist!(id, request));
    if (html) return html;
  } else if (import.meta.env.DEV && !isNative) {
    const response = await fetch('/api/spotify-playlist?id=' + encodeURIComponent(id));
    if (response.ok) return response.text();
  }
  throw new Error('Could not open the Spotify playlist. Check that it is public.');
}

// Share the negative request namespace with imports. These replies never
// reach interactive search or the queue-mutating Radio listener.
export async function discoverySearch(query: string): Promise<Video[]> {
  if (desktopAPI) return desktopAPI.invoke('search',{query, musicOnly:true});
  if (!isNative) return webSearch(query);
  const result = await importReply<SearchEvent>('spotitube-search', n=>nativeSearch(query,n,true));
  return result.videos || [];
}
export async function discoveryRelated(seed:Video):Promise<Video[]> {
  if (desktopAPI) return desktopAPI.invoke('related', { id: seed.id });
  const result=await importReply<RadioEvent>('spotitube-radio',n=>requestRadio(seed,n,false));
  return result.videos || [];
}

export async function searchImportTrack(query: string): Promise<Video[]> {
  if (desktopAPI) return desktopAPI.invoke('search', { query, musicOnly: false });
  if (!isNative) return webSearch(query);
  const { videos } = await importReply<SearchEvent>('spotitube-search', request => nativeSearch(query, request, false));
  if (!videos) throw new Error('YouTube search failed.');
  return videos;
}

/* ---------- iOS request/response plumbing ---------- */

const iosInflight = new Map<number, (result: unknown) => void>();
let iosRequestId = 0;

function iosCall<T>(method: string, args: Record<string, unknown>): Promise<T> {
  const id = ++iosRequestId;
  return new Promise<T>((resolve) => {
    iosInflight.set(id, (result) => resolve(result as T));
    iosBridge!.postMessage({ id, method, args });
  });
}

// Injected by the WebController: resolves pending iosCall()s and re-dispatches events.
(window as unknown as { __spotMessage?: (message: { id: number; result: unknown }) => void }).__spotMessage = (
  message,
) => {
  const pending = iosInflight.get(message.id);
  if (!pending) return;
  iosInflight.delete(message.id);
  pending(message.result);
};

(window as unknown as { __spotEvent?: (name: string, detail: unknown) => void }).__spotEvent = (
  name,
  detail,
) => {
  window.dispatchEvent(new CustomEvent(name, { detail }));
};

/* ---------- shared event surface ---------- */

let cachedState: NativeState | null = null;
let cachedStateAt = 0;
window.addEventListener('spotitube-state', ((event: CustomEvent<NativeState>) => {
  cachedState = event.detail ?? null;
  cachedStateAt = performance.now();
}) as EventListener);

export function nativeState(): NativeState | null {
  if (androidBridge) {
    try {
      return JSON.parse(androidBridge.state());
    } catch {
      return null;
    }
  }
  return cachedState && { ...cachedState, sampleAgeMs: (cachedState.sampleAgeMs ?? 0) + performance.now() - cachedStateAt };
}

export function onAppEvent<T>(name: string, handler: (detail: T) => void): () => void {
  return onNativeEvent<T>(name, handler);
}

/* ---------- verbs ---------- */

export function nativeControl(action: string, value = 0): void {
  if (androidBridge) return androidBridge.control(action, value);
  iosBridge?.postMessage({ method: 'control', args: { action, value } });
}

export function nativeSearch(query: string, request: number, musicOnly = true): void {
  if (androidBridge) return androidBridge.search(query, request, musicOnly);
  iosBridge?.postMessage({ method: 'search', args: { query, request, musicOnly } });
}

export function nativeImportPlaylist(id: string): void {
  if (androidBridge) return androidBridge.importPlaylist(id);
  iosBridge?.postMessage({ method: 'importPlaylist', args: { id } });
}

const queuePayload = (items: Entry[]) =>
  items.map((item) => ({
    id: item.video.id,
    title: item.video.title,
    author_name: item.video.author_name,
    key: item.key,
  }));

export function nativePlayQueue(items: Entry[], startIndex: number, startPositionMs = 0): void {
  const args = {
    items: queuePayload(items),
    startIndex: Math.max(0, startIndex),
    positionMs: Math.max(0, Math.floor(startPositionMs)),
  };
  if (androidBridge) return androidBridge.playQueue(JSON.stringify(args.items), args.startIndex, args.positionMs);
  iosBridge?.postMessage({ method: 'playQueue', args });
}

export function nativeUpcoming(items: Entry[], current: string) {
  androidBridge?.updateQueue?.(JSON.stringify(queuePayload(items)), current);
}

export function nativeEnqueue(items: Entry[]): void {
  if (!items.length) return;
  const args = { items: queuePayload(items) };
  if (androidBridge) return androidBridge.enqueue(JSON.stringify(args.items));
  iosBridge?.postMessage({ method: 'enqueue', args });
}

export function nativeSetRepeat(mode: number): void {
  const value = mode === 2 ? 2 : mode === 1 ? 1 : 0;
  if (androidBridge) return androidBridge.setRepeat(value);
  iosBridge?.postMessage({ method: 'setRepeat', args: { mode: value } });
}

export function nativeSetNormalize(enabled: boolean): void {
  if (androidBridge) return androidBridge.setNormalize(enabled);
  iosBridge?.postMessage({ method: 'setNormalize', args: { enabled } });
}

/** Equalizer gains in decibels; each bridge converts (desktop dB, Android millibels). */
export function nativeSetEqualizer(bassDb: number, midDb: number, trebleDb: number): void {
  const bridge = androidBridge as (typeof androidBridge & {
    setEqualizer?: (bass: number, mid: number, treble: number) => void;
  }) | undefined;
  if (bridge) {
    // The desktop bridge speaks dB; the Android bridge (real device bridge)
    // speaks millibels. DesktopAPI-backed bridges are identified by isDesktop.
    if (isDesktop) bridge.setEqualizer?.(bassDb, midDb, trebleDb);
    else bridge.setEqualizer?.(Math.round(bassDb * 100), Math.round(midDb * 100), Math.round(trebleDb * 100));
    return;
  }
  iosBridge?.postMessage({ method: 'setEqualizer', args: { bass: bassDb, mid: midDb, treble: trebleDb } });
}

/** Crossfade length in seconds (desktop bridge only today; other bridges ignore it). */
export function nativeSetCrossfade(seconds: number): void {
  const bridge = androidBridge as (typeof androidBridge & { setCrossfade?: (seconds: number) => void }) | undefined;
  bridge?.setCrossfade?.(seconds);
}

/** Promise form of nativeArtist for background fetches (negative import-style request ids). */
export async function fetchArtist(channelUrl: string): Promise<ArtistInfo | null> {
  try {
    if (desktopAPI) return (await desktopAPI.invoke('artist', { url: channelUrl })) ?? null;
    if (!isNative) return null;
    const { artist } = await importReply<ArtistEvent>('spotitube-artist', (request) => nativeArtist(channelUrl, request));
    return artist ?? null;
  } catch {
    return null;
  }
}

export function nativeDownload(video: Video): void {
  const args = { id: video.id, title: video.title, artist: video.author_name, thumb: video.thumbnail_url };
  if (androidBridge) return androidBridge.download(args.id, args.title, args.artist, args.thumb);
  iosBridge?.postMessage({ method: 'download', args });
}

export function nativeDeleteDownload(id: string): void {
  if (androidBridge) return androidBridge.deleteDownload(id);
  iosBridge?.postMessage({ method: 'deleteDownload', args: { id } });
}

export type OfflineItem = {
  id: string;
  title: string;
  author_name: string;
  thumbnail_url: string;
  size: number;
  at: number;
};

export async function nativeDownloads(): Promise<OfflineItem[]> {
  if (androidBridge) {
    try {
      const parsed = JSON.parse(androidBridge.downloads());
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  if (!iosBridge) return [];
  try {
    const result = await iosCall<OfflineItem[]>('downloads', {});
    return Array.isArray(result) ? result : [];
  } catch {
    return [];
  }
}

/* ---------- local music + smart cache (plan §5/§4) ---------- */

export type LocalRecording = {
  id: string;
  path?: string;
  uri?: string;
  title: string;
  artist: string;
  album?: string;
  durationSec?: number;
  sizeBytes?: number;
  format?: string;
};

export type LocalMusicState = {
  folders: string[];
  recordings: LocalRecording[];
  matches: Record<string, string>;
};

export async function nativeLocalMusic(): Promise<LocalMusicState | null> {
  if (desktopAPI) {
    try { return (await desktopAPI.invoke('localMusic')) as LocalMusicState; } catch { return null; }
  }
  if (androidBridge?.localMusic) {
    try {
      const parsed = JSON.parse(androidBridge.localMusic());
      return {
        folders: Array.isArray(parsed.folders) ? parsed.folders : [],
        recordings: Array.isArray(parsed.recordings) ? parsed.recordings : [],
        matches: parsed.matches && typeof parsed.matches === 'object' ? parsed.matches : {},
      };
    } catch { return null; }
  }
  return null;
}

export async function nativePickMusicFolders(): Promise<LocalMusicState | null> {
  if (desktopAPI) {
    try { return (await desktopAPI.invoke('pickMusicFolders')) as LocalMusicState; } catch { return null; }
  }
  androidBridge?.pickMusicFolder?.();
  return nativeLocalMusic();
}

export async function nativeScanLocalMusic(): Promise<void> {
  if (desktopAPI) { await desktopAPI.invoke('scanLocalMusic').catch(() => {}); return; }
  androidBridge?.scanLocalMusic?.();
}

export async function nativeSetLocalMatch(localId: string, videoId: string | null): Promise<void> {
  if (desktopAPI) { await desktopAPI.invoke('setLocalMatch', { localId, videoId }).catch(() => {}); return; }
  androidBridge?.setLocalMatch?.(localId, videoId || '');
}

export function nativeSetAdaptiveBuffering(enabled: boolean): void {
  try { androidBridge?.setAdaptiveBuffering?.(enabled); } catch { /* desktop uses browser buffering */ }
}

/** Forward all playback preference toggles to native playback (desktop + Android). */
export function nativeSetPlaybackPreferences(settings: PlaybackSettings): void {
  try { androidBridge?.setPlaybackPreferences?.(JSON.stringify(settings)); } catch { /* keep defaults */ }
}

export async function nativeRemoveMusicFolder(folder: string): Promise<void> {
  if (desktopAPI) { await desktopAPI.invoke('removeMusicFolder', { folder }).catch(() => {}); return; }
  androidBridge?.removeMusicFolder?.(folder);
}

export type SmartCacheStatus = {
  usedBytes: number;
  automaticBytes?: number;
  manualBytes?: number;
  entries: { id: string; size: number; automatic?: boolean; manual?: boolean }[];
};

export async function nativeSmartCacheStatus(): Promise<SmartCacheStatus | null> {
  if (desktopAPI) {
    try {
      const data = await desktopAPI.invoke('smartCacheStatus');
      return { usedBytes: data.usedBytes || 0, automaticBytes: data.usedBytes || 0, entries: data.entries || [] };
    } catch { return null; }
  }
  if (androidBridge?.smartCacheStatus) {
    try { return JSON.parse(androidBridge.smartCacheStatus()) as SmartCacheStatus; } catch { return null; }
  }
  return null;
}

export async function nativeEnforceSmartCache(limitBytes: number, scores: Record<string, number>, minFreeBytes = 0): Promise<void> {
  if (desktopAPI) {
    await desktopAPI.invoke('enforceSmartCache', {
      limitBytes,
      scores,
      settings: { cacheLimitBytes: limitBytes, minFreeBytes },
    }).catch(() => {});
    return;
  }
  androidBridge?.enforceSmartCache?.(limitBytes, JSON.stringify(scores), minFreeBytes);
}

export async function nativeClearSmartCache(): Promise<void> {
  if (desktopAPI) { await desktopAPI.invoke('clearSmartCache').catch(() => {}); return; }
  androidBridge?.clearSmartCache?.();
}

export function nativeArtist(channelUrl: string, request: number): void {
  if (androidBridge) return androidBridge.artist(channelUrl, request);
  iosBridge?.postMessage({ method: 'artist', args: { url: channelUrl, request } });
}

export async function fetchMetadata(id: string): Promise<Video> {
  if (androidBridge) {
    const raw = await androidBridge.metadata(id) || '{}';
    const metadata = JSON.parse(raw) as Partial<Video>;
    if (!metadata.title) throw new Error('YouTube could not load this video.');
    return {
      id,
      title: metadata.title,
      author_name: metadata.author_name || '',
      thumbnail_url: metadata.thumbnail_url || `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
    };
  }
  if (iosBridge) {
    const metadata = await iosCall<Partial<Video> | null>('metadata', { id });
    if (!metadata?.title) throw new Error('YouTube could not load this video.');
    return {
      id,
      title: metadata.title,
      author_name: metadata.author_name || '',
      thumbnail_url: metadata.thumbnail_url || `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
      ...(metadata.duration !== undefined ? { duration: metadata.duration } : {}),
    };
  }
  const response = await fetch(
    '/metadata?url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id),
  );
  if (!response.ok) throw new Error('YouTube could not load this video.');
  const metadata = (await response.json()) as Partial<Video>;
  if (!metadata.title) throw new Error('YouTube could not load this video.');
  return {
    id,
    title: metadata.title,
    author_name: metadata.author_name || '',
    thumbnail_url: metadata.thumbnail_url || `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
  };
}

export async function webSearch(query: string): Promise<Video[]> {
  const response = await fetch('/api/search?q=' + encodeURIComponent(query));
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'YouTube search is unavailable.');
  return data as Video[];
}

export async function fetchAudioStream(id: string): Promise<string> {
  const response = await fetch('/api/audio?id=' + encodeURIComponent(id));
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'YouTube audio could not be resolved.');
  return data.stream as string;
}

/**
 * Native radio uses related streams / a mix of search matches. The web build
 * has no radio endpoint, so it approximates with a search and emits the same event.
 */
export function requestRadio(video: Video, request: number, musicOnly = true): void {
  if (androidBridge) {
    androidBridge.radio(video.id, request, musicOnly);
    return;
  }
  if (iosBridge) {
    iosBridge.postMessage({ method: 'radio', args: { id: video.id, request, musicOnly } });
    return;
  }
  const query = `${video.title} ${video.author_name}`.slice(0, 120);
  webSearch(query)
    .then((videos) =>
      window.dispatchEvent(
        new CustomEvent<RadioEvent>('spotitube-radio', {
          detail: { request, seed: video.id, videos: videos.filter((item) => item.id !== video.id) },
        }),
      ),
    )
    .catch(() =>
      window.dispatchEvent(
        new CustomEvent<RadioEvent>('spotitube-radio', {
          detail: { request, seed: video.id, videos: [] },
        }),
      ),
    );
}
