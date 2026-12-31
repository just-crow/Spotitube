import { Fragment } from 'react';
import { LyricsStorageSettings } from './components/LyricsStorageSettings';
import { hasLyricsTimingStorage } from './lib/android-lyrics';
import { nativeAppVersion } from './lib/platform';
import { nativeCheckUpdates } from './lib/platform';
import { isAndroidNative, isDesktop } from './lib/platform';
import { fetchArtist, nativeSetCrossfade, nativeSetEqualizer } from './lib/platform';
import { DesktopUpdates } from './components/DesktopUpdates';
import { canImportSpotify, searchImportTrack, spotifyPlaylistHtml } from './lib/platform';
import { matchSpotifyPlaylist, readSpotifyPlaylist, spotifyPlaylistId } from './lib/spotify';
import { nativeDownloadQueue, nativeCancelDownload, nativeRetryDownload, type DownloadJob } from './lib/platform';
import React, { useEffect, useRef, useState } from 'react';
import type { Entry, Playlist, PlaylistRef, Video } from './types';
import { clock, entry, shuffled, uuid } from './lib/format';
import { KEYS, loadPlaylists, playlistEntries, read, withPlaylistIds, write } from './lib/storage';
import {
  fetchAudioStream,
  fetchMetadata,
  isNative,
  nativeControl,
  nativeDeleteDownload,
  nativeDownload,
  nativeDownloads,
  nativeEnqueue,
  nativeEditQueue,
  nativeImportPlaylist,
  nativePlayQueue,
  nativeSearch,
  nativeSetNormalize,
  nativeSetRepeat,
  nativeArtist,
  nativeState,
  onNativeEvent,
  requestRadio,
  webSearch,
} from './lib/platform';
import type { ArtistEvent, ArtistInfo, DownloadEvent, OfflineItem, RadioEvent, SearchEvent } from './lib/platform';
import type { Session } from '@supabase/supabase-js';
import { currentSession, pullState, pushState, sendPasswordReset, signIn, signOut, signUp, updatePassword, rememberStamp, supabase, type ResumePosition } from './lib/supabase';
import { stopPlaybackReporting, usePlaybackReporting } from './lib/playback/playback-reporting';
import { buildDailyMix, channelKeyOf, decodeSharePlaylist, encodeSharePlaylist, isSkip, SKIP_EXCLUDE_THRESHOLD, tasteWeight, toggleFollowedArtist, trackShareUrl, weightedShuffle, type FollowedArtist } from './lib/discovery';
import { mergeSyncState } from './lib/sync-merge';
import { useLyrics } from './hooks/useLyrics';
import { TrackRow } from './components/TrackRow';
import { LyricsPane } from './components/LyricsPane';
import { Icon } from './components/Icon';
import { Cover, LikedCover, PlaylistCover } from './components/Cover';
import { Modal } from './components/Modal';
import { Wrapped } from './components/Wrapped';
import { Together } from './components/Together';
import { useRoom, type AddSongsOptions } from './hooks/useRoom';
import type { RoomEntry } from './lib/room-logic';
import { deriveYear, flushWrapped, trackListening, trackPlay } from './lib/wrapped';

const SYNC_ERRORS: Record<string, string> = {
  failed: 'Google sign-in did not complete. Try Connect YouTube again.',
  denied: 'Google did not grant access. Use the account listed under Test users and allow YouTube access.',
  session: 'Sign-in session expired or the browser changed. Start again in the same browser at 127.0.0.1:5173.',
  credentials: 'Google rejected the client credentials. Check the client ID and replacement secret in .env.local.',
  exchange: 'Google could not complete sign-in. Start again and verify the exact redirect URI.',
};

import {useTaste} from './hooks/useTaste';
import {useDiscovery} from './hooks/useDiscovery';
import {allowed,artistKey,artist,rank,recording,smartQueue,type Pick as Suggestion} from './lib/recommendations/engine';
import {discover} from './lib/recommendations/providers';
import {DiscoveryShelves,DiscoverySettings} from './components/Discovery';
import {nativeUpcoming} from './lib/platform';
import { nativeLocalMusic, nativePickMusicFolders, nativeScanLocalMusic, nativeSetLocalMatch, nativeSetAdaptiveBuffering, nativeSetPlaybackPreferences, nativeRemoveMusicFolder, nativeSmartCacheStatus, nativeEnforceSmartCache, nativeClearSmartCache, type LocalMusicState, type SmartCacheStatus } from './lib/platform';
import { loadPlaybackSettings, savePlaybackSettings, type PlaybackSettings } from './lib/playback/playback-settings';
import { loadStorageSettings, saveStorageSettings, formatBytes, GB, type StorageSettings } from './lib/local-music/storage-settings';
import { suggestMatches } from './lib/local-music/matching';
import { buildOfflineMix } from './lib/local-music/offline-mix';
import { retentionScore } from './lib/local-music/cache-policy';
import type { NativeState } from './types';

export default function App({account,recoveryLink}:{account:string;recoveryLink:boolean}) {
  const taste=useTaste(account);
  const {skips,options,blocks:blockedVideos,channels:blockedChannels,follows:followedArtists}=taste;
  const {autoplay,musicOnly:musicRadio}=options;
  const [smart,setSmart]=useState(false);
  const [refresh,refreshPicks]=useState(0);
  const [why,setWhy]=useState<Suggestion>();
  const [collection,setCollection]=useState<{title:string;items:Suggestion[]}>();
  const [followedUploads,setFollowedUploads]=useState<Video[]>([]);
  const skipKey=useRef('');
  const sampleVideo=useRef<Video|undefined>(undefined);
  const sampleId=useRef('');
  const roomSample=useRef(false);
  const profileRef=useRef(taste.profile);
  profileRef.current=taste.profile;
  const [videos, save] = useState<Video[]>(() => read<Video[]>(KEYS.videos, []));
  const [likes, like] = useState<string[]>(() => read<string[]>(KEYS.likes, []));
  const [history, remember] = useState<string[]>(() => read<string[]>(KEYS.history, []));
  const [recentVideos, setRecentVideos] = useState<Video[]>(() => read<Video[]>(KEYS.recent, []));
  const [listens, setListens] = useState<{ video: Video; at: number }[]>(() => read('spotitube-listens', []));
  const [added, setAdded] = useState<Record<string, number>>(() => read('spotitube-added', {}));
  useEffect(() => { write('spotitube-listens', listens); }, [listens]);
  useEffect(() => { write('spotitube-added', added); }, [added]);
  const [page, navigate] = useState('Home');
  const viewRef = useRef<HTMLElement>(null);
  const accountMenu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const openMenus = () => document.querySelectorAll<HTMLDetailsElement>('details.card-menu[open], details.more-menu[open]');
    const close = (event: PointerEvent) => {
      const target = event.target as Node;
      const menu = accountMenu.current;
      if (menu?.open && !menu.contains(target)) menu.open = false;
      openMenus().forEach((details) => {
        if (!details.contains(target)) details.open = false;
      });
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      openMenus().forEach((details) => {
        details.open = false;
        details.querySelector('summary')?.focus();
      });
      if (accountMenu.current?.open) {
        accountMenu.current.open = false;
        accountMenu.current.querySelector('summary')?.focus();
      }
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', escape);
    };
  }, []);
  useEffect(() => { if (accountMenu.current) accountMenu.current.open = false; }, [page]);
  const closeAccountMenu = () => { if (accountMenu.current) accountMenu.current.open = false; };
  const previousPage = useRef(page);
  useEffect(() => {
    if (previousPage.current !== page) {
      window.scrollTo(0, 0);
      viewRef.current?.scrollTo({ top: 0, behavior: 'instant' });
    }
    previousPage.current = page;
  }, [page]);
  const [libraryFilter, setLibraryFilter] = useState<'all' | 'playlists' | 'liked' | 'downloads'>('all');
  const [libraryQuery, setLibraryQuery] = useState('');
  const [librarySort, setLibrarySort] = useState<'recent' | 'title' | 'tracks'>('recent');
  const [libraryView, setLibraryView] = useState<'grid' | 'list'>('grid');
  const [playlistDialog, setPlaylistDialog] = useState<{ id?: string; name: string } | null>(null);
  const [playlistToDelete, setPlaylistToDelete] = useState<Playlist | null>(null);
  const autoplayRef = useRef(autoplay);
  autoplayRef.current=autoplay;
  const [musicSearch,setMusicSearch]=useState(()=>read('spotitube-music-search',true));
  const [blockTarget,setBlockTarget]=useState<Video>();
  useEffect(()=>write('spotitube-music-search',musicSearch),[musicSearch]);
  function channelKey(item: Video) { return (item.channel_url || item.channel_id || '').split(/[?#]/)[0].replace(/\/$/, ''); }
  function allowedRecommendation(item: Video) {
    const p=profileRef.current;
    return !p.prefs['block:'+item.id]?.value && !p.prefs['channel:'+channelKey(item)]?.value &&
      !p.prefs['artist:'+artistKey(item)]?.value && !p.prefs['song:'+recording(item)]?.value;
  }

  useEffect(() => {
    const player = document.querySelector('.player');
    if (!player) return;
    const measure = () => document.documentElement.style.setProperty('--player-height',
      Math.ceil(player.getBoundingClientRect().height) + 'px');
    const observer = new ResizeObserver(measure);
    observer.observe(player);
    measure();
    return () => observer.disconnect();
  }, []);
  const searchResultsHeading = useRef<HTMLHeadingElement>(null);
  const [searchScrollRequest, setSearchScrollRequest] = useState(0);
  useEffect(() => {
    if (!searchScrollRequest || page !== 'Search') return;
    const timer = setTimeout(() => {
      searchResultsHeading.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
    }, 180);
    return () => clearTimeout(timer);
  }, [searchScrollRequest, page]);
  function showSearchResults() {
    if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
    navigate('Search');
    setSearchScrollRequest((value) => value + 1);
  }
  // Only pull up the keyboard on devices with a fine pointer; phones should keep their content visible.
  function focusSearchField() {
    if (!window.matchMedia('(pointer: fine)').matches) return;
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.search-form input')?.focus());
  }
  const [query, search] = useState('');
  const [webSearchBusy, setWebSearchBusy] = useState(false);
  const [searchSubmitted, setSearchSubmitted] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>(() => read('spotitube-recent-searches', []));
  useEffect(() => { write('spotitube-recent-searches', recentSearches); }, [recentSearches]);
  const [url, setUrl] = useState('');
  const [error, fail] = useState('');
  const [busy, loading] = useState(false);
  const [queue, setQueue] = useState<Entry[]>([]);
  const [editableQueue, setEditableQueue] = useState(!isNative);
  const [current, select] = useState<Entry>();
  const [shuffle, toggleShuffle] = useState(false);
  const [repeat, setRepeat] = useState(() => read<number>('spotitube-repeat', 0));
  useEffect(() => { write('spotitube-repeat', repeat); }, [repeat]);
  const [removeDownload, setRemoveDownload] = useState<Video>();
  const [expanded, expand] = useState(false);
  const [wrappedOpen, setWrappedOpen] = useState(false);
  const [wrappedYear, setWrappedYear] = useState(() => new Date().getFullYear());
  const [editingTracks, setEditingTracks] = useState(false);
  // Leaving a page dismisses the full-screen player sheet.
  useEffect(() => { expand(false); }, [page]);
  useEffect(() => {
    const back = (event: Event) => {
      const dialog = document.querySelector<HTMLDialogElement>('dialog[open]');
      const closeLyrics = document.querySelector<HTMLButtonElement>('.lyrics-fullscreen .lyrics-expand');
      if (wrappedOpen) setWrappedOpen(false);
      else if (dialog) dialog.close();
      else if (closeLyrics) closeLyrics.click();
      else if (removeDownload) setRemoveDownload(undefined);
      else if (blockTarget) setBlockTarget(undefined);
      else if (expanded) expand(false);
      else if (page !== 'Home') navigate(['My playlist', 'Playlist', 'Offline', 'Queue', 'Liked videos', 'Together'].includes(page) ? 'Library' : page === 'Sync' ? 'Settings' : 'Home');
      else return;
      event.preventDefault();
    };
    window.addEventListener('spotitube-back', back);
    return () => window.removeEventListener('spotitube-back', back);
  }, [page, expanded, removeDownload, blockTarget, wrappedOpen]);
  useEffect(() => {
    if (!expanded) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.querySelector('dialog[open], .lyrics-fullscreen')) expand(false);
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [expanded]);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const listenSample = useRef({ key: '', videoId: '', time: 0, at: 0, total: 0, counted: false, playing: false, duration: 0 });
  useEffect(() => {
    if (!current) return;
    const previous = listenSample.current;
    if(previous.key!==current.key){
      if(previous.key && sampleVideo.current && !roomSample.current){
        const v={...sampleVideo.current,duration:previous.duration};
        if(skipKey.current===previous.key && isSkip(previous.total,previous.duration))
          taste.signal(v,'skip',sampleId.current+'s',previous.total);
        if(previous.total>0) taste.signal(v,'listen',sampleId.current+'l',previous.total);
      }
      skipKey.current='';
      sampleVideo.current=current.video;
      sampleId.current=uuid();
      roomSample.current=roomActiveRef.current;
      if(current.recommended&&!roomSample.current)taste.signal(current.video,'shown',sampleId.current+'h');
    }
    const at = performance.now();
    const elapsed = (at - previous.at) / 1000;
    const delta = time - previous.time;
    const same = current.key === previous.key;
    // Only forward progress between two playing samples counts as real listening.
    const added = same && playing && previous.playing && delta > 0 && delta <= elapsed + 0.15 ? delta : 0;
    const total = (same ? previous.total : 0) + added;
    const counted = same && previous.counted;
    listenSample.current = { key: current.key, videoId: current.video.id, time, at, total, counted, playing, duration };
    if (added > 0) trackListening(current.video, added);
    if (!counted && duration > 0 && total >= Math.min(30, duration / 2)) {
      listenSample.current.counted = true;
      trackPlay(current.video);
      if(!roomSample.current) taste.signal({...current.video,duration},'play',sampleId.current);
      const now = Date.now();
      setListens((items) => [{ video: current.video, at: now }, ...items.filter(
        (item) => now - item.at < 30 * 86400_000,
      )].slice(0, 5000));
    }
  }, [current, playing, time, duration]);

  // Never lose the last few seconds of a session to an app switch or reload.
  useEffect(() => {
    const flush = () => flushWrapped();
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
      document.removeEventListener('visibilitychange', flush);
      flushWrapped();
    };
  }, []);
  const topTracks = new Map<string, { video: Video; count: number }>();
  for (const item of listens) {
    if (Date.now() - item.at >= 30 * 86400_000) continue;
    topTracks.set(item.video.id, { video: item.video, count: (topTracks.get(item.video.id)?.count ?? 0) + 1 });
  }
  const playCounts = new Map<string, number>([...topTracks].map(([id, value]) => [id, value.count]));
  const tasteSignals = { likes, playCounts, skips };
  const dailyMix = React.useMemo(()=>buildDailyMix(videos,{likes,skips,playCounts:Object.fromEntries(Object.entries(taste.profile.tracks).map(([id,t])=>[id,t.plays]))},{allowed:allowedRecommendation}),[videos,likes,taste.profile]);
  function tasteWeightOf(item: Video) { return tasteWeight(item, tasteSignals); }
  const [volume, setVolume] = useState(isNative ? 100 : 80);
  const lastVolume = useRef(volume);
  useEffect(() => { if (volume > 0) lastVolume.current = volume; }, [volume]);
  function applyVolume(value: number) {
    const next = Math.max(0, Math.min(isNative ? 300 : 100, value));
    setVolume(next);
    if (isNative) nativeControl('volume', next);
    else player.current?.setVolume?.(next);
  }
  function toggleMute() {
    if (volume > 0) { lastVolume.current = volume; applyVolume(0); }
    else applyVolume(lastVolume.current || 80);
  }
  const [nativeReady, setNativeReady] = useState(false);
  const [playerError, setPlayerError] = useState('');
  const [buffered, setBuffered] = useState(0);
  const [nativeDiag, setNativeDiag] = useState<NativeState | null>(null);
  const [isOnline, setIsOnline] = useState(() => typeof navigator === 'undefined' ? true : navigator.onLine);
  useEffect(() => {
    const on = () => setIsOnline(true), off = () => setIsOnline(false);
    window.addEventListener('online', on); window.addEventListener('offline', off);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', off); };
  }, []);
  const [playbackSettings, setPlaybackSettings] = useState<PlaybackSettings>(loadPlaybackSettings);
  const playbackSettingsRef = useRef(playbackSettings);
  playbackSettingsRef.current = playbackSettings;
  useEffect(() => { savePlaybackSettings(playbackSettings); nativeSetAdaptiveBuffering(playbackSettings.adaptiveBuffering); nativeSetPlaybackPreferences(playbackSettings); }, [playbackSettings]);
  const [storageSettings, setStorageSettings] = useState<StorageSettings>(loadStorageSettings);
  useEffect(() => { saveStorageSettings(storageSettings); }, [storageSettings]);
  const [localMusic, setLocalMusic] = useState<LocalMusicState | null>(null);
  const [smartCache, setSmartCache] = useState<SmartCacheStatus | null>(null);
  const [rejectedLocalMatches, setRejectedLocalMatches] = useState<Record<string, string>>(() => read('spotitube-local-rejected-v1', {}));
  useEffect(() => { write('spotitube-local-rejected-v1', rejectedLocalMatches); }, [rejectedLocalMatches]);
  const refreshLocalMusic = async () => { const state = await nativeLocalMusic(); if (state) setLocalMusic(state); };
  const refreshSmartCache = async () => { const status = await nativeSmartCacheStatus(); if (status) setSmartCache(status); };
  useEffect(() => { if (isNative) { void refreshLocalMusic(); void refreshSmartCache(); } }, []);
  // Native scanners/watchers announce index changes; keep the Local music card current.
  useEffect(() => onNativeEvent('spotitube-local-music', () => { void refreshLocalMusic(); }), []);
  const [diagnosticLog, setDiagnosticLog] = useState<string[]>([]);
  const [copyStatus, setCopyStatus] = useState('');
  useEffect(() => {
    if (!isNative || !playerError) return;
    const stage = ['Preparing song…', 'Buffering…', 'Waiting for internet…'].includes(playerError)
      ? playerError : 'Playback failed';
    setDiagnosticLog((log) => [...log.slice(-39), new Date().toISOString() + ' ' + stage]);
  }, [playerError]);
  const [nowView, setNowView] = useState<'art' | 'lyrics'>('art');
  const [lyricsOpenRequest, setLyricsOpenRequest] = useState(0);
  const [lyricsAttempt, setLyricsAttempt] = useState(0);
  const [audioMode, setAudioMode] = useState(true);
  const audio = useRef<HTMLAudioElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const player = useRef<any>(null);
  const ended = useRef(() => {});

  const video = current?.video;

  /* ---------- loudness normalization ---------- */

  const [normalize, setNormalize] = useState(
    () => read<string>('spotitube-normalize', '1') !== '0',
  );
  useEffect(() => {
    write('spotitube-normalize', normalize ? '1' : '0');
    if (isNative) nativeSetNormalize(normalize);
  }, [normalize]);
  useEffect(() => {
    if (isNative) nativeSetNormalize(read<string>('spotitube-normalize', '1') !== '0');
  }, []);

  /* ---------- sleep timer, speed, equalizer, crossfade ---------- */

  const [sleepEndAt, setSleepEndAt] = useState<number | null>(null);
  const [sleepMinutes, setSleepMinutes] = useState(0);
  useEffect(() => {
    if (!sleepEndAt) return;
    const timer = setInterval(() => {
      if (Date.now() >= sleepEndAt) {
        setSleepEndAt(null);
        setSleepMinutes(0);
        player.current?.pauseVideo?.();
        setActionMessage('Sleep timer finished');
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [sleepEndAt]);

  const [speed, setSpeed] = useState<number>(() => read<number>('spotitube-speed', 1));
  useEffect(() => { write('spotitube-speed', speed); }, [speed]);
  useEffect(() => {
    if (isNative) nativeControl('rate', speed);
    else if (audioMode) { if (audio.current) audio.current.playbackRate = speed; }
    else player.current?.setPlaybackRate?.(speed);
  }, [speed, current?.key, audioMode]);

  const [eq, setEq] = useState(() => read('spotitube-eq', { bass: 0, mid: 0, treble: 0 }));
  useEffect(() => {
    write('spotitube-eq', eq);
    nativeSetEqualizer(eq.bass, eq.mid, eq.treble);
  }, [eq]);

  const [crossfade, setCrossfade] = useState<number>(() => read<number>('spotitube-crossfade', 0));
  useEffect(() => {
    write('spotitube-crossfade', crossfade);
    nativeSetCrossfade(crossfade);
  }, [crossfade]);

  /* ---------- offline downloads ---------- */

  async function refreshDownloads() {
    if (!isNative) return;
    const items = await nativeDownloads();
    setOfflineItems(items);
    setDownloads(Object.fromEntries(items.map((item) => [item.id, item.size])));
  }

  const [downloads, setDownloads] = useState<Record<string, number>>({});
  const [downloadJobs, setDownloadJobs] = useState<DownloadJob[]>([]);
  useEffect(() => {
    if (!isNative) return;
    const poll = () => {
      const jobs = nativeDownloadQueue();
      setDownloadJobs(jobs);
      setDownloading(Object.fromEntries(jobs.filter((job) => ['queued', 'preparing', 'downloading'].includes(job.status))
        .map((job) => [job.id, job.total > 0 ? job.received / job.total : 0])));
      refreshDownloads();
    };
    poll();
    const interval = setInterval(poll, 700);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [downloading, setDownloading] = useState<Record<string, number>>({});
  const [offlineItems, setOfflineItems] = useState<OfflineItem[]>([]);

  useEffect(
    () =>
      onNativeEvent<DownloadEvent>('spotitube-download', ({ id, status, progress }) => {
        if (status === 'downloading') {
          setDownloading((map) => ({ ...map, [id]: progress }));
          return;
        }
        setDownloading((map) => {
          const next = { ...map };
          delete next[id];
          return next;
        });
        refreshDownloads();
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  useEffect(() => {
    write(KEYS.videos, videos);
    write(KEYS.likes, likes);
    write(KEYS.history, history);
  }, [videos, likes, history]);
  useEffect(() => {
    write(KEYS.recent, recentVideos);
  }, [recentVideos]);

  useEffect(() => {
    if (!isNative) return;
    const update = () => {
      const state = nativeState();
      if (state && typeof state.volume === 'number') setVolume(state.volume);
    };
    update();
    const timer = setInterval(update, 350);
    return () => clearInterval(timer);
  }, []);

  /* ---------- local playlists ---------- */

  const [playlists, setPlaylists] = useState<Playlist[]>(loadPlaylists);
  // Latest-library snapshot for async sync merges (state closures go stale over the await).
  const libraryRef = useRef({ likes, history, recent: recentVideos, playlists });
  libraryRef.current = { likes, history, recent: recentVideos, playlists };
  const [selectedListId, setSelectedListId] = useState<string | null>(null);
  useEffect(() => setEditingTracks(false), [page, selectedListId]);
  const [name, setName] = useState('');
  const [pick, setPick] = useState<Video>();
  const [actionMessage, setActionMessage] = useState('');
  useEffect(() => {
    if (!actionMessage) return;
    const timeout = setTimeout(() => setActionMessage(''), 3000);
    return () => clearTimeout(timeout);
  }, [actionMessage]);
  const [destination, setDestination] = useState('');
  const [destinationName, setDestinationName] = useState('');
  useEffect(() => {
    write(KEYS.playlists, playlists);
  }, [playlists]);

  // Stamp edited playlists so sync merging can tell which side renamed/edited last.
  const playlistSignatures = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    const previous = playlistSignatures.current;
    const current = new Map(playlists.map((item) => [item.id, item.name + '|' + item.ids.join(',')]));
    const changedIds = new Set(playlists
      .filter((item) => previous.get(item.id) !== undefined && previous.get(item.id) !== current.get(item.id))
      .map((item) => item.id));
    playlistSignatures.current = current;
    if (!changedIds.size) return;
    const now = Date.now();
    setPlaylists((items) => items.map((item) => changedIds.has(item.id) ? { ...item, updatedAt: now } : item));
  }, [playlists]);

  const selectedList = playlists.find((playlist) => playlist.id === selectedListId);

  /* ---------- local music matching + Offline Mix (plan §6/§8) ---------- */
  const libraryVideoById = new Map<string, Video>();
  for (const v of [...videos, ...recentVideos]) libraryVideoById.set(v.id, v);
  for (const item of offlineItems) if (!libraryVideoById.has(item.id)) libraryVideoById.set(item.id, { id: item.id, title: item.title, author_name: item.author_name, thumbnail_url: item.thumbnail_url });
  const localMatchSuggestions = (localMusic?.recordings || []).map((rec) => {
    const matchedVideoId = localMusic?.matches?.[rec.id];
    const rejected = rejectedLocalMatches[rec.id];
    const suggestions = matchedVideoId || rejected ? [] : suggestMatches(
      { id: rec.id, path: rec.path || rec.uri || rec.id, title: rec.title, artist: rec.artist || '', durationSec: rec.durationSec },
      [...libraryVideoById.values()].filter((v) => v.id !== rec.id).map((v) => ({ ...v, artist: v.author_name })),
      1,
    );
    return { rec: { ...rec, artist: rec.artist || '' }, matchedVideoId, matchedVideo: matchedVideoId ? libraryVideoById.get(matchedVideoId) : undefined, suggestion: suggestions[0] };
  });
  // Auto-associate at >=90% confidence; lower confidence stays a suggestion.
  useEffect(() => {
    if (!localMusic) return;
    for (const row of localMatchSuggestions) {
      if (!row.matchedVideoId && row.suggestion?.result.decision === 'auto') {
        void nativeSetLocalMatch(row.rec.id, row.suggestion.video.id).then(refreshLocalMusic);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localMusic?.matches, libraryVideoById.size]);
  const offlineMixVideos: Video[] = (() => {
    const byId = new Map<string, Video>();
    for (const item of offlineItems) byId.set(item.id, { id: item.id, title: item.title, author_name: item.author_name, thumbnail_url: item.thumbnail_url });
    for (const [videoId, localId] of Object.entries(localMusic?.matches || {})) {
      const video = libraryVideoById.get(videoId);
      if (video && !byId.has(localId)) byId.set(localId, video);
    }
    for (const rec of localMusic?.recordings || []) {
      if (!byId.has(rec.id)) byId.set(rec.id, { id: rec.id, title: rec.title, author_name: rec.artist || '', thumbnail_url: '', duration: rec.durationSec });
    }
    const ids = buildOfflineMix([...byId.keys()].map((id) => ({
      id,
      available: true,
      recentlyPlayed: recentVideos.some((v) => v.id === id) || history.includes(id),
      stats: (() => {
        const track = taste.profile.tracks[id];
        return {
          plays: track?.plays, seconds: track?.seconds, skips: track?.skips,
          lastPlayedAt: track?.last,
          liked: likes.includes(id),
          inPlaylist: playlists.some((p) => p.ids.includes(id)),
        };
      })(),
    })), 30);
    const seenVideos = new Set<string>();
    return ids.map((id) => byId.get(id)).filter((v): v is Video => {
      if (!v || seenVideos.has(v.id)) return false;
      seenVideos.add(v.id);
      return true;
    });
  })();
  // Smart Cache allowance enforcement (automatic copies only; manual downloads protected).
  useEffect(() => {
    if (!isNative || !storageSettings.autoCleanup) return;
    const scores: Record<string, number> = {};
    for (const entry of smartCache?.entries || []) {
      const track = taste.profile.tracks[entry.id];
      scores[entry.id] = retentionScore({
        plays: track?.plays, seconds: track?.seconds, skips: track?.skips, lastPlayedAt: track?.last,
        liked: likes.includes(entry.id), inPlaylist: playlists.some((p) => p.ids.includes(entry.id)),
      });
    }
    if (Object.keys(scores).length) void nativeEnforceSmartCache(storageSettings.cacheLimitBytes, scores, storageSettings.minFreeBytes).then(refreshSmartCache);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageSettings.cacheLimitBytes, storageSettings.autoCleanup, smartCache?.entries.length]);
  const playlistContext = useRef<string | undefined>(undefined);
  const [resumeLists, setResumeLists] = useState<Record<string, { videoId: string; seconds: number }>>(
    () => read('spotitube-playlist-resume', {}),
  );
  useEffect(() => {
    const id = playlistContext.current;
    if (!id || !current || !playing || time < 1) return;
    setResumeLists((items) => {
      const seconds = Math.floor(time / 5) * 5;
      if (items[id]?.videoId === current.video.id && items[id]?.seconds === seconds) return items;
      return { ...items, [id]: { videoId: current.video.id, seconds } };
    });
  }, [current, playing, time]);
  useEffect(() => { write('spotitube-playlist-resume', resumeLists); }, [resumeLists]);
  const [listQuery, setListQuery] = useState('');
  const [listSort, setListSort] = useState('manual');
  const [listSelection, setListSelection] = useState<number[]>([]);
  const selectionHold = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const selectionStart = useRef({ x: 0, y: 0 });
  const suppressSelectionClick = useRef(false);
  function cancelSelectionHold() {
    clearTimeout(selectionHold.current);
    selectionHold.current = undefined;
  }
  useEffect(() => cancelSelectionHold, [selectedListId]);
  useEffect(() => { setListSelection([]); }, [selectedListId, selectedList?.ids, listQuery, listSort]);
  useEffect(() => { setListQuery(''); setListSort('manual'); }, [selectedListId]);

  /* ---------- YouTube playlists (web sign-in + Android import) ---------- */

  const [youtubePlaylists, setYoutubePlaylists] = useState<PlaylistRef[]>([]);
  const [syncError, setSyncError] = useState(
    SYNC_ERRORS[new URLSearchParams(location.search).get('youtube') || ''] || '',
  );

  useEffect(() => {
    if (isNative) return;
    fetch('/api/youtube/playlists')
      .then(async (response) => {
        if (response.ok) setYoutubePlaylists(await response.json());
        else if (response.status !== 401) setSyncError('Could not load YouTube playlists.');
      })
      .catch(() => setSyncError('Could not load YouTube playlists.'));
  }, []);

  const [playlist, setPlaylist] = useState<PlaylistRef>();
  const [playlistTracks, setPlaylistTracks] = useState<Video[]>([]);
  const [playlistStatus, setPlaylistStatus] = useState('');

  useEffect(() => {
    if (!playlist) return;
    const request = new AbortController();
    setPlaylistTracks([]);
    setPlaylistStatus('Loading playlist…');
    fetch('/api/youtube/playlist-items?id=' + encodeURIComponent(playlist.id), {
      signal: request.signal,
    })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw Error(data.error);
        if (!request.signal.aborted) {
          setPlaylistTracks(data);
          setPlaylistStatus(data.length ? '' : 'No available videos in this playlist.');
        }
      })
      .catch((issue) => {
        if (!request.signal.aborted) setPlaylistStatus(issue.message || 'Could not load this playlist.');
      });
    return () => request.abort();
  }, [playlist]);

  /* ---------- search ---------- */

  const [matches, setMatches] = useState<Video[]>([]);
  const [searchStatus, setSearchStatus] = useState('');
  const [results, setResults] = useState<Video[]>([]);
  const [searchMessage, setSearchMessage] = useState('');
  const searchRequest = useRef(0);

  useEffect(
    () =>
      onNativeEvent<SearchEvent>('spotitube-search', ({ request, videos: found }) => {
        if (request !== searchRequest.current) return;
        const visible = (found || []).filter(allowedRecommendation);
        setMatches(visible);
        setSearchStatus(
          !found ? 'YouTube search failed. Try again.' : visible.length ? '' : 'No matching videos. Try All videos or review your blocked items in Settings.',
        );
      }),
    [],
  );

  /* ---------- radio ---------- */

  const [radioSeed, setRadioSeed] = useState<string | null>(null);
  const [radioLoading, setRadioLoading] = useState(false);
  const radioRequest = useRef<AbortController|null>(null);
  const radioSeeds = useRef(new Set<string>());
  const pendingAdvance = useRef(false);
  const nativeEndedRef = useRef(false);
  const radioActive=useRef(false);
  const originalOrder=useRef<string[]>([]);
  const upcomingRef=useRef<(v:Video)=>void>(()=>{});
  function replaceUpcoming(items:Entry[]){
    queueRef.current=items;
    setQueue(items);
    if(current && isNative)nativeUpcoming(items,current.key);
  }
  function loadRadio(seed:Video){upcomingRef.current(seed);}
  function startRadio(target:Video) {
    if(roomActiveRef.current){roomAddRef.current([target],{jumpWhenHost:true});return;}
    if(!options.radio){setActionMessage('Enable Radio in recommendation settings.');return;}
    stopRadio();
    setSmart(false);toggleShuffle(false);
    radioActive.current=true;
    setRadioSeed(target.id);
    playEntries([entry(target)],0);
  }
  function stopRadio(){
    pendingAdvance.current=false;
    radioActive.current=false;
    radioRequest.current?.abort();
    radioRequest.current=null;
    radioSeeds.current.clear();
    setRadioSeed(null);setRadioLoading(false);
  }
  useEffect(()=>()=>radioRequest.current?.abort(),[]);

  useEffect(() => {
    if (!pendingAdvance.current || !current || room.inRoom) return;
    const index = queue.findIndex((item) => item.key === current.key);
    if (index >= 0 && index + 1 < queue.length) {
      pendingAdvance.current = false;
      playEntries(queue, index + 1);
    }
  }, [queue, current]);

  useEffect(() => {
    if (roomActiveRef.current) return;
    if (isNative && !editableQueue) return;
    const index = queue.findIndex((item) => item.key === current?.key);
    const removed = queue.filter((item, offset) => offset > index && item.recommended && !allowedRecommendation(item.video));
    if (!removed.length) return;
    const keys = new Set(removed.map((item) => item.key));
    replaceUpcoming(queue.filter((item) => !keys.has(item.key)));
  }, [blockedVideos, blockedChannels, editableQueue, queue, current?.key]);

  const queueRef = useRef(queue);
  const currentRef = useRef(current);
  // Listen Together bridges for code that runs before the room hook exists.
  const roomActiveRef = useRef(false);
  const roomHoldRef = useRef(false);
  const roomBypassRef = useRef(false);
  const roomAddRef = useRef<(videos: Video[], options?: AddSongsOptions) => boolean>(() => false);

  /* ---------- Supabase sync ---------- */

  const [syncEmail, setSyncEmail] = useState('');
  const [syncPassword, setSyncPassword] = useState('');
  const [syncSession, setSyncSession] = useState<Session | null>(null);
  const playbackReporting = usePlaybackReporting(syncSession?.user.id);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncStatus, setSyncStatus] = useState('');
  const [syncMessage, setSyncMessage] = useState('');
  const [recovery, setRecovery] = useState(recoveryLink);
  const [newPassword, setNewPassword] = useState('');
  const [resume, setResume] = useState<ResumePosition | null>(null);
  const timeRef = useRef(0);
  const playingRef = useRef(false);
  const syncSessionRef = useRef<Session | null>(null);
  const resumeRef = useRef<ResumePosition | null>(null);
  const pushTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    timeRef.current = time;
  }, [time]);
  useEffect(() => {
    playingRef.current = playing;
  }, [playing]);
  useEffect(() => {
    syncSessionRef.current = syncSession;
  }, [syncSession]);

  useEffect(() => {
    let active = true;
    currentSession().then((session) => {
      if (!active) return;
      setSyncSession(session);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active) return;
      setSyncSession(session);
      if (event === 'SIGNED_OUT') stopPlaybackReporting();
      if (event === 'PASSWORD_RECOVERY') setRecovery(true);
    });
    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    setSyncMessage('');
    if (!syncSession) {
      setSyncStatus('');
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        setSyncStatus('Syncing…');
        const remote = await pullState(syncSession.user.id);
        if (cancelled) return;
        if (remote) {
          // Merge instead of overwriting: edits made on another device while
          // this one was offline survive (rules in sync-merge.ts).
          const merged = mergeSyncState(
            { ...libraryRef.current, resume: resumeRef.current },
            remote,
          );
          like(merged.likes);
          remember(merged.history);
          setRecentVideos(merged.recent);
          setPlaylists(merged.playlists);
          if (remote.playbackPrefs) setPlaybackSettings((s) => ({ ...s, ...remote.playbackPrefs }));
          const stamp = await pushState(syncSession.user.id, { ...merged, playbackPrefs: remote.playbackPrefs ?? playbackSettingsRef.current });
          if (!cancelled) rememberStamp(stamp);
          setSyncStatus('Synced');
          if (merged.resume) setResume(merged.resume);
        } else {
          // Remote is empty: push, don't lose local work.
          const stamp = await pushState(syncSession.user.id, {
            ...libraryRef.current,
            resume: resumeRef.current,
            playbackPrefs: playbackSettingsRef.current,
          });
          if (!cancelled) rememberStamp(stamp);
          setSyncStatus('Synced');
        }
      } catch {
        if (!cancelled) setSyncStatus('Sync unavailable — library still works offline');
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncSession?.user?.id]);

  async function pushNow(session: Session | null = syncSessionRef.current) {
    if (!session) return;
    try {
      const stamp = await pushState(session.user.id, {
        ...libraryRef.current,
        resume: resumeRef.current,
        playbackPrefs: playbackSettingsRef.current,
      });
      rememberStamp(stamp);
      setSyncStatus('Synced');
    } catch {
      setSyncStatus('Sync unavailable — library still works offline');
    }
  }

  // Debounce library changes into a single push.
  useEffect(() => {
    if (!syncSession) return;
    if (pushTimer.current) clearTimeout(pushTimer.current);
    pushTimer.current = setTimeout(() => pushNow(), 2500);
    return () => {
      if (pushTimer.current) clearTimeout(pushTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [likes, history, recentVideos, playlists, syncSession, playbackSettings]);

  // Keep the remote "resume position" fresh while listening.
  useEffect(() => {
    const timer = setInterval(() => {
      if (!playingRef.current || !currentRef.current || !syncSessionRef.current) return;
      const v = currentRef.current.video;
      resumeRef.current = {
        id: v.id,
        title: v.title,
        author_name: v.author_name,
        thumbnail_url: v.thumbnail_url,
        time: Math.floor(timeRef.current),
        at: Date.now(),
      };
      pushNow(syncSessionRef.current);
    }, 15000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submitSync(mode: 'signin' | 'signup') {
    const email = syncEmail.trim();
    if (!email || !syncPassword) return;
    setSyncBusy(true);
    setSyncMessage('');
    const failure =
      mode === 'signin' ? await signIn(email, syncPassword) : await signUp(email, syncPassword);
    setSyncBusy(false);
    if (failure) {
      setSyncMessage(failure);
      return;
    }
    if (mode === 'signup') setSyncMessage('Account created. Signed in and syncing.');
  }

  /* ---------- Listen Together room ---------- */

  const room = useRoom({
    getState: () => {
      if (isNative) {
        const state = nativeState();
        return {
          key: state?.key || currentRef.current?.key || null,
          time: state?.time ?? timeRef.current,
          playing: Boolean(state?.playing),
          loading: Boolean(state?.loading || state?.preparing),
          duration: state?.duration,
        };
      }
      return { key: currentRef.current?.key || null, time: timeRef.current, playing: playingRef.current, loading: false, duration };
    },
    playQueueAt: (entries: RoomEntry[], index: number, positionSec: number, autoplay: boolean) => {
      const items = entries.map((entry) => ({ key: entry.key, video: entry.video }));
      roomBypassRef.current = true;
      try {
        playEntries(items, index, positionSec);
      } finally {
        roomBypassRef.current = false;
      }
      if (!autoplay) window.setTimeout(() => player.current?.pauseVideo?.(), 600);
    },
    applyQueue: (entries: RoomEntry[]) => {
      const next = entries.map((entry) => ({ key: entry.key, video: entry.video }));
      // Personal hold: track the room queue in React only. Touching the native
      // queue here could restart playback (playQueue always plays); resuming
      // rebuilds/resyncs from the host beat instead.
      if (roomHoldRef.current) {
        setQueue(next);
        return;
      }
      const prev = queueRef.current;
      if (isNative && currentRef.current) {
        const prevIdx = prev.findIndex((item) => item.key === currentRef.current?.key);
        const nextIdx = next.findIndex((item) => item.key === currentRef.current?.key);
        if (prevIdx >= 0 && nextIdx >= 0) {
          const prevKeys = new Set(prev.map((item) => item.key));
          const nextKeys = new Set(next.map((item) => item.key));
          const commonPrev = prev.filter((item) => nextKeys.has(item.key)).map((item) => item.key);
          const commonNext = next.filter((item) => prevKeys.has(item.key)).map((item) => item.key);
          const sameOrder = commonPrev.length === commonNext.length && commonPrev.every((key, offset) => key === commonNext[offset]);
          const added = next.filter((item) => !prevKeys.has(item.key));
          const appended = !added.length || next.slice(next.length - added.length).every((item, offset) => item.key === added[offset].key);
          if (!sameOrder || !appended) {
            nativePlayQueue(next, nextIdx, timeRef.current * 1000);
          } else {
            prev.slice(prevIdx + 1).forEach((item) => {
              if (!nextKeys.has(item.key)) nativeEditQueue(item.key, 0);
            });
            if (added.length) nativeEnqueue(added);
          }
        }
      }
      setQueue(next);
    },
    seek: (seconds: number) => {
      setTime(seconds);
      player.current?.seekTo(seconds);
    },
    play: () => player.current?.playVideo?.(),
    pause: () => player.current?.pauseVideo?.(),
  }, (message) => setActionMessage(message));
  roomActiveRef.current = room.inRoom;
  roomHoldRef.current = room.personalHold;
  roomAddRef.current = room.addSongs;

  const createRoom = (name: string) => {
    stopRadio();
    room.createRoom(name);
  };
  const joinRoom = (code: string, name: string) => {
    stopRadio();
    room.joinRoom(code, name);
  };

  // The host broadcasts an immediate beat on track/play-state changes;
  // the regular 2s heartbeat covers everything else.
  useEffect(() => {
    if (room.isHost) room.notifyTransport();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, current?.key, room.isHost, room.inRoom]);

  /* ---------- artist pages ---------- */

  const [artistData, setArtistData] = useState<ArtistInfo | null>(null);
  const [artistStatus, setArtistStatus] = useState('');
  const artistRequest = useRef(0);

  useEffect(
    () =>
      onNativeEvent<ArtistEvent>('spotitube-artist', ({ request, artist }) => {
        if (request !== artistRequest.current) return;
        setArtistData(artist);
        setArtistStatus(artist ? '' : 'Could not load this artist right now.');
      }),
    [],
  );

  function goToArtist(channelUrl?: string) {
    if (!channelUrl || !isNative) return;
    setArtistData(null);
    setArtistStatus('Loading channel…');
    navigate('Artist');
    const request = ++artistRequest.current;
    nativeArtist(channelUrl, request);
  }

  const followsKey=followedArtists.map(item=>item.key).join('|');
  const followFetchKey = useRef('');
  useEffect(() => {
    const key = followedArtists.map((item) => item.key).join('|');
    if (!followedArtists.length) { followFetchKey.current = ''; setFollowedUploads([]); return; }
    if (!isNative || followFetchKey.current === key) return;
    followFetchKey.current = key;
    let active = true;
    void (async () => {
      const results = await Promise.all(followedArtists.slice(0, 5).map((item) =>
        fetchArtist(item.channel_url).then((info) => info?.uploads.slice(0, 4) ?? []).catch(() => [] as Video[])));
      if (active) setFollowedUploads(results.flat());
    })();
    return () => { active = false; };
  }, [followsKey]);

  function toggleFollowCurrentArtist() {
    if (!artistData?.channel_url) return;
    const channelUrl = artistData.channel_url;
    const id=channelKeyOf({channel_url:channelUrl});
    taste.change('follow:'+id, followedArtists.some(i=>i.key===id)?null:{
      key: channelKeyOf({ channel_url: channelUrl }),
      name: artistData.name,
      channel_url: channelUrl,
      avatar_url: artistData.avatar_url || undefined,
      followedAt: Date.now(),
    });
  }
  useEffect(() => {
    queueRef.current = queue;
    currentRef.current = current;
  });

  /**
   * Replace the queue and play position. Native owns playback state from here:
   * the bridge resolves the whole queue (offline files preferred) and hands
   * ExoPlayer a growing playlist so track-to-track is gapless.
   */
  function playEntries(items: Entry[], index: number, position = 0, context?: string) {
    if (!items.length) return;
    if (room.inRoom && !roomBypassRef.current) {
      const roomKeys = new Set(room.queue.map((entry) => entry.key));
      if (!items.every((item) => roomKeys.has(item.key))) {
        const selected = items[Math.max(0, Math.min(items.length - 1, index))];
        room.addSongs(items.map((item) => item.video), { jumpWhenHost: true, jumpToVideoId: selected.video.id });
        return;
      }
      if (!room.isHost) {
        setActionMessage(`Following ${room.hostName || 'the host'} — they control playback`);
        return;
      }
    }
    playlistContext.current = context ?? (page === 'My playlist' ? selectedListId ?? undefined : undefined);
    const selected = items[Math.max(0, Math.min(items.length - 1, index))];
    queueRef.current=items;
    currentRef.current=selected;
    setQueue(items);
    setRecentVideos((recent) => [selected.video, ...recent.filter((v) => v.id !== selected.video.id)].slice(0, 20));
    select(selected);
    setTime(0);
    setDuration(0);
    setPlaying(false);
    setPlayerError('');
    remember((ids) => [selected.video.id, ...ids.filter((id) => id !== selected.video.id)].slice(0, 30));
    if (isNative) nativePlayQueue(items, items.indexOf(selected), position * 1000);
  }

  // Web-only single-item helper (native path goes through playEntries).
  function start(item: Entry) {
    if (room.inRoom && !roomBypassRef.current) {
      const roomIndex = room.queue.findIndex((entry) => entry.key === item.key);
      if (roomIndex < 0) room.addSongs([item.video], { jumpWhenHost: true });
      else if (room.isHost) playEntries(room.queue.map((entry) => ({ key: entry.key, video: entry.video })), roomIndex);
      else setActionMessage(`Following ${room.hostName || 'the host'} — they control playback`);
      return;
    }
    if (isNative) {
      const index = queueRef.current.findIndex((row) => row.key === item.key);
      if (index >= 0) playEntries(queueRef.current, index);
      else playEntries([item], 0);
      return;
    }
    setRecentVideos((items) => [item.video, ...items.filter((v) => v.id !== item.video.id)].slice(0, 20));
    select(item);
    setTime(0);
    setDuration(0);
    setPlaying(false);
    setPlayerError('');
    remember((ids) => [item.video.id, ...ids.filter((id) => id !== item.video.id)].slice(0, 30));
  }

  function step(direction: number, automatic = false) {
    if (room.inRoom && !room.isHost && !automatic) return;
    if(!automatic && direction>0 && !room.inRoom && current && !playerError &&
      queueRef.current.findIndex(item=>item.key===current.key)<queueRef.current.length-1) skipKey.current=current.key;
    const effectiveRepeat = room.inRoom ? 0 : repeat;
    if (isNative) {
      if (!automatic) nativeControl(direction > 0 ? 'next' : 'prev');
      return;
    }
    if (!current) return;
    if (automatic && effectiveRepeat === 2) {
      player.current?.seekTo(0, true);
      player.current?.playVideo();
      return;
    }
    const index = queue.findIndex((item) => item.key === current.key);
    const next =
      queue[index + direction] ||
      (effectiveRepeat === 1 && queue.length ? queue[(index + direction + queue.length) % queue.length] : undefined);
    if (next?.key === current.key) {
      player.current?.seekTo(0, true);
      player.current?.playVideo();
    } else if (next) start(next);
    else if (automatic && (radioSeed || autoplayRef.current)) {
      const last = queue[queue.length - 1];
      const seed = radioSeed ? last?.video : current.video;
      if (seed) {
        pendingAdvance.current = true;

        radioSeeds.current.clear();
        loadRadio(seed);
      }
    }
  }

  useEffect(() => {
    if (isNative) nativeSetRepeat(room.inRoom ? 0 : repeat);
  }, [repeat, room.inRoom]);

  ended.current = () => step(1, true);

  useEffect(() => {
    if (!current) return;
    if (isNative) {
      player.current = {
        playVideo: () => nativeControl('play'),
        pauseVideo: () => nativeControl('pause'),
        seekTo: (seconds: number) => nativeControl('seek', seconds),
        setVolume: (value: number) => nativeControl('volume', value),
      };
      setPlaying(false);
      setTime(0);
      setDuration(0);
      setPlayerError('');
      setNativeReady(false);
      // playEntries already handed the queue to the bridge; nothing to load here.

      const poll = setInterval(() => {
        const state = nativeState();
        if (!state) return;
        // Follow the native playlist: track changes on gapless auto-advance.
        if (state.key && currentRef.current?.key !== state.key) {
          const tracked = queueRef.current.find((row) => row.key === state.key);
          if (tracked) {
            setRecentVideos((items) => [
              tracked.video,
              ...items.filter((v) => v.id !== tracked.video.id),
            ].slice(0, 20));
            select(tracked);
            setPlayerError('');
            remember((ids) => [
              tracked.video.id,
              ...ids.filter((id) => id !== tracked.video.id),
            ].slice(0, 30));
          }
        }
        setNativeReady(!state.loading && Boolean(state.duration) && !state.error);
        setPlaying(Boolean(state.playing));
        setTime(state.time || 0);
        setDuration(state.duration || 0);
        setEditableQueue(Boolean(state.editableQueue));
        setBuffered(state.buffered ?? 0);
        setNativeDiag(state);
        setPlayerError(state.error || (state.preparing ? 'Preparing song…' : state.loading
          ? (navigator.onLine ? 'Buffering…' : 'Waiting for internet…') : ''));
        // Native players end their own queue; autoplay continues with radio.
        if (state.ended && !nativeEndedRef.current) {
          nativeEndedRef.current = true;
          const seedVideo = currentRef.current?.video;
          if ((autoplayRef.current||radioActive.current) && !roomActiveRef.current && seedVideo) {
            pendingAdvance.current = true;
            if (radioRequest.current) return;
            radioSeeds.current.clear();
            loadRadio(seedVideo);
          }
        } else if (!state.ended) nativeEndedRef.current = false;
      }, 350);

      return () => {
        clearInterval(poll);
        player.current = null;
      };
    }

    if (audioMode) {
      const element = audio.current;
      if (!element) return;
      const request = new AbortController();
      const update = () => {
        setTime(element.currentTime);
        setDuration(Number.isFinite(element.duration) ? element.duration : 0);
      };
      const sync = () => setPlaying(!element.paused);
      const advance = () => ended.current();
      const failed = () => setPlayerError('This audio stream could not play. Try Video mode.');
      const listeners: Record<string, () => void> = {
        timeupdate: update,
        durationchange: update,
        play: sync,
        pause: sync,
        ended: advance,
        error: failed,
      };
      Object.entries(listeners).forEach(([event, listener]) => element.addEventListener(event, listener));
      element.volume = volume / 100;
      player.current = {
        playVideo: () => element.play().catch(failed),
        pauseVideo: () => element.pause(),
        seekTo: (seconds: number) => {
          element.currentTime = seconds;
        },
        setVolume: (value: number) => {
          element.volume = value / 100;
        },
      };
      setPlayerError('');
      setTime(0);
      setDuration(0);
      setPlaying(false);
      fetchAudioStream(current.video.id)
        .then(async (stream) => {
          if (request.signal.aborted) return;
          element.src = stream;
          await element.play().catch(() => {});
        })
        .catch((issue) => {
          if (!request.signal.aborted) setPlayerError(issue.message);
        });
      return () => {
        request.abort();
        Object.entries(listeners).forEach(([event, listener]) => element.removeEventListener(event, listener));
        element.pause();
        element.removeAttribute('src');
        element.load();
        player.current = null;
      };
    }

    const api = window as any;
    let disposed = false;
    let instance: any;
    const connect = () => {
      if (disposed || !frame.current || player.current) return;
      instance = player.current = new api.YT.Player(frame.current, {
        events: {
          onReady: ({ target }: any) => {
            target.setVolume(volume);
            if (!document.hidden) target.playVideo();
          },
          onStateChange: ({ data, target }: any) => {
            setPlaying(data === 1);
            if (data === 1 && document.hidden) target.pauseVideo();
            if (data === 0 && !document.hidden) ended.current();
          },
          onError: ({ data }: { data: number }) => {
            setPlaying(false);
            setPlayerError(
              data === 153
                ? 'YouTube could not identify Spotitube. Open the app in Chrome or Edge and try again.'
                : data === 101 || data === 150
                  ? 'The uploader does not allow this video to play in embedded players.'
                  : data === 100
                    ? 'This video is private or has been removed.'
                    : 'YouTube could not play this video (error ' + data + ').',
            );
          },
          onAutoplayBlocked: () => setPlaying(false),
        },
      });
    };
    if (api.YT?.Player) connect();
    else {
      api.onYouTubeIframeAPIReady = connect;
      if (!document.querySelector('script[data-youtube]')) {
        const script = document.createElement('script');
        script.src = 'https://www.youtube.com/iframe_api';
        script.dataset.youtube = '';
        document.head.append(script);
      }
    }
    const ticker = setInterval(() => {
      const instance = player.current;
      if (instance?.getCurrentTime) {
        setTime(instance.getCurrentTime() || 0);
        setDuration(instance.getDuration() || 0);
      }
    }, 350);
    const pause = () => {
      if (document.hidden) player.current?.pauseVideo?.();
    };
    document.addEventListener('visibilitychange', pause);
    return () => {
      disposed = true;
      clearInterval(ticker);
      document.removeEventListener('visibilitychange', pause);
      instance?.destroy?.();
      player.current = null;
    };
  }, [current?.key, audioMode]);

  function playPlaylist(list: Video[], random: boolean) {
    if (room.inRoom) {
      if (room.isHost) room.replaceQueue(random ? weightedShuffle(list, tasteWeightOf) : list);
      else room.addSongs(list);
      return;
    }
    stopRadio();
    setSmart(false);
    const original=list.map(entry);
    originalOrder.current=original.map(i=>i.key);
    const items = random ? shuffled(original) : original;
    if (!items.length) return;
    toggleShuffle(random);
    playEntries(items, 0);
  }

  function changeShuffle() {
    if (room.inRoom) {
      setActionMessage(room.isHost ? 'Shuffle is off while listening together' : `Following ${room.hostName || 'the host'} — they control playback`);
      return;
    }
    const index=queue.findIndex(i=>i.key===current?.key);
    const past=queue.slice(0,index+1);
    const remaining=queue.slice(index+1);
    if(!shuffle){
      originalOrder.current=queue.map(i=>i.key);
      const bag=shuffled(remaining.filter(i=>!i.manual&&!i.recommended));
      replaceUpcoming([...past,...remaining.map(i=>i.manual||i.recommended?i:bag.pop()!)]);
      toggleShuffle(true);
      setActionMessage('Shuffle on');
    }else if(!smart&&options.smart){
      setSmart(true);
      setActionMessage('Smart Shuffle · a discovery every '+options.interval+' songs');
    }else{
      const order=new Map(originalOrder.current.map((id,n)=>[id,n]));
      const clean=remaining.filter(i=>i.origin!=='smart');
      const sorted=clean.filter(i=>!i.manual&&!i.recommended).sort((a,b)=>(order.get(a.key)??Infinity)-(order.get(b.key)??Infinity));
      replaceUpcoming([...past,...clean.map(i=>i.manual||i.recommended?i:sorted.shift()!)]);
      toggleShuffle(false);setSmart(false);
      setActionMessage('Shuffle off');
    }
  }

  function playVideo(item: Video, list: Video[], position?: number) {
    if (room.inRoom) {
      room.addSongs([item], { jumpWhenHost: true, jumpToVideoId: item.id });
      return;
    }
    stopRadio();
    if(current?.video.id===item.id)taste.signal(item,'replay');
    if(page==='Search')taste.signal(item,'search');
    const items = list.map(entry);
    originalOrder.current=items.map(i=>i.key);
    const selected =
      (position === undefined ? undefined : items[position]) ??
      items.find((row) => row.video.id === item.id) ??
      entry(item);
    const ordered = shuffle
      ? [selected, ...shuffled(items.filter((row) => row.key !== selected.key))]
      : items.length
        ? items
        : [selected];
    playEntries(ordered, Math.max(0, ordered.indexOf(selected)));
  }

  async function shareText(title: string, url: string) {
    if (navigator.share) {
      try { await navigator.share({ title, url }); return; }
      catch (shareError) { if ((shareError as Error)?.name === 'AbortError') return; }
    }
    try { await navigator.clipboard.writeText(url); setActionMessage('Link copied'); }
    catch { setActionMessage(url); }
  }
  function shareTrack(item: Video) { void shareText(item.title, trackShareUrl(item)); }
  function sharePlaylist(target: Playlist, tracks: Video[]) {
    void shareText(target.name, location.href.split(/[?#]/)[0] + '?share=' + encodeSharePlaylist(target.name, tracks));
  }

  // A shared-playlist link (?share=…) imports once on load, then is stripped.
  useEffect(() => {
    const encoded = new URLSearchParams(location.search).get('share');
    if (!encoded) return;
    window.history.replaceState({}, '', location.pathname);
    const payload = decodeSharePlaylist(encoded);
    if (!payload) return;
    save((items) => {
      const known = new Set(items.map((item) => item.id));
      return [...items, ...payload.videos.filter((item) => !known.has(item.id))];
    });
    const sharedIds = payload.videos.map((item) => item.id);
    setPlaylists((items) => {
      if (items.some((item) => item.name === payload.name && item.ids.join(',') === sharedIds.join(','))) return items;
      return [...items, withPlaylistIds({ id: uuid(), name: payload.name, ids: sharedIds }, sharedIds, Date.now())];
    });
    setActionMessage('Playlist added from shared link');
    navigate('Library');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function favorite(target: Video) {
    save((list) => (list.some((item) => item.id === target.id) ? list : [target, ...list]));
    like((ids) =>
      ids.includes(target.id) ? ids.filter((value) => value !== target.id) : [target.id, ...ids],
    );
  }

  function saveVideo(target: Video) {
    if (!videos.some((item) => item.id === target.id)) {
      setAdded((items) => ({ ...items, [target.id]: Date.now() }));
    }
    save((items) => (items.some((item) => item.id === target.id) ? items : [target, ...items]));
  }

  async function add(event: React.FormEvent) {
    event.preventDefault();
    fail('');
    loading(true);
    try {
      const link = new URL(url.trim());
      const id =
        link.hostname === 'youtu.be'
          ? link.pathname.split('/')[1]
          : ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'].includes(link.hostname)
            ? link.searchParams.get('v') || (link.pathname.startsWith('/shorts/') ? link.pathname.split('/')[2] : null)
            : null;
      if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) throw Error();
      const item = await fetchMetadata(id);
      const list = [item, ...videos.filter((v) => v.id !== id)];
      save(list);
      playVideo(item, list);
      setUrl('');
      navigate('Home');
    } catch (issue) {
      fail(
        issue instanceof Error && issue.message.startsWith('YouTube')
          ? issue.message
          : 'Paste a valid YouTube video link.',
      );
    } finally {
      loading(false);
    }
  }

  function rememberSearch(term: string) {
    setRecentSearches((items) => [term, ...items.filter((item) => item.toLowerCase() !== term.toLowerCase())].slice(0, 8));
  }

  function runWebSearch(term: string) {
    setWebSearchBusy(true);
    setResults([]);
    setSearchMessage('Searching YouTube…');
    webSearch(term)
      .then((found) => {
        setResults(found);
        setSearchMessage(found.length ? '' : 'No results found. Try a different spelling or “All videos”.');
      })
      .catch(() => setSearchMessage('YouTube search is unavailable. Check your connection and try again.'))
      .finally(() => setWebSearchBusy(false));
  }

  function runSearch(term: string) {
    const value = term.trim();
    if (!value) return;
    search(value);
    setSearchSubmitted(true);
    rememberSearch(value);
    if (isNative) {
      setMatches([]);
      setSearchStatus('Searching YouTube…');
      nativeSearch(value, ++searchRequest.current, musicSearch);
    } else {
      runWebSearch(value);
    }
  }

  function submitSearch(event: React.FormEvent) {
    event.preventDefault();
    showSearchResults();
    runSearch(query);
  }

  /* ---------- YouTube playlist import (Android) ---------- */

  const [playlistUrl, setPlaylistUrl] = useState('');
  const [importStatus, setImportStatus] = useState('');
  const importDialog = useRef<HTMLDialogElement>(null);
  const importTrigger = useRef<HTMLButtonElement>(null);
  const [importing, setImporting] = useState(false);
  const [spotifyMissed, setSpotifyMissed] = useState<string[]>([]);

  async function transferSpotify(id: string) {
    if (importing) return;
    setImporting(true);
    setSpotifyMissed([]);
    setImportStatus('Reading Spotify playlist…');
    try {
      const source = readSpotifyPlaylist(await spotifyPlaylistHtml(id), id);
      if (!source.tracks.length) throw new Error('Spotify did not expose any songs for this playlist.');
      const { videos: matched, missed, failures } = await matchSpotifyPlaylist(source.tracks, searchImportTrack,
        done => setImportStatus(`Matching songs… ${done} of ${source.tracks.length}`));
      setSpotifyMissed(missed);
      if (!matched.length) throw new Error(failures === source.tracks.length
        ? 'YouTube search could not complete. Try importing again.'
        : 'No confident YouTube matches found. No playlist was created.');
      save(items => {
        const saved = new Map(items.map(video => [video.id, video]));
        for (const video of matched) if (!saved.has(video.id)) saved.set(video.id, video);
        return [...saved.values()];
      });
      setPlaylists(items => [...items, withPlaylistIds(
        { id: uuid(), name: source.name, ids: [] }, matched.map(v => v.id), Date.now(),
      )]);
      setPlaylistUrl('');
      const skipped = source.exposed - source.tracks.length;
      setImportStatus(`Created ${source.name}. Matched ${matched.length} of ${source.tracks.length} songs Spotify made available.${skipped ? ` Skipped ${skipped} unsupported entries.` : ''}${failures ? ` ${failures} searches failed.` : ''}`);
    } catch (error) {
      setImportStatus(error instanceof SyntaxError ? 'Spotify returned an unreadable playlist.' :
        error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : 'Could not transfer this playlist.');
    } finally {
      setImporting(false);
    }
  }

  useEffect(
    () =>
      onNativeEvent<{ id: string; playlist: { name: string; videos: Video[] } | null }>(
        'spotitube-playlist',
        ({ id, playlist: imported }) => {
          setImporting(false);
          if (!imported) {
            setImportStatus('Could not import this playlist. Check that it is public or unlisted.');
            return;
          }
          save((items) =>
            Array.from(new Map([...items, ...imported.videos].map((v) => [v.id, v])).values()),
          );
          // Fresh read beats the mount-time closure: pick (or create) the list to open.
          const storedForTarget = read<Playlist[]>(KEYS.playlists, []);
          const importTargetId =
            storedForTarget.find((item) => item.source === id)?.id ?? uuid();
          const ids = imported.videos.map((v) => v.id);
          const previous = storedForTarget.find((item) => item.id === importTargetId);
          const changes = new Map<string, number>();
          for (const id of previous?.ids ?? []) changes.set(id, (changes.get(id) ?? 0) - 1);
          for (const id of ids) changes.set(id, (changes.get(id) ?? 0) + 1);
          const added = [...changes.values()].reduce((sum, n) => sum + Math.max(n, 0), 0);
          const removed = [...changes.values()].reduce((sum, n) => sum + Math.max(-n, 0), 0);
          const refreshedAt = Date.now();
          setPlaylists((items) => {
            const existing = items.find((item) => item.source === id);
            if (existing) {
              return items.map((item) =>
                item.source === id ? withPlaylistIds({ ...item, name: imported.name, refreshedAt }, ids, refreshedAt) : item,
              );
            }
            return [...items, withPlaylistIds({ id: importTargetId, name: imported.name, ids: [], source: id, refreshedAt }, ids, refreshedAt)];
          });
          if (!previous) setSelectedListId(importTargetId);
          setPlaylistUrl('');
          setImportStatus(`${imported.name}: ${added} added, ${removed} removed.`);
        },
      ),
    [],
  );

  function syncPlaylist(id: string) {
    if (importing) return;
    setImporting(true);
    setSpotifyMissed([]);
    setImportStatus('Loading playlist…');
    nativeImportPlaylist(id);
  }

  useEffect(() => {
    if (isNative && page === 'My playlist' && selectedList?.source &&
        Date.now() - (selectedList.refreshedAt ?? 0) > 30 * 60_000) {
      syncPlaylist(selectedList.source);
    }
  }, [page, selectedListId]);

  function importPlaylist(event: React.FormEvent) {
    event.preventDefault();
    if (importing) return;
    setSpotifyMissed([]);
    const spotifyId = spotifyPlaylistId(playlistUrl);
    if (spotifyId && canImportSpotify) { void transferSpotify(spotifyId); return; }
    try {
      const link = new URL(playlistUrl.trim());
      const id = link.searchParams.get('list');
      if (
        !isNative || link.protocol !== 'https:' ||
        !['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'].includes(
          link.hostname,
        ) ||
        !id ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(id)
      )
        throw Error();
      syncPlaylist(id);
    } catch {
      setImportStatus(canImportSpotify
        ? (isNative ? 'Paste a playlist link from open.spotify.com or YouTube.' : 'Paste a playlist link from open.spotify.com.')
        : 'Paste a YouTube link that includes a playlist.');
    }
  }

  /* ---------- derived lists ---------- */

  const listRows = (selectedList ? playlistEntries(selectedList) : []).flatMap((row, offset) => {
    const video = videos.find((item) => item.id === row.videoId);
    return video ? [{ video, offset, row }] : [];
  }).filter(({ video }) =>
    (video.title + ' ' + video.author_name).toLowerCase().includes(listQuery.trim().toLowerCase()),
  );
  if (listSort === 'title' || listSort === 'artist') {
    const field = listSort === 'title' ? 'title' : 'author_name';
    listRows.sort((a, b) => a.video[field].localeCompare(b.video[field]));
  }
  if (listSort === 'added') listRows.sort((a, b) => (b.row.addedAt ?? 0) - (a.row.addedAt ?? 0));
  const listTracks = listRows.map(({ video }) => video);
  function movePlaylistRow(from: number, to: number) {
    if (from === to || listQuery || listSort !== 'manual') return;
    setPlaylists((items) => items.map((item) => {
      if (item.id !== selectedListId || item.source || to < 0 || to >= item.ids.length) return item;
      const entries = [...playlistEntries(item)];
      entries.splice(to, 0, ...entries.splice(from, 1));
      return { ...item, entries, ids: entries.map((row) => row.videoId) };
    }));
  }

  function dragHandle(group: string, index: number, move: (from: number, to: number) => void) {
    return <button type="button" className="reorder-handle" aria-label="Drag to reorder"
      onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const panel = event.currentTarget.closest('.content');
        if (!panel) return;
        const bounds = panel.getBoundingClientRect();
        if (event.clientY < bounds.top + 56) panel.scrollBy(0, -20);
        if (event.clientY > bounds.bottom - 56) panel.scrollBy(0, 20);
      }}
      onPointerUp={(event) => {
        const row = document.elementFromPoint(event.clientX, event.clientY)
          ?.closest<HTMLElement>('[data-reorder-group]');
        if (row?.dataset.reorderGroup !== group) return;
        const target = Number(row.dataset.reorderIndex);
        if (Number.isInteger(target)) move(index, target);
      }}><Icon name="drag" size={16} /></button>;
  }
  function removePlaylistRows(offsets: number[]) {
    const selected = new Set(offsets);
    setPlaylists((items) => items.map((item) =>
      item.id === selectedListId && !item.source
        ? { ...item, ids: item.ids.filter((_, offset) => !selected.has(offset)),
            entries: playlistEntries(item).filter((_, offset) => !selected.has(offset)) }
        : item,
    ));
  }
  const currentQueueIndex = queue.findIndex(row => row.key === current?.key);
  const playlistQueue = page === 'Playlist' ? playlistTracks : page === 'My playlist' ? listTracks : [];
  const focusedList=React.useMemo(()=>{
    if(page!=='My playlist'||!selectedList||!options.suggestions)return [];
    const lookup=new Map(videos.map(v=>[v.id,v]));
    return selectedList.ids.map(id=>lookup.get(id)).filter((v):v is Video=>!!v);
  },[selectedList,videos,page,options.suggestions]);
  const smartContext=React.useMemo(()=>smart&&!room.inRoom?queue.filter(i=>!i.recommended&&!i.manual).map(i=>i.video):[],[queue,smart,room.inRoom]);
  const stalled=Boolean(current && (playerError || (playing && buffered>0 && buffered-time<8 && duration-time>9)));
  const discovery=useDiscovery(taste,videos,likes,playlists,followedUploads,
    smartContext.length?smartContext:focusedList,stalled,refresh,page==='Home');
  const {model,pool}=discovery;
  const suggested=React.useMemo(()=>focusedList.length?rank(model,pool,focusedList,'playlist',6,focusedList,refresh):[],
    [model,pool,focusedList,refresh]);

  const discoveryRef=useRef(discovery);
  discoveryRef.current=discovery;
  upcomingRef.current=(seed:Video)=>{
    if(room.inRoom||repeat||radioRequest.current||radioSeeds.current.has(seed.id)||(!radioActive.current&&!autoplay))return;
    const manual=radioActive.current;
    const token=new AbortController();
    radioRequest.current=token;
    radioSeeds.current.add(seed.id);
    setRadioLoading(true);
    const context=manual?[queue.find(e=>e.video.id===radioSeed)?.video||seed,seed]:
      queue.slice(Math.max(0,currentQueueIndex-2),currentQueueIndex+1).map(i=>i.video);
    const incoming:Suggestion[]=[];
    const extend=()=>{
      if(token.signal.aborted||roomActiveRef.current||(!manual&&!autoplayRef.current))return;
      const latest=discoveryRef.current;
      const before=queueRef.current;
      const picks=rank(latest.model,[...incoming,...latest.pool],context.length?context:[seed],manual?'radio':'autoplay',12,before.map(i=>i.video));
      if(!picks.length)return;
      const at=currentRef.current;
      if(!at)return;
      const additions=picks.map(({video,reason}):Entry=>({...entry(video),recommended:true,origin:manual?'radio':'autoplay',reason}));
      const next=[...before,...additions];
      queueRef.current=next;
      if(isNative&&!pendingAdvance.current)nativeUpcoming(next,at.key);
      setQueue(next);
    };
    extend();
    void discover(seed,token.signal,rows=>{
      if(token.signal.aborted)return;
      incoming.push(...rows);
      discoveryRef.current.publish(rows);
    },model.links.get(artistKey(seed))||new Set(),manual?musicRadio:true).finally(()=>{
      if(token.signal.aborted)return;
      radioRequest.current=null;
      setRadioLoading(false);
      const before=queueRef.current;
      if (!before.some(item => item.origin === (manual ? 'radio' : 'autoplay') &&
        before.indexOf(item) > before.findIndex(e => e.key === currentRef.current?.key))) extend();
      if(before===queueRef.current && pendingAdvance.current){
        pendingAdvance.current=false;
        setActionMessage('No more matching songs available.');
      }
    });
  };
  useEffect(()=>{
    if(room.inRoom||!current||currentQueueIndex<0||stalled||repeat||!playing)return;
    if(!radioSeed&&!autoplay)return;
    const ahead=queue.length-1-currentQueueIndex;
    if(ahead>(radioSeed?3:1))return;
    const seed=queue.at(-1)?.video;
    if(seed)loadRadio(seed);
  },[queue,currentQueueIndex,current,room.inRoom,playing,stalled,repeat,autoplay,radioSeed]);
  useEffect(()=>{
    if(room.inRoom||!current||currentQueueIndex<0)return;
    if(!options.smart&&smart)setSmart(false);
    if((!options.radio&&radioSeed)||(!autoplay&&!radioSeed)||repeat)stopRadio();
    const remaining=queue.filter((e,i)=>i<=currentQueueIndex||!e.recommended||e.manual||
      (allowed(e.video,taste.profile) && (e.origin==='smart'?smart&&options.smart:
        e.origin==='autoplay'?autoplay&&!repeat:!!radioSeed&&options.radio&&!repeat)));
    if(smart&&options.smart&&smartContext.length){
      const choices=rank(model,pool,smartContext,'playlist',Math.min(60,Math.ceil(smartContext.length/options.interval)),queue.map(e=>e.video));
      const next=smartQueue(remaining,current.key,choices,options.interval,uuid);
      if(next.length!==queue.length||next.some((e,i)=>e!==queue[i]))replaceUpcoming(next);
    }else if(remaining.length!==queue.length)replaceUpcoming(remaining);
  },[smart,queue,currentQueueIndex,room.inRoom,options,model,pool,repeat,radioSeed]);
  useEffect(()=>{
    if(current && /unavailable|not found|removed|not available/i.test(playerError))
      taste.signal(current.video,'failed',current.key+'error');
  },[current?.key,playerError]);

  const shown =
    page === 'My playlist'
      ? listTracks
      : page === 'Search'
        ? isNative
          ? matches
          : searchSubmitted && query.trim()
            ? results
            : videos.filter((v) => (v.title + ' ' + v.author_name).toLowerCase().includes(query.trim().toLowerCase()))
        : page === 'Liked videos'
          ? videos.filter((v) => likes.includes(v.id))
          : videos.filter(
              (v) =>
                page !== 'Search' ||
                (v.title + ' ' + v.author_name).toLowerCase().includes(query.trim().toLowerCase()),
            );

  const lyrics = useLyrics(video ? { ...video, duration: video.duration || duration || undefined } : undefined, lyricsAttempt);
  const lyricsAvailable = lyrics.status === 'ready' && !lyrics.lyrics.instrumental &&
    (lyrics.lyrics.synced.length > 0 || lyrics.lyrics.plain.trim().length > 0);
  function openNowPlaying() {
    setNowView(lyricsAvailable ? 'lyrics' : 'art');
    expand(true);
  }
  function openWrapped() {
    flushWrapped();
    const year = new Date().getFullYear();
    setWrappedYear(year);
    // Real Wrapped opens with a song already playing. The tap on this button
    // is the user gesture that unlocks audio, so start the #1 track here.
    const top = deriveYear(year, playlists).tracks[0];
    if (top) playSoundtrack(top);
    setWrappedOpen(true);
  }
  function playSoundtrack(track: { id: string; title: string; artist: string; thumb: string }) {
    if (video?.id === track.id) {
      if (!playing) player.current?.playVideo?.();
      return;
    }
    const found = videos.find((item) => item.id === track.id);
    const target: Video = found ?? {
      id: track.id,
      title: track.title,
      author_name: track.artist,
      thumbnail_url: track.thumb,
    };
    playVideo(target, [target]);
  }
  function handleSoundtrack(track: { id: string; title: string; artist: string; thumb: string } | null) {
    if (!track) {
      player.current?.pauseVideo?.();
      return;
    }
    playSoundtrack(track);
  }
  function playWrappedTrack(track: { id: string; title: string; artist: string; thumb: string }) {
    const found = videos.find((item) => item.id === track.id);
    const target: Video = found ?? {
      id: track.id,
      title: track.title,
      author_name: track.artist,
      thumbnail_url: track.thumb,
    };
    setWrappedOpen(false);
    playVideo(target, [target]);
  }
  function saveWrappedPlaylist(tracks: { id: string; title: string; artist: string; thumb: string; duration?: number }[]) {
    if (!tracks.length) return;
    const name = `Your Top Songs ${wrappedYear}`;
    const ids = Array.from(new Set(tracks.map((track) => track.id)));
    const missing = tracks.filter((track) => !videos.some((item) => item.id === track.id))
      .filter((track, index, list) => list.findIndex((row) => row.id === track.id) === index)
      .map((track) => ({
        id: track.id,
        title: track.title,
        author_name: track.artist,
        thumbnail_url: track.thumb,
        duration: track.duration,
      }));
    if (missing.length) save((list) => [...missing, ...list]);
    setPlaylists((items) => {
      const existing = items.find((item) => !item.source && item.name === name);
      if (existing) {
        return items.map((item) => item.id === existing.id ? withPlaylistIds({ ...item, name }, ids, Date.now()) : item);
      }
      return [...items, withPlaylistIds({ id: uuid(), name, ids: [] }, ids, Date.now())];
    });
    setActionMessage(`${name} saved to your library`);
  }
  const seek = (seconds: number) => {
    if (room.inRoom && !room.isHost) return;
    setTime(seconds);
    player.current?.seekTo(seconds);
    if (room.isHost) room.notifyTransport();
  };

  // Browser media overlay for the web build (desktop bridge and Android
  // MediaSession already register their own handlers).
  useEffect(() => {
    if (isDesktop || isNative || !('mediaSession' in navigator)) return;
    if (video) {
      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: video.title,
          artist: video.author_name,
          artwork: video.thumbnail_url ? [{ src: video.thumbnail_url, sizes: '512x512', type: 'image/jpeg' }] : [],
        });
      } catch { /* artwork is optional */ }
    }
    const actions: MediaSessionAction[] = ['play', 'pause', 'previoustrack', 'nexttrack', 'seekto'];
    navigator.mediaSession.setActionHandler('play', () => player.current?.playVideo?.());
    navigator.mediaSession.setActionHandler('pause', () => player.current?.pauseVideo?.());
    navigator.mediaSession.setActionHandler('previoustrack', () => step(-1));
    navigator.mediaSession.setActionHandler('nexttrack', () => step(1));
    navigator.mediaSession.setActionHandler('seekto', (event) => seek(event.seekTime || 0));
    navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
    return () => { for (const action of actions) navigator.mediaSession.setActionHandler(action, null); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video?.id, current?.key, playing, queue, repeat, isDesktop, isNative]);

  const icon = (
    label: string,
    glyph: string,
    action: () => void,
    active?: boolean,
    disabled?: boolean,
  ) => (
    <button
      type="button"
      className={'icon ' + (active ? 'active' : '')}
      title={label}
      aria-label={label}
      onClick={action}
      disabled={disabled}
    >
      {glyph}
    </button>
  );

  function toggleDownload(item: Video) {
    if (!isNative) return;
    if (downloads[item.id]) {
      nativeDeleteDownload(item.id);
      return;
    }
    nativeDownload(item);
    setActionMessage('Downloading ' + item.title);
  }

  const downloadState = (id: string): 'idle' | 'downloading' | 'downloaded' =>
    downloads[id] ? 'downloaded' : downloading[id] !== undefined ? 'downloading' : 'idle';

  function removeFromLibrary(item: Video) {
    save((list) => list.filter((video) => video.id !== item.id));
    like((ids) => ids.filter((id) => id !== item.id));
    setActionMessage('Removed from your library');
  }

  function addToQueue(item: Video) {
    if (room.inRoom) {
      room.addSongs([item]);
      return;
    }
    const row = {...entry(item),manual:true};
    const boundary=queue.findIndex((i,n)=>n>currentQueueIndex && i.origin==='autoplay');
    const next=[...queue];
    next.splice(boundary<0?queue.length:boundary,0,row);
    replaceUpcoming(next);
    setActionMessage('Added to queue');
  }

  function playNext(item: Video) {
    if (room.inRoom) {
      room.addSongs([item]);
      return;
    }
    const row = {...entry(item),manual:true};
    const index = queue.findIndex((entry) => entry.key === current?.key);
    const at = index >= 0 ? index + 1 : queue.length;
    const next = [...queue.slice(0, at), row, ...queue.slice(at)];
    replaceUpcoming(next);
    setActionMessage('Playing next');
  }

  function playPicks(s:{items:Suggestion[]},index:number){
    setCollection(undefined);
    const rows=s.items.map(i=>({...entry(i.video),reason:i.reason}));
    if(!rows[index])return;
    stopRadio();setSmart(false);toggleShuffle(false);
    if(room.inRoom){room.addSongs([rows[index].video]);return;}
    taste.signal(rows[index].video,'shown');
    playEntries(rows,index);
  }
  function pickLine(item:Suggestion,index:number,items:Suggestion[],add=false){
    const v=item.video;
    return <div key={v.id} className="taste-line">
      <Cover src={v.thumbnail_url} className="row-art"/>
      <button className="taste-title" type="button" onClick={()=>playPicks({items},index)}>
        <strong>{v.title}</strong><small>{v.author_name}</small>
      </button>
      <button type="button" className="icon-button" aria-label={'Options for '+v.title} onClick={()=>{setCollection(undefined);setWhy(item);}}>•••</button>
      <button type="button" className="icon-button" aria-label={'Add '+v.title+' to playlist'} onClick={()=>{
        if(add&&selectedList&&!selectedList.source){
          saveVideo(v);
          setPlaylists(old=>old.map(l=>l.id===selectedList.id&&!l.ids.includes(v.id)?withPlaylistIds(l,[...l.ids,v.id],Date.now()):l));
          setActionMessage('Added to '+selectedList.name);
        }else{
          setCollection(undefined);setDestination(playlists.find(p=>!p.source)?.id||'');setDestinationName('');setPick(v);
        }
      }}><Icon name="plus" size={19}/></button>
    </div>;
  }

  function pageRow(item: Video, index: number, list: Video[], inPlaylist = false) {
    const currentTrack = video?.id === item.id;
    return (
      <TrackRow
        key={item.id + index}
        video={item}
        index={index}
        isCurrent={currentTrack}
        isPlaying={currentTrack && playing}
        liked={likes.includes(item.id)}
        saved={videos.some((saved) => saved.id === item.id)}
        hasPlaylists={true}
        inPlaylist={inPlaylist}
        downloadState={isNative ? downloadState(item.id) : 'idle'}
        duration={item.duration}
        onDownload={isNative ? () => toggleDownload(item) : undefined}
        onPlay={() => playVideo(item, list, index)}
        onLike={() => favorite(item)}
        onSave={() => {
          saveVideo(item);
          setActionMessage('Saved to your library');
        }}
        onRemoveSaved={() => removeFromLibrary(item)}
        onAddToPlaylist={() => {
          setDestination(playlists.find(playlist => !playlist.source)?.id ?? '');
          setDestinationName('');
          setPick(item);
        }}
        onRemove={
          inPlaylist
            ? () => removePlaylistRows([listRows[index].offset])
            : undefined
        }
        onQueue={() => addToQueue(item)}
        onPlayNext={() => playNext(item)}
        onRadio={() => startRadio(item)}
        onBlock={() => setBlockTarget(item)}
        onArtist={isNative && item.channel_url ? () => goToArtist(item.channel_url) : undefined}
        onShare={() => shareTrack(item)}
      />
    );
  }

  const primaryPages = ['Home', 'Search', 'Library'];
  const isSubpage = !primaryPages.includes(page);
  const libraryActive = ['Library', 'My playlist', 'Playlist', 'Liked videos', 'Offline', 'Queue', 'Artist', 'Settings', 'Sync', 'Together'].includes(page);
  const likedTracks = videos.filter((item) => likes.includes(item.id));
  const totalSeconds = (items: Video[]) => items.reduce((sum, item) => sum + (item.duration || 0), 0);
  const hour = new Date().getHours();
  const greeting = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const quickTracks = Array.from(new Map([
    ...recentVideos,
    ...Array.from(topTracks.values()).map(({ video }) => video),
    ...videos,
  ].map((item) => [item.id, item])).values()).slice(0, 6);
  const playlistFilter = (item: Playlist) => {
    if (!item.name.toLowerCase().includes(libraryQuery.trim().toLowerCase())) return false;
    if (libraryFilter === 'playlists') return true;
    if (libraryFilter === 'liked' || libraryFilter === 'downloads') return false;
    return true;
  };
  const sortedPlaylists = [...playlists.filter(playlistFilter)].sort((a, b) => {
    if (librarySort === 'title') return a.name.localeCompare(b.name);
    if (librarySort === 'tracks') return b.ids.length - a.ids.length;
    return (b.refreshedAt ?? 0) - (a.refreshedAt ?? 0);
  });
  const activeJobs = downloadJobs.filter((job) => ['queued', 'preparing', 'downloading'].includes(job.status));
  const failedJobs = downloadJobs.filter((job) => !['queued', 'preparing', 'downloading', 'completed'].includes(job.status));
  const searchBusy = webSearchBusy || (isNative && searchStatus === 'Searching YouTube…');
  const hasSearch = searchSubmitted && Boolean(query.trim());
  const goBack = () => {
    if (page === 'Together') navigate('Home');
    else if (page === 'Sync') navigate('Settings');
    else if (isSubpage && page !== 'Settings') navigate('Library');
    else navigate('Home');
  };
  const playlistTracksFor = (item: Playlist) => videos.filter((video) => item.ids.includes(video.id));

  const transport = (
    <>
      {room.inRoom && !room.isHost && (
        <p className="room-following"><Icon name="crown" size={14} /> {room.personalHold
          ? `Paused for you — play to rejoin ${room.hostName || 'the host'}`
          : `Following ${room.hostName || 'the host'}`}</p>
      )}
      <div className="controls">
        <button type="button" className={'icon-button' + (shuffle ? ' is-active' : '')} aria-label={smart?'Smart Shuffle on · turn off':shuffle?(options.smart?'Enable Smart Shuffle':'Turn shuffle off'):'Turn shuffle on'}
          aria-pressed={shuffle} disabled={room.inRoom} onClick={changeShuffle}><Icon name="shuffle" size={18} />{smart&&<span className="smart-spark">✦</span>}</button>
        <button type="button" className="icon-button" aria-label="Previous track" disabled={!video || (room.inRoom && !room.isHost)}
          onClick={() => (time > 3 ? player.current?.seekTo(0, true) : step(-1))}><Icon name="prev" size={20} /></button>
        <button type="button" className="play" aria-label={room.inRoom && !room.isHost
          ? (room.personalHold ? 'Play and rejoin the room at the current position' : playing ? 'Pause for you only' : 'Jump to the host position')
          : playing ? 'Pause' : 'Play'}
          disabled={!video || Boolean(isNative && !nativeReady)}
          onClick={() => {
            if (room.inRoom && !room.isHost) room.togglePersonalPause();
            else if (playing) { pendingAdvance.current=false; player.current?.pauseVideo?.(); }
            else player.current?.playVideo?.();
          }}>
          <Icon name={playing ? 'pause' : 'play'} size={19} />
        </button>
        <button type="button" className="icon-button" aria-label="Next track" disabled={!video || (room.inRoom && !room.isHost)}
          onClick={() => step(1)}><Icon name="next" size={20} /></button>
        <button type="button" className={'icon-button' + (repeat ? ' is-active' : '')}
          aria-label={['Repeat off', 'Repeat queue', 'Repeat track'][repeat]}
          aria-pressed={Boolean(repeat)} disabled={room.inRoom} onClick={() => setRepeat((value) => (value + 1) % 3)}>
          <Icon name={repeat === 2 ? 'repeat-one' : 'repeat'} size={18} />
        </button>
      </div>
      <div className="seek">
        <span>{clock(time)}</span>
        <input aria-label="Playback position" type="range" min="0" max={duration || 1}
          value={Math.min(time, duration)} disabled={!duration || (room.inRoom && !room.isHost)}
          onChange={(event) => seek(+event.target.value)} />
        <span>{clock(duration)}</span>
      </div>
    </>
  );

  return (
    <div className={'app' + (isNative ? ' android-app' : isDesktop ? ' desktop-app' : ' web-app') + (page === 'Search' ? ' search-open' : '')}>
      <Modal open={Boolean(removeDownload)} onClose={() => setRemoveDownload(undefined)} title="Remove download"
        description={removeDownload ? removeDownload.title : undefined}>
        <p className="modal-copy">Remove the offline copy from this device? You can download it again later.</p>
        <div className="modal-actions">
          <button type="button" className="secondary" onClick={() => setRemoveDownload(undefined)}>Cancel</button>
          <button type="button" className="danger" data-autofocus onClick={() => {
            if (!removeDownload) return;
            nativeDeleteDownload(removeDownload.id);
            setRemoveDownload(undefined);
            setActionMessage('Download removed');
          }}>Remove</button>
        </div>
      </Modal>

      <Modal open={!!collection} title={collection?.title||'Discover'} onClose={()=>setCollection(undefined)}>
        {collection?.items.map((item,i)=>pickLine(item,i,collection.items))}
      </Modal>
      <Modal open={!!why} title={why?.video.title||'Recommendation'} description={why?.video.author_name} onClose={()=>setWhy(undefined)}>
        {why&&<div className="modal-stack">
          <strong>Why this song?</strong><p className="taste-why">{why.reason||'Based on this listening session'}</p>
          <button className="menu-item" onClick={()=>{taste.signal(why.video,'more');setWhy(undefined);setActionMessage('We’ll suggest more like this');}}>More like this</button>
          <button className="menu-item" onClick={()=>{playNext(why.video);setWhy(undefined);}}>Play next</button>
          <button className="menu-item" onClick={()=>{saveVideo(why.video);setWhy(undefined);setActionMessage('Saved to your library');}}>Save to library</button>
          <button className="menu-item" onClick={()=>{setDestination(playlists.find(l=>!l.source)?.id||'');setDestinationName('');setPick(why.video);setWhy(undefined);}}>Add to playlist</button>
          {why.video.channel_url&&<button className="menu-item" onClick={()=>{goToArtist(why.video.channel_url!);setWhy(undefined);}}>Go to artist</button>}
          <button className="menu-item" onClick={()=>{taste.change('song:'+recording(why.video),why.video.title);setWhy(undefined);}}>Not interested</button>
          <button className="menu-item" onClick={()=>{taste.change('artist:'+artistKey(why.video),artist(why.video));setWhy(undefined);}}>Don't recommend {artist(why.video)}</button>
        </div>}
      </Modal>
      <Modal open={Boolean(blockTarget)} onClose={() => setBlockTarget(undefined)} title="Recommendation preferences"
        description={blockTarget ? blockTarget.title : undefined}>
        <p className="modal-copy">Hide this from search and future radio suggestions. Your saved playlists stay editable.</p>
        <div className="modal-stack">
          <button type="button" className="menu-item" onClick={() => {
            if (!blockTarget) return;
            taste.change('block:'+blockTarget.id,blockTarget.title);
            setMatches((items) => items.filter((item) => item.id !== blockTarget.id));
            setBlockTarget(undefined);
            setActionMessage('Video hidden from recommendations');
          }}><Icon name="close" size={18} /> Don't recommend this video</button>
          <button type="button" className="menu-item" disabled={!blockTarget || !channelKey(blockTarget)} onClick={() => {
            if (!blockTarget) return;
            const key = channelKey(blockTarget);
            taste.change('channel:'+key,blockTarget.author_name);
            setMatches((items) => items.filter((item) => channelKey(item) !== key));
            setBlockTarget(undefined);
            setActionMessage('Channel hidden from recommendations');
          }}><Icon name="user" size={18} /> Don't recommend this channel</button>
        </div>
      </Modal>

      <Modal open={Boolean(playlistDialog)} onClose={() => setPlaylistDialog(null)}
        title={playlistDialog?.id ? 'Rename playlist' : 'Create playlist'}
        description={playlistDialog?.id ? 'Give this playlist a new name.' : 'Give your playlist a name. You can add songs next.'}>
        <form className="modal-form" onSubmit={(event) => {
          event.preventDefault();
          const value = playlistDialog?.name.trim();
          if (!value) return;
          if (playlistDialog?.id) {
            setPlaylists((items) => items.map((item) => item.id === playlistDialog.id ? { ...item, name: value } : item));
            setActionMessage('Playlist renamed');
          } else {
            const id = uuid();
            setPlaylists((items) => [...items, { id, name: value, ids: [] }]);
            setSelectedListId(id);
            setActionMessage('Playlist created');
            navigate('My playlist');
          }
          setPlaylistDialog(null);
        }}>
          <input data-autofocus aria-label="Playlist name" placeholder="My playlist" maxLength={80}
            value={playlistDialog?.name ?? ''} onChange={(event) => setPlaylistDialog((current) =>
              current ? { ...current, name: event.target.value } : current)} />
          <div className="modal-actions">
            <button type="button" className="secondary" onClick={() => setPlaylistDialog(null)}>Cancel</button>
            <button className="primary" disabled={!playlistDialog?.name.trim()}>{playlistDialog?.id ? 'Save' : 'Create'}</button>
          </div>
        </form>
      </Modal>

      <Modal open={Boolean(playlistToDelete)} onClose={() => setPlaylistToDelete(null)} title="Delete playlist"
        description={playlistToDelete ? `“${playlistToDelete.name}” will be removed from your library.` : undefined}>
        <p className="modal-copy">This only removes the playlist. Songs stay in your library.</p>
        <div className="modal-actions">
          <button type="button" className="secondary" onClick={() => setPlaylistToDelete(null)}>Cancel</button>
          <button type="button" className="danger" data-autofocus onClick={() => {
            if (!playlistToDelete) return;
            setPlaylists((items) => items.filter((item) => item.id !== playlistToDelete.id));
            if (selectedListId === playlistToDelete.id) { setSelectedListId(null); navigate('Library'); }
            setPlaylistToDelete(null);
            setActionMessage('Playlist deleted');
          }}>Delete playlist</button>
        </div>
      </Modal>

      <Modal open={Boolean(pick)} onClose={() => setPick(undefined)} title="Add to playlist"
        description={pick ? pick.title : undefined}>
        <form className="modal-form" onSubmit={(event) => {
          event.preventDefault();
          if (!pick) return;
          const existing = playlists.find((item) => item.id === destination && !item.source);
          if (!existing && !destinationName.trim()) return;
          if (existing?.ids.includes(pick.id)) {
            setActionMessage('Already in ' + existing.name);
            setPick(undefined);
            return;
          }
          saveVideo(pick);
          setPlaylists((items) => existing ? items.map((item) => item.id === existing.id
            ? withPlaylistIds(item, [...item.ids, pick.id], Date.now()) : item)
            : [...items, withPlaylistIds({ id: uuid(), name: destinationName.trim(), ids: [] }, [pick.id], Date.now())]);
          setPick(undefined);
          setActionMessage('Added to playlist');
        }}>
          <label className="field-label">Playlist
            <select data-autofocus aria-label="Destination playlist" value={destination} onChange={(event) => setDestination(event.target.value)}>
              <option value="">Create a new playlist</option>
              {playlists.filter((item) => !item.source).map((item) => (
                <option key={item.id} value={item.id}>{item.name}</option>
              ))}
            </select>
          </label>
          {!destination && <label className="field-label">New playlist name
            <input aria-label="New playlist name" placeholder="My playlist" maxLength={80}
              value={destinationName} onChange={(event) => setDestinationName(event.target.value)} required />
          </label>}
          <div className="modal-actions">
            <button type="button" className="secondary" onClick={() => setPick(undefined)}>Cancel</button>
            <button className="primary">{destination ? 'Add to playlist' : 'Create and add'}</button>
          </div>
        </form>
      </Modal>

      {actionMessage && <div className="action-toast" role="status"><Icon name="check" size={16} /> {actionMessage}</div>}

      <header className="app-header">
        {isSubpage && <button type="button" className="icon-button header-back" aria-label="Go back" onClick={goBack}>
          <Icon name="chevron-left" size={22} />
        </button>}
        <button type="button" className="brand" onClick={() => { expand(false); navigate('Home'); }}>
          <span className="brand-mark"><Icon name="music" size={19} /></span>
          <span className="brand-name">Spotitube</span>
        </button>

        <form className="search-form" role="search" onSubmit={submitSearch}>
          <span className="search-glyph" aria-hidden="true"><Icon name="search" size={18} /></span>
          <input
            aria-label={isNative ? 'Search YouTube' : 'Search songs, artists and videos'}
            placeholder={isNative ? 'Search YouTube' : 'Search songs, artists, videos'}
            maxLength={120}
            value={query}
            onFocus={() => { if (page !== 'Search') navigate('Search'); }}
            onChange={(event) => search(event.target.value)}
          />
          {query && <button type="button" className="icon-button search-clear" aria-label="Clear search" onClick={() => {
            search(''); setSearchSubmitted(false); setResults([]); setSearchMessage('');
            document.querySelector<HTMLInputElement>('.search-form input')?.focus();
          }}><Icon name="close" size={16} /></button>}
          {isNative && <select className="search-scope" aria-label="Search catalog" value={musicSearch ? 'music' : 'all'} onChange={(event) => {
            setMusicSearch(event.target.value === 'music');
            searchRequest.current++;
            setMatches([]);
            setSearchStatus('');
            if (query.trim()) runSearch(query);
          }}><option value="music">Music</option><option value="all">All</option></select>}
          <button type="submit" className="search-submit" aria-label="Search">Search</button>
        </form>

        <div className="header-actions">
          {isNative && activeJobs.length > 0 && (
            <button type="button" className="icon-button download-indicator" aria-label={`${activeJobs.length} downloads in progress`} onClick={() => navigate('Offline')}>
              <Icon name="download" size={20} />
              <span>{activeJobs.length}</span>
            </button>
          )}
          <button type="button" className="icon-button header-settings" aria-label="Settings" title="Settings" onClick={() => navigate('Settings')}>
            <Icon name="settings" size={20} />
          </button>
          <details className="account-menu" ref={accountMenu}>
            <summary className="avatar" aria-label="Account menu" title="Account">
              {syncSession ? (syncSession.user.email || 'U').slice(0, 1).toUpperCase() : <Icon name="user" size={18} />}
            </summary>
            <div className="account-popover">
              <div className="account-pop-head">
                <span className="avatar avatar-large">{syncSession ? (syncSession.user.email || 'U').slice(0, 1).toUpperCase() : <Icon name="user" size={20} />}</span>
                <div>
                  <strong>{syncSession ? 'Signed in' : 'Guest'}</strong>
                  <small>{syncSession?.user.email || 'Not syncing yet'}</small>
                </div>
              </div>
              <button type="button" onClick={() => { closeAccountMenu(); navigate('Sync'); }}><Icon name="device" size={18} /> Account &amp; sync</button>
              <button type="button" onClick={() => { closeAccountMenu(); navigate('Together'); }}><Icon name="people" size={18} /> Listen together</button>
              <button type="button" onClick={() => { closeAccountMenu(); openWrapped(); }}><Icon name="sparkle" size={18} /> Wrapped {new Date().getFullYear()}</button>
              <button type="button" onClick={() => { closeAccountMenu(); navigate('Settings'); }}><Icon name="settings" size={18} /> Settings</button>
              {isNative && <button type="button" onClick={() => { closeAccountMenu(); navigate('Offline'); }}><Icon name="download" size={18} /> Downloads</button>}
              <button type="button" onClick={() => { closeAccountMenu(); navigate('Liked videos'); }}><Icon name="heart" size={18} /> Liked Songs</button>
            </div>
          </details>
        </div>
      </header>

      <main className={'app-main' + (video ? ' has-track' : '') + (expanded && video ? ' now-open' : '')}>
        <aside className="library" aria-label="Your Library">
          <nav className="library-nav" aria-label="Browse">
            <button type="button" className={page === 'Home' ? 'active' : ''} aria-current={page === 'Home' ? 'page' : undefined}
              onClick={() => { expand(false); navigate('Home'); }}><Icon name="home" size={22} /> Home</button>
            <button type="button" className={page === 'Search' ? 'active' : ''} aria-current={page === 'Search' ? 'page' : undefined}
              onClick={() => { expand(false); navigate('Search'); focusSearchField(); }}><Icon name="search" size={22} /> Search</button>
            <button type="button" className={page === 'Library' ? 'active' : ''} aria-current={page === 'Library' ? 'page' : undefined}
              onClick={() => { expand(false); navigate('Library'); }}><Icon name="library" size={22} /> Library</button>
            <button type="button" className={page === 'Together' ? 'active' : ''} aria-current={page === 'Together' ? 'page' : undefined}
              onClick={() => { expand(false); navigate('Together'); }}><Icon name="people" size={22} /> Together{room.inRoom && <span className="room-nav-dot" aria-label="In a room" />}</button>
          </nav>

          <div className="library-head">
            <h2>Your Library</h2>
            <div className="library-head-actions">
              <button type="button" className="icon-button" aria-label="Create playlist" title="Create playlist"
                onClick={() => setPlaylistDialog({ name: '' })}><Icon name="plus" size={20} /></button>
              {(isNative || canImportSpotify) && <button type="button" className="icon-button" aria-label="Import playlist" title="Import playlist"
                onClick={() => importDialog.current?.showModal()}><Icon name="import" size={20} /></button>}
            </div>
          </div>

          <div className="chip-row library-chips">
            {([
              ['all', 'All'],
              ['playlists', 'Playlists'],
              ['liked', 'Liked'],
              ...(isNative ? [['downloads', 'Downloads'] as const] : []),
            ] as const).map(([key, label]) => (
              <button type="button" key={key} className={'chip' + (libraryFilter === key ? ' active' : '')}
                aria-pressed={libraryFilter === key} onClick={() => setLibraryFilter(key)}>{label}</button>
            ))}
          </div>

          <div className="library-list">
            <button type="button" className={'library-item' + (page === 'Liked videos' ? ' active' : '')}
              onClick={() => { setSelectedListId(null); navigate('Liked videos'); }}>
              <LikedCover className="library-cover" />
              <span><strong>Liked Songs</strong><small>Playlist · {likes.length} songs</small></span>
            </button>

            {isNative && <button type="button" className={'library-item' + (page === 'Offline' ? ' active' : '')}
              onClick={() => navigate('Offline')}>
              <span className="library-cover download-cover"><Icon name="download" size={20} /></span>
              <span><strong>Downloads</strong><small>Play offline · {offlineItems.length} songs</small></span>
            </button>}

            {sortedPlaylists.map((item) => (
              <button type="button" key={item.id} className={'library-item' + (page === 'My playlist' && selectedListId === item.id ? ' active' : '')}
                onClick={() => { setSelectedListId(item.id); navigate('My playlist'); }}>
                <PlaylistCover tracks={playlistTracksFor(item)} className="library-cover" />
                <span><strong>{item.name}</strong><small>Playlist · {item.ids.length} songs{item.source ? ' · YouTube' : ''}</small></span>
              </button>
            ))}

            {youtubePlaylists.map((item) => (
              <button type="button" key={item.id} className={'library-item' + (page === 'Playlist' && playlist?.id === item.id ? ' active' : '')}
                onClick={() => { setPlaylist(item); navigate('Playlist'); }}>
                <span className="library-cover youtube-cover"><Icon name="video" size={20} /></span>
                <span><strong>{item.title}</strong><small>YouTube playlist</small></span>
              </button>
            ))}
          </div>

          <button type="button" className="library-sync" onClick={() => navigate('Sync')}>
            <span className={'library-sync-icon' + (syncSession ? ' is-synced' : '')}><Icon name={syncSession ? 'check' : 'device'} size={17} /></span>
            <span><strong>{syncSession ? 'Library synced' : 'Sync your library'}</strong><small>{syncSession ? syncStatus || 'Up to date' : 'Likes, playlists and history'}</small></span>
          </button>
        </aside>

        <section ref={viewRef} className={'content page-' + page.replace(/\s+/g, '-').toLowerCase()}>
          {page === 'Home' && (
            <div className="view home-view">
              <header className="home-greeting">
                <h1>{greeting}</h1>
                <p>Pick up where you left off or find something new.</p>
              </header>

              {!isOnline && offlineMixVideos.length > 0 && (
                <section className="shelf offline-mix" aria-label="Offline Mix">
                  <div className="shelf-head"><h2>Offline Mix</h2><button type="button" className="text-link" onClick={() => playEntries(offlineMixVideos.map((v) => entry(v)), 0)}>Play all</button></div>
                  <p className="settings-empty">You are offline — here is music available on this device.</p>
                  <div className="shelf-grid">
                    {offlineMixVideos.slice(0, 8).map((item) => (
                      <button type="button" key={item.id} className="media-card" onClick={() => playEntries(offlineMixVideos.map((v) => entry(v)), offlineMixVideos.indexOf(item))}>
                        <Cover src={item.thumbnail_url} className="media-art" />
                        <strong>{item.title}</strong><small>{item.author_name}</small>
                        <span className="card-play"><Icon name="play" size={18} /></span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              <button type="button" className="wrapped-hero" onClick={openWrapped}>
                <span className="wrapped-hero-orb" aria-hidden="true"><i /><i /><i /></span>
                <span className="wrapped-hero-copy">
                  <small>{new Date().toLocaleDateString(undefined, { month: 'long' })} · Year in review</small>
                  <strong>{listens.length ? `Your ${new Date().getFullYear()} Wrapped is ready` : `Start your ${new Date().getFullYear()} Wrapped`}</strong>
                  <span>Minutes, top artists, top songs and the sound of your year.</span>
                </span>
                <span className="wrapped-hero-cta">Open <Icon name="chevron-right" size={16} /></span>
              </button>

              {resume && !video && (
                <div className="resume-card">
                  <Cover src={resume.thumbnail_url} className="resume-art" />
                  <div className="resume-copy">
                    <small>Continue listening</small>
                    <strong>{resume.title}</strong>
                    <span>{resume.author_name} · {clock(resume.time)} in</span>
                  </div>
                  <button type="button" className="primary" onClick={() => {
                    const item = { id: resume.id, title: resume.title, author_name: resume.author_name, thumbnail_url: resume.thumbnail_url };
                    playVideo(item, [item]);
                    setResume(null);
                    window.setTimeout(() => seek(resume.time), 1500);
                  }}><Icon name="play" size={16} /> Resume</button>
                  <button type="button" className="icon-button resume-dismiss" aria-label="Dismiss" onClick={() => setResume(null)}><Icon name="close" size={16} /></button>
                </div>
              )}

              {quickTracks.length > 0 && (
                <div className="quick-grid">
                  {quickTracks.map((item) => (
                    <button type="button" key={item.id} className="quick-tile" onClick={() => playVideo(item, quickTracks)}>
                      <Cover src={item.thumbnail_url} className="quick-art" rounded="sm" />
                      <span className="quick-copy"><strong>{item.title}</strong><small>{item.author_name}</small></span>
                      <span className="quick-play"><Icon name="play" size={16} /></span>
                    </button>
                  ))}
                </div>
              )}

              {options.home && <DiscoveryShelves shelves={discovery.shelves} open={setCollection} play={playPicks} details={setWhy}/>}
              {options.home && discovery.loading && !discovery.shelves.length && <p role="status" className="settings-empty">Finding music for you…</p>}
              {options.home && !discovery.shelves.some(s=>s.title.startsWith('Daily Mix')) && dailyMix.length >= 3 && (
                <section className="shelf">
                  <div className="shelf-head"><h2>Daily Mix</h2><button type="button" className="text-link" onClick={() => playPlaylist(dailyMix, false)}>Play all</button></div>
                  <div className="shelf-grid">
                    {dailyMix.slice(0, 8).map((item) => (
                      <button type="button" key={item.id} className="media-card" onClick={() => playVideo(item, dailyMix)}>
                        <Cover src={item.thumbnail_url} className="media-art" />
                        <strong>{item.title}</strong><small>{item.author_name}</small>
                        <span className="card-play"><Icon name="play" size={18} /></span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {!videos.length && !quickTracks.length && (
                <section className="onboarding">
                  <span className="onboarding-icon"><Icon name="music" size={26} /></span>
                  <h2>Build your first playlist</h2>
                  <p>Paste a YouTube link to save a song, or import a playlist from YouTube or Spotify.</p>
                  <form onSubmit={add}>
                    <input aria-label="YouTube link" placeholder="Paste a YouTube link" value={url}
                      onChange={(event) => setUrl(event.target.value)} required />
                    <button className="primary" disabled={busy || !url.trim()}>{busy ? 'Adding…' : 'Add song'}</button>
                  </form>
                  {error && <p role="alert">{error}</p>}
                  {(isNative || canImportSpotify) && <button type="button" className="secondary" onClick={() => importDialog.current?.showModal()}>
                    <Icon name="import" size={16} /> Import a playlist
                  </button>}
                </section>
              )}

              {recentVideos.length > 0 && (
                <section className="shelf">
                  <div className="shelf-head"><h2>Recently played</h2></div>
                  <div className="shelf-grid">
                    {recentVideos.slice(0, 8).map((item) => (
                      <button type="button" key={item.id} className="media-card" onClick={() => playVideo(item, recentVideos)}>
                        <Cover src={item.thumbnail_url} className="media-art" />
                        <strong>{item.title}</strong><small>{item.author_name}</small>
                        <span className="card-play"><Icon name="play" size={18} /></span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {topTracks.size > 0 && (
                <section className="shelf">
                  <div className="shelf-head"><h2>Most played this month</h2></div>
                  <div className="shelf-grid">
                    {Array.from(topTracks.values()).sort((a, b) => b.count - a.count).slice(0, 8).map(({ video: item }) => (
                      <button type="button" key={item.id} className="media-card" onClick={() => playVideo(item, [item])}>
                        <Cover src={item.thumbnail_url} className="media-art" />
                        <strong>{item.title}</strong><small>{item.author_name}</small>
                        <span className="card-play"><Icon name="play" size={18} /></span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {videos.length > 0 && (
                <section className="shelf">
                  <div className="shelf-head"><h2>Recently added</h2><button type="button" className="text-link" onClick={() => navigate('Library')}>Show all</button></div>
                  <div className="shelf-grid">
                    {videos.filter((item) => added[item.id]).sort((a, b) => added[b.id] - added[a.id]).slice(0, 8).map((item) => (
                      <button type="button" key={item.id} className="media-card" onClick={() => playVideo(item, videos)}>
                        <Cover src={item.thumbnail_url} className="media-art" />
                        <strong>{item.title}</strong><small>{item.author_name}</small>
                        <span className="card-play"><Icon name="play" size={18} /></span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {playlists.length > 0 && (
                <section className="shelf">
                  <div className="shelf-head"><h2>Your playlists</h2><button type="button" className="text-link" onClick={() => navigate('Library')}>Show all</button></div>
                  <div className="shelf-grid">
                    {playlists.slice(0, 8).map((item) => (
                      <button type="button" key={item.id} className="media-card" onClick={() => { setSelectedListId(item.id); navigate('My playlist'); }}>
                        <PlaylistCover tracks={playlistTracksFor(item)} className="media-art" />
                        <strong>{item.name}</strong><small>{item.ids.length} songs</small>
                        <span className="card-play"><Icon name="play" size={18} /></span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {isNative && playlists.some((item) => item.ids.includes(resumeLists[item.id]?.videoId)) && (
                <section className="shelf">
                  <div className="shelf-head"><h2>Continue your playlists</h2></div>
                  <div className="chip-row">
                    {playlists.filter((item) => item.ids.includes(resumeLists[item.id]?.videoId)).map((item) => (
                      <button type="button" className="chip" key={item.id} onClick={() => {
                        const saved = resumeLists[item.id];
                        const rows = item.ids.flatMap((id) => {
                          const track = videos.find((candidate) => candidate.id === id);
                          return track ? [entry(track)] : [];
                        });
                        const index = rows.findIndex((row) => row.video.id === saved.videoId);
                        if (index >= 0) playEntries(rows, index, saved.seconds, item.id);
                      }}><Icon name="play" size={13} /> {item.name}</button>
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}

          {page === 'Search' && (
            <div className="view search-view">
              <div className="page-head search-head">
                <h1>Search</h1>
                {isNative && (
                  <div className="segmented" role="group" aria-label="Search catalog">
                    <button type="button" className={musicSearch ? 'active' : ''} aria-pressed={musicSearch} onClick={() => {
                      setMusicSearch(true); searchRequest.current++; setMatches([]); setSearchStatus('');
                      if (query.trim()) runSearch(query);
                    }}>Music</button>
                    <button type="button" className={!musicSearch ? 'active' : ''} aria-pressed={!musicSearch} onClick={() => {
                      setMusicSearch(false); searchRequest.current++; setMatches([]); setSearchStatus('');
                      if (query.trim()) runSearch(query);
                    }}>All videos</button>
                  </div>
                )}
              </div>

              {room.inRoom && (
                <div className="room-banner" role="status">
                  <Icon name="people" size={18} />
                  <span>In room <strong>{room.code}</strong> — tapping a song adds it to the shared queue ({room.myUpcoming}/5 waiting).</span>
                  <button type="button" className="text-link" onClick={() => navigate('Together')}>Open room</button>
                </div>
              )}

              {!hasSearch && !query.trim() ? (
                <div className="search-idle">
                  {recentSearches.length > 0 && (
                    <section>
                      <div className="shelf-head"><h2>Recent searches</h2><button type="button" className="text-link" onClick={() => setRecentSearches([])}>Clear</button></div>
                      <div className="chip-row">
                        {recentSearches.map((term) => (
                          <button type="button" className="chip chip-search" key={term} onClick={() => runSearch(term)}>
                            <Icon name="search" size={14} /> {term}
                          </button>
                        ))}
                      </div>
                    </section>
                  )}
                  <section>
                    <h2>Browse your library</h2>
                    <div className="shelf-grid browse-grid">
                      <button type="button" className="browse-card browse-green" onClick={() => navigate('Liked videos')}>
                        <strong>Liked Songs</strong><small>{likes.length} songs</small><Icon name="heart-filled" size={44} />
                      </button>
                      {isNative && <button type="button" className="browse-card browse-blue" onClick={() => navigate('Offline')}>
                        <strong>Downloads</strong><small>{offlineItems.length} offline</small><Icon name="downloaded" size={44} />
                      </button>}
                      <button type="button" className="browse-card browse-orange" onClick={() => navigate('Library')}>
                        <strong>Your Library</strong><small>{videos.length} songs</small><Icon name="library" size={44} />
                      </button>
                      <button type="button" className="browse-card browse-purple" onClick={() => navigate('Queue')}>
                        <strong>Queue</strong><small>{queue.length} tracks</small><Icon name="queue" size={44} />
                      </button>
                      <button type="button" className="browse-card browse-pink" onClick={() => navigate('Together')}>
                        <strong>Listen Together</strong><small>{room.inRoom ? `Room ${room.code} · ${room.members.length} ${room.members.length === 1 ? 'person' : 'people'}` : 'Listen in sync with friends'}</small><Icon name="people" size={44} />
                      </button>
                    </div>
                  </section>
                  {!isNative && <p className="search-hint">Search YouTube for any song, artist or video. Press Enter to start.</p>}
                </div>
              ) : (
                <div className="search-results">
                  <div className="search-summary" ref={searchResultsHeading}>
                    <h2>{searchBusy ? 'Searching…' : hasSearch ? `Results for “${query.trim()}”` : 'From your library'}</h2>
                    <span>{shown.length} {shown.length === 1 ? 'track' : 'tracks'}</span>
                  </div>

                  {searchBusy && (
                    <div className="skeleton-list" aria-hidden="true">
                      {[0, 1, 2, 3, 4].map((row) => <div className="skeleton-row" key={row}><i /><span><b /><em /></span></div>)}
                    </div>
                  )}

                  {!searchBusy && shown.length > 0 && shown.map((item, index) => pageRow(item, index, shown))}

                  {!searchBusy && !shown.length && (
                    <div className="empty-state">
                      <span className="empty-icon"><Icon name="search" size={24} /></span>
                      <h2>{isNative ? searchStatus || 'No matching videos' : searchMessage || 'No results found'}</h2>
                      <p>{isNative ? 'Try a different spelling or switch to All videos.' : 'Try another spelling, or switch to All videos on Android.'}</p>
                      {query.trim() && !isNative && <button type="button" className="secondary" onClick={() => runWebSearch(query)}>Try again</button>}
                    </div>
                  )}

                  {!isNative && !searchMessage && !searchBusy && !shown.length && !hasSearch && query.trim() && (
                    <p className="search-hint">Press Enter to search YouTube.</p>
                  )}
                </div>
              )}
            </div>
          )}

          {page === 'Library' && (
            <div className="view library-view">
              <div className="page-head">
                <h1>Your Library</h1>
                <div className="page-head-actions">
                  <button type="button" className="secondary" onClick={() => setPlaylistDialog({ name: '' })}><Icon name="plus" size={17} /> Create</button>
                  {(isNative || canImportSpotify) && <button type="button" className="secondary" onClick={() => importDialog.current?.showModal()}><Icon name="import" size={17} /> Import</button>}
                </div>
              </div>

              <div className="library-toolbar">
                <div className="chip-row">
                  {([
                    ['all', 'All'],
                    ['playlists', 'Playlists'],
                    ['liked', 'Liked'],
                    ...(isNative ? [['downloads', 'Downloads'] as const] : []),
                  ] as const).map(([key, label]) => (
                    <button type="button" key={key} className={'chip' + (libraryFilter === key ? ' active' : '')}
                      aria-pressed={libraryFilter === key} onClick={() => setLibraryFilter(key)}>{label}</button>
                  ))}
                </div>
                <div className="toolbar-right">
                  <input className="library-search" aria-label="Filter your library" placeholder="Filter library"
                    value={libraryQuery} onChange={(event) => setLibraryQuery(event.target.value)} />
                  <label className="sort-control"><Icon name="sort" size={16} />
                    <select aria-label="Sort library" value={librarySort} onChange={(event) => setLibrarySort(event.target.value as 'recent' | 'title' | 'tracks')}>
                      <option value="recent">Recent</option><option value="title">Title</option><option value="tracks">Tracks</option>
                    </select>
                  </label>
                  <div className="view-toggle" role="group" aria-label="Library layout">
                    <button type="button" className={libraryView === 'grid' ? 'active' : ''} aria-pressed={libraryView === 'grid'} aria-label="Grid view" onClick={() => setLibraryView('grid')}><Icon name="grid" size={18} /></button>
                    <button type="button" className={libraryView === 'list' ? 'active' : ''} aria-pressed={libraryView === 'list'} aria-label="List view" onClick={() => setLibraryView('list')}><Icon name="list" size={18} /></button>
                  </div>
                </div>
              </div>

              {error && <p role="alert" className="form-error">{error}</p>}

              {libraryFilter === 'liked' ? (
                likedTracks.length ? likedTracks.map((item, index) => pageRow(item, index, likedTracks)) : (
                  <div className="empty-state"><span className="empty-icon"><Icon name="heart" size={24} /></span><h2>No liked songs yet</h2><p>Tap the heart on any song to save it here.</p></div>
                )
              ) : libraryFilter === 'downloads' ? (
                offlineItems.length ? offlineItems.map((item) => (
                  <div className="download-row" key={item.id}>
                    <Cover src={item.thumbnail_url} className="row-art" rounded="sm" />
                    <span className="row-copy"><strong>{item.title}</strong><small>{item.author_name} · {(item.size / 1048576).toFixed(1)} MB</small></span>
                    <button type="button" className="icon-button" aria-label={'Remove download of ' + item.title}
                      onClick={() => setRemoveDownload({ id: item.id, title: item.title, author_name: item.author_name, thumbnail_url: item.thumbnail_url })}><Icon name="trash" size={18} /></button>
                  </div>
                )) : <div className="empty-state"><span className="empty-icon"><Icon name="download" size={24} /></span><h2>No downloads yet</h2><p>Open a song's menu to save it for offline listening.</p></div>
              ) : sortedPlaylists.length || youtubePlaylists.length || likedTracks.length ? (
                libraryView === 'grid' ? (
                  <div className="library-grid">
                    <button type="button" className="media-card" onClick={() => navigate('Liked videos')}>
                      <LikedCover className="media-art" />
                      <strong>Liked Songs</strong><small>Playlist · {likes.length} songs</small>
                      <span className="card-play"><Icon name="play" size={18} /></span>
                    </button>
                    {isNative && (
                      <button type="button" className="media-card" onClick={() => navigate('Offline')}>
                        <span className="media-art download-cover"><Icon name="download" size={34} /></span>
                        <strong>Downloads</strong><small>{offlineItems.length} songs offline</small>
                        <span className="card-play"><Icon name="play" size={18} /></span>
                      </button>
                    )}
                    {sortedPlaylists.map((item) => (
                      <div className="media-card-wrap" key={item.id}>
                        <button type="button" className="media-card" onClick={() => { setSelectedListId(item.id); navigate('My playlist'); }}>
                          <PlaylistCover tracks={playlistTracksFor(item)} className="media-art" />
                          <strong>{item.name}</strong><small>Playlist · {item.ids.length} songs</small>
                          <span className="card-play"><Icon name="play" size={18} /></span>
                        </button>
                        <details className="card-menu" onClick={(event) => {
                          if ((event.target as HTMLElement).closest('button')) event.currentTarget.open = false;
                        }}>
                          <summary className="icon-button" aria-label={'Options for ' + item.name}><Icon name="more" size={18} /></summary>
                          <div className="card-menu-pop">
                            <button type="button" onClick={() => setPlaylistDialog({ id: item.id, name: item.name })}><Icon name="edit" size={16} /> Rename</button>
                            {!item.source && <button type="button" className="is-danger" onClick={() => setPlaylistToDelete(item)}><Icon name="trash" size={16} /> Delete</button>}
                          </div>
                        </details>
                      </div>
                    ))}
                    {youtubePlaylists.map((item) => (
                      <button type="button" key={item.id} className="media-card" onClick={() => { setPlaylist(item); navigate('Playlist'); }}>
                        <span className="media-art youtube-cover"><Icon name="video" size={34} /></span>
                        <strong>{item.title}</strong><small>YouTube playlist</small>
                        <span className="card-play"><Icon name="play" size={18} /></span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="library-rows">
                    <button type="button" className="library-row" onClick={() => navigate('Liked videos')}>
                      <LikedCover className="row-art" /><span className="row-copy"><strong>Liked Songs</strong><small>Playlist · {likes.length} songs</small></span><Icon name="chevron-right" size={18} />
                    </button>
                    {sortedPlaylists.map((item) => (
                      <button type="button" key={item.id} className="library-row" onClick={() => { setSelectedListId(item.id); navigate('My playlist'); }}>
                        <PlaylistCover tracks={playlistTracksFor(item)} className="row-art" />
                        <span className="row-copy"><strong>{item.name}</strong><small>Playlist · {item.ids.length} songs</small></span>
                        <Icon name="chevron-right" size={18} />
                      </button>
                    ))}
                    {youtubePlaylists.map((item) => (
                      <button type="button" key={item.id} className="library-row" onClick={() => { setPlaylist(item); navigate('Playlist'); }}>
                        <span className="row-art youtube-cover"><Icon name="video" size={20} /></span>
                        <span className="row-copy"><strong>{item.title}</strong><small>YouTube playlist</small></span>
                        <Icon name="chevron-right" size={18} />
                      </button>
                    ))}
                  </div>
                )
              ) : (
                <div className="empty-state">
                  <span className="empty-icon"><Icon name="library" size={24} /></span>
                  <h2>Your library is empty</h2>
                  <p>Create a playlist, add a YouTube link, or like a song to get started.</p>
                  <div className="empty-actions">
                    <button type="button" className="primary" onClick={() => setPlaylistDialog({ name: '' })}><Icon name="plus" size={16} /> Create playlist</button>
                    {(isNative || canImportSpotify) && <button type="button" className="secondary" onClick={() => importDialog.current?.showModal()}><Icon name="import" size={16} /> Import</button>}
                  </div>
                  <form className="empty-add" onSubmit={add}>
                    <input aria-label="YouTube link" placeholder="Paste a YouTube link" value={url} onChange={(event) => setUrl(event.target.value)} required />
                    <button className="secondary" disabled={busy || !url.trim()}>{busy ? 'Adding…' : 'Add song'}</button>
                  </form>
                </div>
              )}

              {(isNative || canImportSpotify) && (
                <dialog ref={importDialog} className="modal import-modal" aria-labelledby="import-title"
                  onClose={() => importTrigger.current?.focus()}>
                  <div className="modal-sheet">
                    <span className="sheet-handle" aria-hidden="true" />
                    <header className="modal-head">
                      <div><h2 id="import-title">Import playlist</h2>
                        <p>{isNative ? (canImportSpotify ? 'YouTube or Spotify playlist' : 'YouTube playlist') : 'Spotify playlist'}</p></div>
                      <button type="button" className="icon-button" aria-label="Close" onClick={() => importDialog.current?.close()}><Icon name="close" size={18} /></button>
                    </header>
                    <form className="modal-form" onSubmit={importPlaylist}>
                      <input data-autofocus aria-label="Playlist link" placeholder="Paste a playlist link" value={playlistUrl}
                        required onChange={(event) => setPlaylistUrl(event.target.value)} />
                      <div className="modal-actions">
                        <button type="button" className="secondary" onClick={() => importDialog.current?.close()}>Cancel</button>
                        <button className="primary" disabled={importing}>{importing ? 'Importing…' : 'Import'}</button>
                      </div>
                    </form>
                    {importStatus && <p role="status" className="import-status">{importStatus}</p>}
                  </div>
                </dialog>
              )}

              {spotifyMissed.length > 0 && (page === 'Library' || page === 'My playlist') && (
                <details className="missed-list">
                  <summary>Unmatched songs ({spotifyMissed.length})</summary>
                  <ul>{spotifyMissed.map((title, index) => <li key={index}>{title}</li>)}</ul>
                </details>
              )}
            </div>
          )}

          {page === 'My playlist' && selectedList && (
            <div className="view collection-view">
              <header className="collection-hero">
                <PlaylistCover tracks={listTracks} className="collection-art" />
                <div className="collection-copy">
                  <span className="collection-type">{selectedList.source ? 'YouTube playlist' : 'Playlist'}</span>
                  <h1>{selectedList.name}</h1>
                  <p>{selectedList.ids.length} songs{totalSeconds(listTracks) ? ` · ${clock(totalSeconds(listTracks))}` : ''}{selectedList.source ? ' · Linked to YouTube' : ''}</p>
                </div>
              </header>

              {playlistQueue.length > 0 && (
                <div className="collection-actions">
                  <button type="button" className="play-fab" aria-label="Play playlist" onClick={() => playPlaylist(playlistQueue, false)}><Icon name="play" size={22} /></button>
                  <button type="button" className="play-fab secondary-fab" aria-label="Shuffle playlist" onClick={() => playPlaylist(playlistQueue, true)}><Icon name="shuffle" size={20} /></button>
                  {isNative && <button type="button" className="icon-button" aria-label="Download playlist" title="Download playlist"
                    onClick={() => { listTracks.forEach(nativeDownload); setActionMessage('Playlist added to downloads'); }}><Icon name="download" size={20} /></button>}
                  <button type="button" className="icon-button" aria-label="Share playlist" title="Share playlist"
                    onClick={() => sharePlaylist(selectedList, listTracks)}><Icon name="share" size={20} /></button>
                  <details className="more-menu" onClick={(event) => {
                    if ((event.target as HTMLElement).closest('button')) event.currentTarget.open = false;
                  }}>
                    <summary className="icon-button" aria-label="Playlist options"><Icon name="more" size={20} /></summary>
                    <div className="more-pop">
                      {!selectedList.source && <button type="button" onClick={() => setPlaylistDialog({ id: selectedList.id, name: selectedList.name })}><Icon name="edit" size={16} /> Rename playlist</button>}
                      {isNative && selectedList.source && <button type="button" disabled={importing} onClick={() => syncPlaylist(selectedList.source!)}><Icon name="repeat" size={16} /> Refresh from YouTube</button>}
                      {selectedList.source && <button type="button" onClick={() => {
                        const id = uuid();
                        setPlaylists((items) => [...items, { id, name: selectedList.name + ' (copy)', ids: [...selectedList.ids] }]);
                        setSelectedListId(id);
                        setActionMessage('Editable copy created');
                      }}><Icon name="import" size={16} /> Make editable copy</button>}
                      {!selectedList.source && <button type="button" className="is-danger" onClick={() => setPlaylistToDelete(selectedList)}><Icon name="trash" size={16} /> Delete playlist</button>}
                    </div>
                  </details>
                </div>
              )}

              {selectedList.source && <p className="collection-note">Linked to YouTube · {selectedList.refreshedAt
                ? 'Refreshed ' + new Date(selectedList.refreshedAt).toLocaleString()
                : 'Refresh date unknown'}</p>}

              <div className="collection-toolbar">
                <h2>Tracks</h2>
                <input aria-label="Search playlist" placeholder="Search in playlist" value={listQuery}
                  onChange={(event) => setListQuery(event.target.value)} />
                <label className="sort-control"><Icon name="sort" size={16} />
                  <select aria-label="Playlist order" value={listSort} onChange={(event) => setListSort(event.target.value)}>
                    <option value="manual">Custom order</option><option value="title">Title</option>
                    <option value="artist">Artist</option><option value="added">Date added</option>
                  </select>
                </label>
                <button type="button" className="secondary" onClick={() => {
                  if (editingTracks || listSelection.length) { setEditingTracks(false); setListSelection([]); }
                  else setEditingTracks(true);
                }}>{editingTracks || listSelection.length ? 'Done' : 'Edit'}</button>
              </div>

              {listSelection.length > 0 && (
                <div className="bulk-bar">
                  <strong>{listSelection.length} selected</strong>
                  {isNative && <button type="button" className="secondary" onClick={() => {
                    listRows.filter(({ offset }) => listSelection.includes(offset)).forEach(({ video }) => nativeDownload(video));
                    setActionMessage('Selected songs added to downloads');
                  }}><Icon name="download" size={15} /> Download</button>}
                  <select aria-label="Add selected to playlist" value="" onChange={(event) => {
                    const destinationId = event.target.value;
                    if (!destinationId) return;
                    const ids = listRows.filter(({ offset }) => listSelection.includes(offset)).map(({ video }) => video.id);
                    setPlaylists((items) => items.map((item) => item.id === destinationId && !item.source
                      ? withPlaylistIds(item, [...item.ids, ...ids], Date.now()) : item));
                    setListSelection([]);
                    setActionMessage('Added to playlist');
                  }}>
                    <option value="">Add to playlist…</option>
                    {playlists.filter((item) => !item.source && item.id !== selectedListId).map((item) =>
                      <option key={item.id} value={item.id}>{item.name}</option>)}
                  </select>
                  {!selectedList.source && <button type="button" className="danger" onClick={() => {
                    if (window.confirm('Remove ' + listSelection.length + ' selected entries?')) {
                      removePlaylistRows(listSelection);
                      setListSelection([]);
                    }
                  }}><Icon name="trash" size={15} /> Remove</button>}
                  <button type="button" className="text-link" onClick={() => setListSelection([])}>Clear</button>
                </div>
              )}

              {!selectedList.source && editingTracks && new Set(selectedList.ids).size < selectedList.ids.length && (
                <div className="collection-notice">
                  <span>This playlist has duplicate entries.</span>
                  <button type="button" className="text-link" onClick={() => {
                    const ids = [...new Set(selectedList.ids)];
                    const count = selectedList.ids.length - ids.length;
                    if (count && window.confirm('Remove ' + count + ' duplicate entries?')) {
                      setPlaylists((items) => items.map((item) => item.id === selectedList.id ? withPlaylistIds(item, ids) : item));
                    }
                  }}>Remove duplicates</button>
                </div>
              )}

              {importStatus && <p role="status" className="import-status">{importStatus}</p>}

              {listTracks.length ? listTracks.map((item, index) => (
                page === 'My playlist' ? (
                  <div className={'playlist-select-row' + (editingTracks || listSelection.length ? ' selecting' : '')} key={listRows[index].row.key}
                    onPointerDown={(event) => {
                      if (event.button !== 0 || !(event.target as HTMLElement).closest('.track-play')) return;
                      cancelSelectionHold();
                      suppressSelectionClick.current = false;
                      selectionStart.current = { x: event.clientX, y: event.clientY };
                      selectionHold.current = setTimeout(() => {
                        suppressSelectionClick.current = true;
                        setListSelection((items) => items.includes(listRows[index].offset)
                          ? items : [...items, listRows[index].offset]);
                      }, 500);
                    }}
                    onPointerMove={(event) => {
                      if (Math.hypot(event.clientX - selectionStart.current.x, event.clientY - selectionStart.current.y) > 10) cancelSelectionHold();
                    }}
                    onPointerUp={cancelSelectionHold}
                    onPointerCancel={cancelSelectionHold}
                    onContextMenu={(event) => event.preventDefault()}
                    onClickCapture={(event) => {
                      if (!(event.target as HTMLElement).closest('.track-play')) return;
                      if (suppressSelectionClick.current) {
                        suppressSelectionClick.current = false;
                        event.preventDefault();
                        event.stopPropagation();
                      } else if (editingTracks || listSelection.length) {
                        event.preventDefault();
                        event.stopPropagation();
                        const offset = listRows[index].offset;
                        setListSelection((items) => items.includes(offset)
                          ? items.filter((value) => value !== offset) : [...items, offset]);
                      }
                    }}
                    data-reorder-group="playlist" data-reorder-index={listRows[index].offset}>
                    {(editingTracks || listSelection.length > 0) && (
                      <div className="row-edit">
                        <input type="checkbox" aria-label={'Select ' + item.title}
                          checked={listSelection.includes(listRows[index].offset)}
                          onChange={(event) => {
                            const offset = listRows[index].offset;
                            setListSelection((items) => event.target.checked
                              ? [...items, offset] : items.filter((value) => value !== offset));
                          }} />
                        {!selectedList.source && !listQuery && listSort === 'manual' && (
                          <>
                            {dragHandle('playlist', listRows[index].offset, movePlaylistRow)}
                            <button type="button" className="icon-button" aria-label="Move playlist entry up" disabled={index === 0}
                              onClick={() => movePlaylistRow(listRows[index].offset, listRows[index - 1].offset)}><Icon name="chevron-down" size={16} className="flip-y" /></button>
                            <button type="button" className="icon-button" aria-label="Move playlist entry down" disabled={index === listRows.length - 1}
                              onClick={() => movePlaylistRow(listRows[index].offset, listRows[index + 1].offset)}><Icon name="chevron-down" size={16} /></button>
                          </>
                        )}
                      </div>
                    )}
                    {pageRow(item, index, shown, !selectedList.source)}
                  </div>
                ) : pageRow(item, index, shown)
              )) : (
                <div className="empty-state">
                  <span className="empty-icon"><Icon name="music" size={24} /></span>
                  <h2>{listQuery ? 'No tracks match' : 'This playlist is empty'}</h2>
                  <p>{listQuery ? 'Try a different search.' : 'Use a song\'s More menu to add it to this playlist.'}</p>
                </div>
              )}
              {options.suggestions && !editingTracks && !listQuery && selectedList.ids.length>0 && <section className="shelf">
                <div className="shelf-head"><h2>Recommended for this playlist</h2>
                  <button className="text-link" onClick={()=>refreshPicks(n=>n+1)}>Refresh</button></div>
                {suggested.map((item,i)=>pickLine(item,i,suggested,true))}
                {!suggested.length&&<p className="settings-empty" role="status">{discovery.loading?'Looking for songs…':'No fresh matches yet.'}</p>}
              </section>}
            </div>
          )}

          {page === 'Liked videos' && (
            <div className="view collection-view">
              <header className="collection-hero liked-hero">
                <LikedCover className="collection-art" />
                <div className="collection-copy">
                  <span className="collection-type">Playlist</span>
                  <h1>Liked Songs</h1>
                  <p>{likedTracks.length} songs{totalSeconds(likedTracks) ? ` · ${clock(totalSeconds(likedTracks))}` : ''}</p>
                </div>
              </header>
              <div className="collection-actions">
                <button type="button" className="play-fab" aria-label="Play liked songs" disabled={!likedTracks.length} onClick={() => playPlaylist(likedTracks, false)}><Icon name="play" size={22} /></button>
                <button type="button" className="play-fab secondary-fab" aria-label="Shuffle liked songs" disabled={!likedTracks.length} onClick={() => playPlaylist(likedTracks, true)}><Icon name="shuffle" size={20} /></button>
                {isNative && likedTracks.length > 0 && <button type="button" className="icon-button" aria-label="Download liked songs" title="Download all"
                  onClick={() => { likedTracks.forEach(nativeDownload); setActionMessage('Liked songs added to downloads'); }}><Icon name="download" size={20} /></button>}
              </div>
              {likedTracks.length ? likedTracks.map((item, index) => pageRow(item, index, likedTracks)) : (
                <div className="empty-state">
                  <span className="empty-icon"><Icon name="heart" size={24} /></span>
                  <h2>Songs you like live here</h2>
                  <p>Tap the heart on any song to save it to Liked Songs.</p>
                  <button type="button" className="secondary" onClick={() => navigate('Search')}>Find songs</button>
                </div>
              )}
            </div>
          )}

          {page === 'Playlist' && (
            <div className="view collection-view">
              <header className="collection-hero">
                <Cover src={playlistTracks[0]?.thumbnail_url} className="collection-art" />
                <div className="collection-copy">
                  <span className="collection-type">YouTube playlist</span>
                  <h1>{playlist?.title || 'Playlist'}</h1>
                  <p>{playlistTracks.length} songs{playlistStatus ? ' · loading' : ''}</p>
                </div>
              </header>
              {playlistQueue.length > 0 && (
                <div className="collection-actions">
                  <button type="button" className="play-fab" aria-label="Play playlist" onClick={() => playPlaylist(playlistQueue, false)}><Icon name="play" size={22} /></button>
                  <button type="button" className="play-fab secondary-fab" aria-label="Shuffle playlist" onClick={() => playPlaylist(playlistQueue, true)}><Icon name="shuffle" size={20} /></button>
                  {isNative && <button type="button" className="icon-button" aria-label="Download playlist" title="Download playlist"
                    onClick={() => { playlistQueue.forEach(nativeDownload); setActionMessage('Playlist added to downloads'); }}><Icon name="download" size={20} /></button>}
                </div>
              )}
              {playlistStatus ? (
                <p className="empty-state" role="status">{playlistStatus}</p>
              ) : playlistTracks.map((item, index) => pageRow(item, index, playlistTracks))}
            </div>
          )}

          {page === 'Queue' && (
            <div className="view queue-view">
              <div className="page-head">
                <h1>Queue</h1>
                {room.inRoom && <span className="room-queue-note">Shared room queue — manage it in <button type="button" className="text-link" onClick={() => navigate('Together')}>Together</button></span>}
                {!room.inRoom && queue.length > 0 && <button type="button" className="secondary" onClick={() => {
                  stopRadio();setSmart(false);
                  replaceUpcoming(current?queue.slice(0,currentQueueIndex+1):[]);
                  setActionMessage('Queue cleared');
                }}>Clear upcoming</button>}
              </div>
              {radioSeed && (
                <div className="radio-note">
                  <span><Icon name="radio" size={17} /> Radio is on{radioLoading ? ' · loading more…' : ''}</span>
                  <button type="button" className="text-link" onClick={()=>{stopRadio();radioSeeds.current.add(queue.at(-1)?.video.id||'');}}>Stop radio</button>
                </div>
              )}
              {queue.length ? queue.map((item, index) => (
                <Fragment key={item.key}>
                  {index === 0 && currentQueueIndex > 0 && <h2 className="queue-section-title">Played</h2>}
                  {index === currentQueueIndex && <h2 className="queue-section-title">Now playing</h2>}
                  {index === currentQueueIndex + 1 && <h2 className="queue-section-title">Up next</h2>}
                  <div className={'queue-row' + (item.key === current?.key ? ' is-current' : '')}
                    data-reorder-group="queue" data-reorder-index={index}>
                    <button type="button" className="queue-main" onClick={() => playEntries(queue, index)}>
                      <span className="queue-index" aria-hidden="true">{item.key === current?.key
                        ? <span className={'playing-bars' + (playing ? ' is-animated' : '')}><i /><i /><i /></span>
                        : index + 1}</span>
                      <Cover src={item.video.thumbnail_url} className="row-art" rounded="sm" />
                      <span className="row-copy"><strong>{item.video.title}</strong><small>{item.video.author_name}</small></span>
                    </button>
                    <div className="queue-actions">
                      {(item.reason||item.recommended)&&<button className="icon-button taste-mark" aria-label="Why this song?" onClick={()=>setWhy({video:item.video,via:'related',reason:item.reason})}>✦</button>}
                      {editableQueue && !room.inRoom && index > currentQueueIndex && dragHandle('queue', index, (from, to) => {
                        if (from === to || to <= currentQueueIndex) return;
                        const ordered = [...queue];
                        ordered.splice(to, 0, ...ordered.splice(from, 1));
                        replaceUpcoming(ordered);
                      })}
                      {editableQueue && !room.inRoom && index > currentQueueIndex && [-1, 1].map((direction) => (
                        <button type="button" className="icon-button" key={direction}
                          aria-label={direction < 0 ? 'Move up' : 'Move down'}
                          disabled={index <= currentQueueIndex || index + direction <= currentQueueIndex
                            || index + direction < 0 || index + direction >= queue.length}
                          onClick={() => {
                            const ordered = [...queue];
                            ordered.splice(index + direction, 0, ...ordered.splice(index, 1));
                            replaceUpcoming(ordered);
                          }}><Icon name="chevron-down" size={16} className={direction < 0 ? 'flip-y' : ''} /></button>
                      ))}
                      {editableQueue && !room.inRoom && index > currentQueueIndex && (
                        <button type="button" className="icon-button" aria-label="Remove from queue"
                          onClick={() => {
                            if(item.recommended)taste.signal(item.video,'shown');
                            replaceUpcoming(queue.filter(row=>row.key!==item.key));
                            setActionMessage('Removed from queue');
                          }}><Icon name="close" size={16} /></button>
                      )}
                    </div>
                  </div>
                </Fragment>
              )) : (
                <div className="empty-state">
                  <span className="empty-icon"><Icon name="queue" size={24} /></span>
                  <h2>Your queue is empty</h2>
                  <p>Find something to play and add songs to the queue.</p>
                  <button type="button" className="primary" onClick={() => navigate('Search')}>Browse music</button>
                </div>
              )}
            </div>
          )}

          {page === 'Together' && (
            <Together
              room={room}
              playing={playing}
              defaultName={syncSession?.user.email?.split('@')[0] || ''}
              onCreate={createRoom}
              onJoin={joinRoom}
              onBrowse={() => navigate('Search')}
            />
          )}

          {page === 'Offline' && (
            <div className="view downloads-view">
              <div className="page-head">
                <h1>Downloads</h1>
                {offlineItems.length > 0 && <span className="page-count">{(offlineItems.reduce((sum, item) => sum + item.size, 0) / 1048576).toFixed(1)} MB used</span>}
              </div>

              {activeJobs.length > 0 && (
                <section className="download-section">
                  <h2>Downloading</h2>
                  {activeJobs.map((job) => {
                    const percent = job.total > 0 ? Math.min(100, Math.floor(job.received / job.total * 100)) : undefined;
                    return (
                      <div className="download-job" key={job.id}>
                        <Cover src={job.thumbnail_url} className="row-art" rounded="sm" />
                        <div className="download-copy">
                          <strong>{job.title}</strong><small>{job.author_name} · {job.status}</small>
                          <progress aria-label={'Download progress for ' + job.title}
                            max={job.total > 0 ? job.total : 1} value={percent === undefined ? undefined : Math.min(job.total, job.received)} />
                          <small>{(job.received / 1048576).toFixed(1)} MB{percent !== undefined ? ` · ${percent}%` : ''}</small>
                        </div>
                        <button type="button" className="secondary" aria-label={'Cancel download of ' + job.title}
                          onClick={() => nativeCancelDownload(job.id)}>Cancel</button>
                      </div>
                    );
                  })}
                </section>
              )}

              {failedJobs.length > 0 && (
                <section className="download-section">
                  <h2>Needs attention</h2>
                  {failedJobs.map((job) => (
                    <div className="download-job" key={job.id}>
                      <Cover src={job.thumbnail_url} className="row-art" rounded="sm" />
                      <div className="download-copy"><strong>{job.title}</strong><small>{job.author_name} · {job.status}</small></div>
                      <button type="button" className="secondary" aria-label={'Retry download of ' + job.title}
                        onClick={() => nativeRetryDownload(job.id)}>Retry</button>
                    </div>
                  ))}
                </section>
              )}

              <section className="download-section">
                <h2>Downloaded</h2>
                {offlineItems.length ? offlineItems.map((item, index) => {
                  const asVideo: Video = { id: item.id, title: item.title, author_name: item.author_name, thumbnail_url: item.thumbnail_url };
                  return (
                    <div className="download-row" key={item.id}>
                      <button type="button" className="download-main" onClick={() => playEntries(
                        offlineItems.map((row) => entry({ id: row.id, title: row.title, author_name: row.author_name, thumbnail_url: row.thumbnail_url })), index)}>
                        <Cover src={item.thumbnail_url} className="row-art" rounded="sm" />
                        <span className="row-copy"><strong>{item.title}</strong><small>{item.author_name} · {(item.size / 1048576).toFixed(1)} MB</small></span>
                      </button>
                      <button type="button" className="icon-button" aria-label={'Remove download of ' + item.title}
                        onClick={() => setRemoveDownload(asVideo)}><Icon name="trash" size={18} /></button>
                    </div>
                  );
                }) : (
                  <div className="empty-state">
                    <span className="empty-icon"><Icon name="download" size={24} /></span>
                    <h2>Nothing downloaded yet</h2>
                    <p>Download songs to keep listening without a connection.</p>
                    <button type="button" className="secondary" onClick={() => navigate('Library')}>Go to library</button>
                  </div>
                )}
              </section>
            </div>
          )}

          {page === 'Settings' && (
            <div className="view settings-view">
              <div className="page-head"><h1>Settings</h1></div>

              <section className="settings-card">
                <h2>Account</h2>
                <button type="button" className="setting-link" onClick={() => navigate('Sync')}>
                  <span className="setting-avatar">{syncSession ? (syncSession.user.email || 'U').slice(0, 1).toUpperCase() : <Icon name="user" size={20} />}</span>
                  <span className="row-copy"><strong>{syncSession ? syncSession.user.email : 'Sign in to sync'}</strong>
                    <small>{syncSession ? 'Likes, playlists and history across devices' : 'Keep your library everywhere you use Spotitube'}</small></span>
                  <Icon name="chevron-right" size={18} />
                </button>
                {syncError && <p role="alert">{syncError}</p>}
                {!isNative && <a className="setting-link" href="/auth/google"><Icon name="external" size={18} /><span className="row-copy"><strong>YouTube account</strong><small>Connect to load your YouTube playlists</small></span><Icon name="chevron-right" size={18} /></a>}
              </section>

              <section className="settings-card">
                <h2>Playback</h2>
                <label className="setting-row"><span>Normalize volume<small>Keep loudness consistent between songs.</small></span>
                  <input type="checkbox" checked={normalize} onChange={(event) => setNormalize(event.target.checked)} /></label>
                <label className="setting-row"><span>Repeat</span>
                  <select value={repeat} onChange={(event) => setRepeat(+event.target.value)}>
                    <option value={0}>Off</option><option value={1}>Queue</option><option value={2}>Song</option>
                  </select></label>
                <label className="setting-row"><span>Volume{isNative ? ` and boost · ${volume}%` : ''}</span>
                  <input type="range" min="0" max={isNative ? 300 : 100} value={volume}
                    onChange={(event) => applyVolume(+event.target.value)} /></label>
                {isNative && <div className="setting-row"><span>Mute<small>Keep the current volume for later.</small></span>
                  <button type="button" className="secondary" aria-pressed={volume === 0} onClick={toggleMute}>{volume === 0 ? 'Unmute' : 'Mute'}</button></div>}
                <label className="setting-row"><span>Autoplay similar songs<small>Keep related music playing when the queue ends.</small></span>
                  <input type="checkbox" checked={autoplay} onChange={(event) => taste.option('autoplay',event.target.checked)} /></label>
                <label className="setting-row"><span>Sleep timer{sleepEndAt ? <small>Pauses at {new Date(sleepEndAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</small> : <small>Pause playback after a while.</small>}</span>
                  <select aria-label="Sleep timer" value={sleepMinutes} onChange={(event) => {
                    const minutes = +event.target.value;
                    setSleepMinutes(minutes);
                    setSleepEndAt(minutes > 0 ? Date.now() + minutes * 60000 : null);
                    if (minutes > 0) setActionMessage(`Sleep timer set for ${minutes} minutes`);
                  }}>
                    <option value={0}>Off</option><option value={15}>15 minutes</option><option value={30}>30 minutes</option>
                    <option value={45}>45 minutes</option><option value={60}>1 hour</option><option value={90}>90 minutes</option>
                  </select></label>
                <label className="setting-row"><span>Playback speed</span>
                  <select aria-label="Playback speed" value={speed} onChange={(event) => setSpeed(+event.target.value)}>
                    {[0.75, 1, 1.25, 1.5, 2].map((value) => <option key={value} value={value}>{value}×</option>)}
                  </select></label>
                <div className="setting-row"><span>Audio quality<small>Highest available is always preserved.</small></span><strong>Highest</strong></div>
                <label className="setting-row"><span>Adaptive buffering<small>Adjust startup and recovery buffering to your connection.</small></span>
                  <input type="checkbox" checked={playbackSettings.adaptiveBuffering} onChange={(event) => setPlaybackSettings((s) => ({ ...s, adaptiveBuffering: event.target.checked }))} /></label>
                <label className="setting-row"><span>Adaptive preparation<small>Prepare the next song without disturbing current playback.</small></span>
                  <input type="checkbox" checked={playbackSettings.adaptivePreparation} onChange={(event) => setPlaybackSettings((s) => ({ ...s, adaptivePreparation: event.target.checked }))} /></label>
                <label className="setting-row"><span>Reduce mobile data usage<small>Limit speculative network activity on mobile data.</small></span>
                  <input type="checkbox" checked={playbackSettings.reduceMobileData} onChange={(event) => setPlaybackSettings((s) => ({ ...s, reduceMobileData: event.target.checked }))} /></label>
                <label className="setting-row"><span>Battery saver awareness<small>Reduce background preparation in battery saver mode.</small></span>
                  <input type="checkbox" checked={playbackSettings.batterySaverAware} onChange={(event) => setPlaybackSettings((s) => ({ ...s, batterySaverAware: event.target.checked }))} /></label>
                <label className="setting-row"><span>Prefer local recordings<small>Play matched files from your music folders first.</small></span>
                  <input type="checkbox" checked={playbackSettings.preferLocal} onChange={(event) => setPlaybackSettings((s) => ({ ...s, preferLocal: event.target.checked }))} /></label>
              </section>

              {isNative && (
                <section className="settings-card">
                  <h2>Storage</h2>
                  <label className="setting-row"><span>Smart Cache<small>Automatically keep eligible recordings within your allowance. Manual downloads are always protected.</small></span>
                    <input type="checkbox" checked={storageSettings.smartCacheEnabled} onChange={(event) => setStorageSettings((s) => ({ ...s, smartCacheEnabled: event.target.checked }))} /></label>
                  <div className="setting-row"><span>Cache use<small>{formatBytes(smartCache?.automaticBytes ?? 0)} of {formatBytes(storageSettings.cacheLimitBytes)} automatic · {formatBytes(smartCache?.manualBytes ?? offlineItems.reduce((sum, i) => sum + i.size, 0))} manual downloads</small></span></div>
                  <div role="progressbar" aria-label="Smart Cache use" aria-valuemin={0} aria-valuemax={storageSettings.cacheLimitBytes} aria-valuenow={Math.min(smartCache?.automaticBytes ?? 0, storageSettings.cacheLimitBytes)} style={{ height: 8, borderRadius: 4, background: 'var(--divider, #333)', overflow: 'hidden' }}>
                    <div style={{ width: `${Math.min(100, ((smartCache?.automaticBytes ?? 0) / Math.max(1, storageSettings.cacheLimitBytes)) * 100)}%`, height: '100%', background: 'var(--accent, #1db954)' }} />
                  </div>
                  <label className="setting-row"><span>Cache limit</span>
                    <select aria-label="Cache limit" value={storageSettings.cacheLimitBytes} onChange={(event) => setStorageSettings((s) => ({ ...s, cacheLimitBytes: +event.target.value }))}>
                      {[1, 2, 5, 10, 20].map((gb) => <option key={gb} value={gb * GB}>{gb} GB</option>)}
                    </select></label>
                  <label className="setting-row"><span>Wi-Fi only<small>Automatic caching only over Wi-Fi; background work pauses on mobile data.</small></span>
                    <input type="checkbox" checked={storageSettings.wifiOnly} onChange={(event) => setStorageSettings((s) => ({ ...s, wifiOnly: event.target.checked }))} /></label>
                  <label className="setting-row"><span>Automatic cleanup<small>Remove lowest-priority automatic copies when the allowance is exceeded.</small></span>
                    <input type="checkbox" checked={storageSettings.autoCleanup} onChange={(event) => setStorageSettings((s) => ({ ...s, autoCleanup: event.target.checked }))} /></label>
                  <label className="setting-row"><span>Protect manual downloads<small>Manual downloads are never removed by Smart Cache.</small></span>
                    <input type="checkbox" checked={storageSettings.protectManualDownloads} onChange={(event) => setStorageSettings((s) => ({ ...s, protectManualDownloads: event.target.checked }))} /></label>
                  <button type="button" className="secondary" onClick={async () => { await nativeClearSmartCache(); await refreshSmartCache(); setActionMessage('Automatic cache cleared'); }}>Clear automatic cache</button>
                </section>
              )}

              {isNative && (
                <section className="settings-card">
                  <h2>Local music</h2>
                  {!localMusic?.folders.length && <p className="settings-empty">No folders selected yet. Music stays where it is and plays in place.</p>}
                  {(localMusic?.folders || []).map((folder) => (
                    <div className="setting-row" key={folder}>
                      <span>{folder.split(/[\\/]/).filter(Boolean).pop() || folder}<small>{folder}</small></span>
                      <button type="button" className="secondary" onClick={async () => { await nativeRemoveMusicFolder(folder); await refreshLocalMusic(); }}>Remove</button>
                    </div>
                  ))}
                  <div className="setting-row"><span>{localMusic ? `${localMusic.recordings.length} recording${localMusic.recordings.length === 1 ? '' : 's'} indexed` : 'Not scanned yet'}</span>
                    <span>
                      <button type="button" className="secondary" onClick={async () => { await nativePickMusicFolders(); await refreshLocalMusic(); }}>Choose folder</button>{' '}
                      <button type="button" className="secondary" onClick={async () => { await nativeScanLocalMusic(); window.setTimeout(() => void refreshLocalMusic(), 1500); }}>Scan for new music</button>
                    </span></div>
                  {localMatchSuggestions.slice(0, 20).map(({ rec, matchedVideoId, matchedVideo, suggestion }) => (
                    <div className="setting-row" key={rec.id}>
                      <span>{rec.title}<small>{rec.artist || 'Unknown artist'}{rec.durationSec ? ` · ${clock(rec.durationSec)}` : ''} — {matchedVideo ? `Matched to “${matchedVideo.title}”` : suggestion ? `Suggested match: “${suggestion.video.title}” (${suggestion.result.confidence}%)` : 'No match'}</small></span>
                      <span>
                        {matchedVideo && <button type="button" className="secondary" onClick={async () => { await nativeSetLocalMatch(rec.id, null); await refreshLocalMusic(); }}>Undo match</button>}
                        {!matchedVideo && suggestion && <button type="button" className="secondary" onClick={async () => { await nativeSetLocalMatch(rec.id, suggestion.video.id); await refreshLocalMusic(); }}>Use this match</button>}
                        {!matchedVideo && suggestion && <button type="button" className="secondary" onClick={() => setRejectedLocalMatches((m) => ({ ...m, [rec.id]: suggestion.video.id }))}>Not this</button>}
                        {matchedVideoId && !matchedVideo && <small>Matched recording not in library yet</small>}
                      </span>
                    </div>
                  ))}
                  {localMusic && localMusic.recordings.length > 20 && <p className="settings-empty">Showing first 20 recordings. Matches are managed automatically above 90% confidence.</p>}
                </section>
              )}

              {isNative && (
                <section className="settings-card">
                  <h2>Playback performance</h2>
                  <div className="setting-row"><span>Current source<small>{nativeDiag?.source || '—'}{nativeDiag?.format ? ` · ${nativeDiag.format}` : ''}</small></span></div>
                  <div className="setting-row"><span>Preparation time<small>{nativeDiag?.prepareMs ? `${Math.round(nativeDiag.prepareMs)} ms` : '—'}</small></span></div>
                  <div className="setting-row"><span>Buffered ahead<small>{Math.max(0, Math.floor(buffered - time))} seconds</small></span></div>
                  <div className="setting-row"><span>Estimated transfer speed<small>{nativeDiag?.transferBps ? `${(nativeDiag.transferBps / 125000).toFixed(1)} Mbps` : '—'}</small></span></div>
                  <div className="setting-row"><span>Upcoming track<small>{nativeDiag?.nextStatus || 'idle'}</small></span></div>
                  <div className="setting-row"><span>Buffering interruptions<small>{nativeDiag?.interruptions ?? 0}</small></span></div>
                  {isAndroidNative && (
                    <label className="setting-row">
                      <span>Automatically send error reports<small>Shares technical playback errors while signed in. Song details and stream addresses stay on this device.</small></span>
                      <input type="checkbox" checked={playbackReporting.enabled}
                        onChange={(event) => playbackReporting.setEnabled(event.target.checked)} />
                    </label>
                  )}
                </section>
              )}

              {(isDesktop || isAndroidNative) && (
                <section className="settings-card">
                  <h2>Equalizer</h2>
                  {([['bass', 'Bass'], ['mid', 'Mid'], ['treble', 'Treble']] as const).map(([key, label]) => (
                    <label className="setting-row" key={key}><span>{label}<small>{eq[key] > 0 ? '+' : ''}{eq[key]} dB</small></span>
                      <input type="range" min="-12" max="12" step="1" value={eq[key]} aria-label={label}
                        onChange={(event) => setEq((items) => ({ ...items, [key]: +event.target.value }))} /></label>
                  ))}
                  {(eq.bass !== 0 || eq.mid !== 0 || eq.treble !== 0) && (
                    <button type="button" className="secondary" onClick={() => setEq({ bass: 0, mid: 0, treble: 0 })}>Reset equalizer</button>
                  )}
                  {isDesktop && (
                    <label className="setting-row"><span>Crossfade<small>Fade between songs instead of a hard cut.</small></span>
                      <select aria-label="Crossfade" value={crossfade} onChange={(event) => setCrossfade(+event.target.value)}>
                        <option value={0}>Off</option><option value={3}>3 seconds</option>
                        <option value={6}>6 seconds</option><option value={12}>12 seconds</option>
                      </select></label>
                  )}
                </section>
              )}

              <section className="settings-card">
                <h2>Music and recommendations</h2>
                <label className="setting-row"><span>Search catalog<small>Use All videos for obscure uploads, remixes or non-music content.</small></span>
                  <select value={musicSearch ? 'music' : 'all'} onChange={(event) => {
                    setMusicSearch(event.target.value === 'music'); searchRequest.current++; setMatches([]); setSearchStatus('');
                  }}><option value="music">Music only</option><option value="all">All videos</option></select></label>
                <label className="setting-row"><span>Music-only radio<small>Use song-catalog results from the seed artist.</small></span>
                  <input type="checkbox" checked={musicRadio} onChange={(event) => { taste.option('musicOnly',event.target.checked); stopRadio(); }} /></label>
              </section>

              <DiscoverySettings taste={taste}/>
              <section className="settings-card">
                <h2>Blocked videos and channels</h2>
                {!Object.keys(blockedVideos).length && !Object.keys(blockedChannels).length && <p className="settings-empty">Nothing blocked. Use a song's More menu to hide recommendations.</p>}
                {Object.entries(blockedVideos).map(([id, title]) => (
                  <div className="setting-row" key={id}><span>{title}<small>Video</small></span>
                    <button type="button" className="secondary" onClick={() => taste.change('block:'+id,null)}>Unblock</button></div>
                ))}
                {Object.entries(blockedChannels).map(([id, title]) => (
                  <div className="setting-row" key={id}><span>{title}<small>Channel</small></span>
                    <button type="button" className="secondary" onClick={() => taste.change('channel:'+id,null)}>Unblock</button></div>
                ))}
              </section>

              {hasLyricsTimingStorage && (
                <section className="settings-card">
                  <h2>Lyrics and storage</h2>
                  <LyricsStorageSettings />
                </section>
              )}

              <section className="settings-card">
                <h2>App updates</h2>
                {isDesktop ? <DesktopUpdates /> : isNative ? (
                  <div className="setting-row"><span>Installed version {nativeAppVersion()}<small>Get the latest fixes and features.</small></span>
                    <button type="button" className="primary" onClick={nativeCheckUpdates}>Check for updates</button></div>
                ) : <p className="settings-empty">You are using the web version of Spotitube.</p>}
              </section>

              <section className="settings-card about-card">
                <h2>About</h2>
                <p>Spotitube plays music from YouTube with playlists, lyrics, radio and offline downloads. Built for listening.</p>
              </section>
            </div>
          )}

          {page === 'Sync' && (
            <div className="view sync-view">
              <div className="page-head"><h1>Account &amp; sync</h1></div>
              <section className="settings-card">
                <p className="sync-copy">One account for your likes, history, recent videos and playlists — everywhere you use Spotitube.</p>
                {recovery ? (
                  <form className="sync-form" onSubmit={async (event) => {
                    event.preventDefault();
                    setSyncBusy(true);
                    const failure = await updatePassword(newPassword);
                    setSyncBusy(false);
                    if (failure) { setSyncMessage(failure); return; }
                    setRecovery(false);
                    setNewPassword('');
                    setSyncMessage('Password updated.');
                  }}>
                    <label className="field-label">New password
                      <input type="password" aria-label="New password" placeholder="6+ characters" autoComplete="new-password"
                        value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required minLength={6} />
                    </label>
                    {syncMessage && <p role="alert" className="sync-message">{syncMessage}</p>}
                    <div className="sync-actions">
                      <button className="primary" type="submit" disabled={syncBusy}>{syncBusy ? 'Working…' : 'Set new password'}</button>
                    </div>
                  </form>
                ) : syncSession ? (
                  <>
                    <div className="sync-user-card">
                      <span className="setting-avatar">{syncSession.user.email?.slice(0, 1).toUpperCase()}</span>
                      <div><strong>{syncSession.user.email}</strong><small>{syncStatus || 'Ready to sync'}</small></div>
                    </div>
                    <div className="sync-actions">
                      <button type="button" className="primary" onClick={() => { taste.sync(); void pushNow(); }}><Icon name="repeat" size={16} /> Sync now</button>
                      <button type="button" className="secondary" onClick={async () => {
                        await signOut();
                        setSyncSession(null);
                        setSyncStatus('');
                      }}>Sign out</button>
                    </div>
                  </>
                ) : (
                  <form className="sync-form" onSubmit={(event) => { event.preventDefault(); submitSync('signin'); }}>
                    <label className="field-label">Email
                      <input type="email" aria-label="Email" placeholder="you@example.com" autoComplete="email"
                        value={syncEmail} onChange={(event) => setSyncEmail(event.target.value)} required />
                    </label>
                    <label className="field-label">Password
                      <input type="password" aria-label="Password" placeholder="6+ characters" autoComplete="current-password"
                        value={syncPassword} onChange={(event) => setSyncPassword(event.target.value)} required minLength={6} />
                    </label>
                    {syncMessage && <p role="alert" className="sync-message">{syncMessage}</p>}
                    <div className="sync-actions">
                      <button className="primary" type="submit" disabled={syncBusy}>{syncBusy ? 'Working…' : 'Sign in'}</button>
                      <button className="secondary" type="button" disabled={syncBusy} onClick={() => submitSync('signup')}>Create account</button>
                      <button className="secondary" type="button" disabled={syncBusy || !syncEmail.trim()} onClick={async () => {
                        setSyncBusy(true);
                        const failure = await sendPasswordReset(syncEmail);
                        setSyncBusy(false);
                        setSyncMessage(failure ?? 'Password reset email sent. Check your inbox.');
                      }}>Forgot password?</button>
                    </div>
                  </form>
                )}
                <p className="sync-note">Email + password via Supabase Auth. Your library lives in a row only your account can read or write.</p>
              </section>
            </div>
          )}

          {page === 'Artist' && (
            <div className="view artist-view">
              <header className="artist-header">
                {artistData?.avatar_url
                  ? <img className="artist-avatar" src={artistData.avatar_url} alt="" />
                  : <div className="artist-avatar artist-avatar-fallback"><Icon name="user" size={34} /></div>}
                <div className="artist-copy">
                  <span className="collection-type">Artist</span>
                  <h1>{artistData?.name || 'Artist'}</h1>
                  <p className="artist-status">{artistStatus || (artistData ? [
                    typeof artistData.subscribers === 'number' && artistData.subscribers >= 0
                      ? `${artistData.subscribers >= 1e6 ? (artistData.subscribers / 1e6).toFixed(1) + 'M' : artistData.subscribers >= 1e3 ? (artistData.subscribers / 1e3).toFixed(0) + 'K' : artistData.subscribers} subscribers`
                      : null,
                    artistData.uploads.length ? `${artistData.uploads.length} uploads` : null,
                    artistData.playlists.length ? `${artistData.playlists.length} playlists` : null,
                  ].filter(Boolean).join(' · ') || 'YouTube channel' : 'Loading channel…')}</p>
                </div>
                {artistData?.channel_url && (
                  <button type="button"
                    className={followedArtists.some((item) => item.key === channelKeyOf({ channel_url: artistData.channel_url })) ? 'secondary' : 'primary'}
                    onClick={toggleFollowCurrentArtist}>
                    {followedArtists.some((item) => item.key === channelKeyOf({ channel_url: artistData.channel_url })) ? 'Following' : 'Follow'}
                  </button>
                )}
              </header>
              {artistData && artistData.uploads.length > 0 && (
                <section className="shelf">
                  <div className="shelf-head"><h2>Popular uploads</h2></div>
                  <div className="shelf-grid">
                    {artistData.uploads.map((item) => (
                      <button type="button" key={item.id} className="media-card" onClick={() => playVideo(item, artistData.uploads)}>
                        <Cover src={item.thumbnail_url} className="media-art" />
                        <strong>{item.title}</strong><small>{item.author_name}</small>
                        <span className="card-play"><Icon name="play" size={18} /></span>
                      </button>
                    ))}
                  </div>
                </section>
              )}
              {artistData && artistData.playlists.length > 0 && (
                <section className="shelf">
                  <div className="shelf-head"><h2>Albums &amp; playlists</h2></div>
                  <div className="shelf-grid">
                    {artistData.playlists.map((item) => (
                      <button type="button" key={item.id} className="media-card" onClick={() => { syncPlaylist(item.id); navigate('Library'); }}>
                        <span className="media-art youtube-cover"><Icon name="folder" size={34} /></span>
                        <strong>{item.title}</strong><small>{item.count ? `Import · ${item.count} videos` : 'Import playlist'}</small>
                      </button>
                    ))}
                  </div>
                </section>
              )}
              {artistData?.description && <details className="artist-about"><summary>About this channel</summary><p>{artistData.description}</p></details>}
              {artistData && !artistData.uploads.length && !artistData.playlists.length && !artistStatus && (
                <div className="empty-state"><span className="empty-icon"><Icon name="user" size={24} /></span><h2>Nothing public yet</h2><p>This channel has no public uploads or playlists.</p></div>
              )}
            </div>
          )}
        </section>

        {video && (
          <article className={'now' + (expanded ? ' is-open' : '') + (nowView === 'lyrics' ? ' lyrics-mode' : '')}>
            <header className="now-head">
              <button type="button" className="icon-button now-close" aria-label="Close now playing" onClick={() => expand(false)}><Icon name="chevron-down" size={20} /></button>
              <div className="now-heading">
                <span className="now-eyebrow">{nowView === 'lyrics' ? 'Lyrics' : isNative ? 'Now playing' : audioMode ? 'Now playing' : 'Video'}</span>
              </div>
              <div className="now-tabs" role="group" aria-label="Player view">
                {isNative ? (
                  <>
                    <button type="button" className={nowView === 'art' ? 'active' : ''} onClick={() => setNowView('art')} aria-pressed={nowView === 'art'}>Artwork</button>
                    <button type="button" className={nowView === 'lyrics' ? 'active' : ''} onClick={() => setNowView('lyrics')} aria-pressed={nowView === 'lyrics'}>Lyrics</button>
                  </>
                ) : (
                  <>
                    <button type="button" className={audioMode && nowView === 'art' ? 'active' : ''} onClick={() => { setAudioMode(true); setNowView('art'); }} aria-pressed={audioMode && nowView === 'art'}>Audio</button>
                    <button type="button" className={!audioMode ? 'active' : ''} onClick={() => setAudioMode(false)} aria-pressed={!audioMode}>Video</button>
                    <button type="button" className={audioMode && nowView === 'lyrics' ? 'active' : ''} onClick={() => { setAudioMode(true); setNowView('lyrics'); }} aria-pressed={audioMode && nowView === 'lyrics'}>Lyrics</button>
                  </>
                )}
              </div>
            </header>

            <div className="now-body">
              {isNative || audioMode ? (
                <>
                  <audio ref={audio} />
                  {nowView === 'lyrics' ? (
                    <LyricsPane
                      fullscreenRequest={lyricsOpenRequest}
                      onFullscreenClose={() => setLyricsOpenRequest(0)}
                      state={lyrics}
                      playing={playing}
                      trackKey={current?.key}
                      video={video}
                      time={time}
                      onSeek={seek}
                      onRetry={() => setLyricsAttempt((value) => value + 1)}
                    />
                  ) : (
                    <div className="now-art-wrap">
                      <Cover src={video.thumbnail_url} className="now-art" />
                      <div className="now-copy">
                        <h2>{video.title}</h2>
                        {isNative && video.channel_url ? (
                          <button type="button" className="artist-link" onClick={() => goToArtist(video.channel_url)}>{video.author_name}</button>
                        ) : <p>{video.author_name}</p>}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="now-video">
                  <iframe
                    ref={frame}
                    key={current?.key}
                    title={video.title}
                    src={'https://www.youtube.com/embed/' + video.id + '?enablejsapi=1&playsinline=1&origin=' + encodeURIComponent(location.origin)}
                    referrerPolicy="strict-origin-when-cross-origin"
                    allow="autoplay; encrypted-media"
                    allowFullScreen
                  />
                </div>
              )}

              {!(isNative || audioMode) && (
                <div className="now-copy now-copy-video">
                  <h2>{video.title}</h2>
                  {isNative && video.channel_url ? (
                    <button type="button" className="artist-link" onClick={() => goToArtist(video.channel_url)}>{video.author_name}</button>
                  ) : <p>{video.author_name}</p>}
                </div>
              )}

              <div className="now-actions">
                <button type="button" className={'icon-button' + (likes.includes(video.id) ? ' is-liked' : '')}
                  aria-label={likes.includes(video.id) ? 'Remove from Liked Songs' : 'Add to Liked Songs'}
                  aria-pressed={likes.includes(video.id)} onClick={() => favorite(video)}>
                  <Icon name={likes.includes(video.id) ? 'heart-filled' : 'heart'} size={22} />
                </button>
                <button type="button" className="icon-button" aria-label="Add to playlist"
                  onClick={() => { setDestination(playlists.find((item) => !item.source)?.id ?? ''); setDestinationName(''); setPick(video); }}>
                  <Icon name="plus" size={22} />
                </button>
                <button type="button" className="icon-button" aria-label="Add to queue" onClick={() => addToQueue(video)}>
                  <Icon name="queue" size={22} />
                </button>
                <button type="button" className="icon-button" aria-label="View queue"
                  onClick={() => { expand(false); navigate('Queue'); }}>
                  <Icon name="list" size={22} />
                </button>
                <button type="button" className="icon-button" aria-label="Start radio" onClick={() => startRadio(video)}>
                  <Icon name="radio" size={22} />
                </button>
                <button type="button" className="icon-button" aria-label="Share song" onClick={() => shareTrack(video)}>
                  <Icon name="share" size={22} />
                </button>
                <button type="button" className="icon-button" aria-label="Recommendation preferences" onClick={() => setBlockTarget(video)}>
                  <Icon name="sparkle" size={22} />
                </button>
              </div>

              {playerError && <p className="now-error" role="status">{playerError}</p>}
              {isNative && playerError.startsWith('Playback failed') && (
                <div className="now-retry">
                  <button type="button" className="secondary" onClick={() => nativeControl('retry')}>Retry</button>
                  <button type="button" className="secondary" onClick={() => nativeControl('next')}>Next song</button>
                </div>
              )}

              <details className="now-details">
                <summary>Playback details</summary>
                <p>{playerError || (playing ? 'Playing' : 'Paused')}{isNative ? ` · ${Math.max(0, Math.floor(buffered - time))} seconds buffered` : ''}</p>
                {isNative && (
                  <>
                    <button type="button" className="secondary" onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(['Spotitube playback', ...diagnosticLog,
                          'Buffered ahead: ' + Math.max(0, Math.floor(buffered - time)) + ' seconds'].join('\n'));
                        setCopyStatus('Copied');
                      } catch { setCopyStatus('Clipboard unavailable'); }
                    }}>Copy diagnostic details</button>
                    {copyStatus && <small role="status">{copyStatus}</small>}
                  </>
                )}
                <a href={'https://www.youtube.com/watch?v=' + video.id} target="_blank" rel="noreferrer">Watch on YouTube <Icon name="external" size={13} /></a>
              </details>
              </div>

              <div className="now-transport">{transport}</div>
            </article>
          )}
      </main>

      <footer className={'player' + (video ? ' has-track' : '')} aria-label="Playback controls">
        <div className="player-track">
          {video ? (
            <>
              <button type="button" className="player-cover-button" aria-label="Open now playing" onClick={openNowPlaying}>
                <Cover src={video.thumbnail_url} className="player-cover" rounded="sm" />
              </button>
              <button type="button" className="player-meta" onClick={openNowPlaying}>
                <strong>{video.title}</strong><small>{video.author_name}</small>
              </button>
              <button type="button" className={'icon-button player-like' + (likes.includes(video.id) ? ' is-liked' : '')}
                aria-label={likes.includes(video.id) ? 'Remove from Liked Songs' : 'Add to Liked Songs'}
                aria-pressed={likes.includes(video.id)} onClick={() => favorite(video)}>
                <Icon name={likes.includes(video.id) ? 'heart-filled' : 'heart'} size={19} />
              </button>
            </>
          ) : (
            <div className="player-idle">
              <span className="player-cover player-cover-placeholder"><Icon name="music" size={20} /></span>
              <div><strong>Nothing playing</strong><small>Pick a track to start</small></div>
            </div>
          )}
        </div>

        <div className="player-center">
          {transport}
        </div>

        <div className="player-extra">
          <button type="button" className={'icon-button' + (page === 'Queue' ? ' is-active' : '')}
            aria-label="Open queue" onClick={() => { expand(false); navigate('Queue'); }}><Icon name="queue" size={19} /></button>
          <button type="button" className="icon-button" aria-label="Open lyrics" disabled={!video} onClick={() => {
            setNowView('lyrics');
            if (!isNative) setAudioMode(true);
            expand(true);
            setLyricsOpenRequest((value) => value + 1);
          }}><Icon name="lyrics" size={19} /></button>
          <button type="button" className="icon-button player-volume-toggle" aria-label={volume === 0 ? 'Unmute' : 'Mute'} onClick={toggleMute}>
            <Icon name={volume === 0 ? 'mute' : volume < 50 ? 'volume-low' : 'volume'} size={19} />
          </button>
          <label className="volume-control">
            <input aria-label={isNative ? 'Volume and boost' : 'Volume'} type="range" min="0" max={isNative ? 300 : 100}
              value={volume} onChange={(event) => applyVolume(+event.target.value)} />
          </label>
        </div>

        <button type="button" className="mini-play" aria-label={playing ? 'Pause' : 'Play'}
          disabled={!video || Boolean(isNative && !nativeReady) || (room.inRoom && !room.isHost)}
          onClick={() => (playing ? player.current?.pauseVideo?.() : player.current?.playVideo?.())}>
          <Icon name={playing ? 'pause' : 'play'} size={20} />
        </button>
        <progress className="mini-progress" aria-label="Playback progress" value={Math.min(time, duration)} max={duration || 1} />
      </footer>

      {room.inRoom && page !== 'Together' && (
        <button type="button" className="room-chip" onClick={() => { expand(false); navigate('Together'); }}>
          <span className="room-chip-dot" aria-hidden="true" />
          Together · {room.code} · {room.members.length} {room.members.length === 1 ? 'person' : 'people'}
        </button>
      )}

      <nav className="mobile-tabs" aria-label="Main navigation">
        <button type="button" className={page === 'Home' ? 'active' : ''} aria-current={page === 'Home' ? 'page' : undefined}
          onClick={() => { expand(false); navigate('Home'); }}><Icon name="home" size={23} /><span>Home</span></button>
        <button type="button" className={page === 'Search' ? 'active' : ''} aria-current={page === 'Search' ? 'page' : undefined}
          onClick={() => { expand(false); navigate('Search'); focusSearchField(); }}><Icon name="search" size={23} /><span>Search</span></button>
        <button type="button" className={libraryActive ? 'active' : ''} aria-current={libraryActive ? 'page' : undefined}
          onClick={() => { expand(false); navigate('Library'); }}><Icon name="library" size={23} /><span>Library</span></button>
      </nav>

      <Wrapped
        open={wrappedOpen}
        year={wrappedYear}
        playlists={playlists}
        playing={playing}
        onClose={() => setWrappedOpen(false)}
        onYearChange={setWrappedYear}
        onPlay={playWrappedTrack}
        onSoundtrack={handleSoundtrack}
        onSaveTop={saveWrappedPlaylist}
        notify={setActionMessage}
      />
    </div>
  );
}
