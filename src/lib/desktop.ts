import type { NativeState } from '../types';

type DesktopAPI = {
  invoke(method: string, args?: Record<string, unknown>): Promise<any>;
  onDownloads(listener: (jobs: any[]) => void): () => void;
  onUpdate?(listener: (state: any) => void): () => void;
  onLocalMusic?(listener: (state: any) => void): () => void;
};
export const desktopAPI = (window as unknown as { SpotitubeDesktop?: DesktopAPI }).SpotitubeDesktop;
type Item = { id: string; key: string; title: string; author_name: string };

/** The desktop transport lives outside React, so navigation never recreates playback. */
export function createDesktopBridge(api: DesktopAPI) {
  let audio = new Audio(); audio.preload = 'auto'; audio.crossOrigin = 'anonymous';
  let items: Item[] = [], index = 0, repeat = 0, desired = false, generation = 0;
  let preparing = false, buffering = false, failure = '', ended = false;
  let volume = 100, positionVersion = 0, retry = 0, format = '', version = 'Desktop';
  let jobs: any[] = [], preloaded = '', preloadedFormat = '', retryTimer: ReturnType<typeof setTimeout> | undefined;
  let lastAdvanceAt = Date.now(), lastTime = 0, healthySince = Date.now();
  let preloadGeneration = 0;
  // A preload that is still resolving (or resolved but not yet loaded into
  // nextAudio because the current track had <30s buffer) is kept so pressing
  // Next reuses the work instead of discarding and re-resolving it.
  let pendingPreload: { key: string; id: string; promise: Promise<any> } | null = null;
  let preparedStream: { key: string; url: string; format: string; prepareMs?: number; source?: string } | null = null;
  let lastPrepareMs = 0, sourceKind = '', preloadSuspended = false;
  let adaptivePreparation = true;
  let interruptionTimes: number[] = [];
  let lastBufferedEnd = 0, lastBufferedAt = Date.now(), transferBps = 0;
  let context: AudioContext | undefined, gain: GainNode | undefined, compressor: DynamicsCompressorNode | undefined;
  let normalize = false, retrying = false;
  let eqBass = 0, eqMid = 0, eqTreble = 0, crossfadeSec = 0, rate = 1, fadeInStart = 0;
  let bassFilter: BiquadFilterNode | undefined, midFilter: BiquadFilterNode | undefined, trebleFilter: BiquadFilterNode | undefined;
  let chainHead: AudioNode | undefined;
  let nextAudio = new Audio(); nextAudio.preload = 'auto'; nextAudio.crossOrigin = 'anonymous';
  const sources = new WeakMap<HTMLAudioElement, MediaElementAudioSourceNode>();
  let connected: MediaElementAudioSourceNode | undefined;
  const emit = (name: string, detail: unknown) => window.dispatchEvent(new CustomEvent(name, { detail }));
  const invoke = (method: string, args: Record<string, unknown> = {}) => api.invoke(method, args);
  api.onDownloads(value => { jobs = value; emit('spotitube-downloads', value); });
  api.onLocalMusic?.(value => emit('spotitube-local-music', value));
  void invoke('bootstrap').then(data => { version = data.version; jobs = data.jobs; }).catch(console.error);

  function makeFilter(type: BiquadFilterType, frequency: number, q: number) {
    if (!context || typeof context.createBiquadFilter !== 'function') return undefined;
    const filter = context.createBiquadFilter();
    filter.type = type; filter.frequency.value = frequency; filter.Q.value = q; filter.gain.value = 0;
    return filter;
  }
  function applyEq() {
    if (!context) return;
    const now = context.currentTime;
    bassFilter?.gain.setTargetAtTime(eqBass, now, 0.03);
    midFilter?.gain.setTargetAtTime(eqMid, now, 0.03);
    trebleFilter?.gain.setTargetAtTime(eqTreble, now, 0.03);
  }
  function fadeFactor() {
    if (!crossfadeSec || !Number.isFinite(audio.duration) || audio.duration <= 0) return 1;
    let factor = 1;
    const until = fadeInStart + crossfadeSec * 1000;
    if (fadeInStart && Date.now() < until) factor = Math.min(factor, (until - Date.now()) / (crossfadeSec * 1000));
    const remaining = audio.duration - audio.currentTime;
    if (audio.duration > crossfadeSec + 1 && remaining < crossfadeSec) {
      factor = Math.min(factor, Math.max(0, remaining / crossfadeSec));
    }
    return Math.max(0, Math.min(1, factor));
  }
  function applyGain() {
    if (!context) {
      context = new AudioContext(); gain = context.createGain(); compressor = context.createDynamicsCompressor();
      bassFilter = makeFilter('lowshelf', 200, 0.7);
      midFilter = makeFilter('peaking', 1000, 0.9);
      trebleFilter = makeFilter('highshelf', 4000, 0.7);
      const chain = [bassFilter, midFilter, trebleFilter].filter((node): node is BiquadFilterNode => Boolean(node));
      chainHead = chain[0] ?? gain;
      for (let i = 0; i < chain.length; i++) chain[i].connect(i + 1 < chain.length ? chain[i + 1] : gain!);
      gain!.connect(compressor); compressor.connect(context.destination);
      applyEq();
    }
    let source = sources.get(audio);
    if (!source) { source = context.createMediaElementSource(audio); sources.set(audio, source); }
    if (connected !== source) { connected?.disconnect?.(); source!.connect(chainHead ?? gain!); connected = source; }
    gain!.gain.setTargetAtTime((volume / 100) * fadeFactor(), context.currentTime, 0.025);
    compressor!.threshold.value = normalize ? -20 : 0; compressor!.ratio.value = normalize ? 4 : 1;
    void context.resume();
  }
  function applyRate() { audio.playbackRate = rate; nextAudio.playbackRate = rate; }
  function bufferedEnd(): number {
    let bufferedEnd = 0;
    try {
      for (let n = 0; n < audio.buffered.length; n++) if (audio.buffered.start(n) <= audio.currentTime + 0.2 && audio.buffered.end(n) >= audio.currentTime) bufferedEnd = audio.buffered.end(n);
    } catch { /* keep last estimate */ }
    return bufferedEnd;
  }
  function recentInterruptions(now = Date.now()): number {
    interruptionTimes = interruptionTimes.filter(at => now - at <= 60_000);
    return interruptionTimes.length;
  }
  function state(): NativeState {
    const buffered = bufferedEnd();
    return { playing: desired && !audio.paused && !buffering && !preparing, time: audio.currentTime || 0,
      duration: Number.isFinite(audio.duration) ? audio.duration : 0, loading: buffering, preparing,
      buffered, key: items[index]?.key, index, count: items.length, editableQueue: true, ended, volume,
      positionVersion, error: failure, sampleAgeMs: 0,
      format, prepareMs: lastPrepareMs, source: sourceKind || undefined, interruptions: recentInterruptions(),
      nextStatus: pendingPreload ? 'preparing' : preparedStream ? 'prepared' : nextAudio.getAttribute('src') ? 'prepared' : 'idle',
      transferBps: Math.round(transferBps) } as NativeState;
  }
  function resetPreload() { preloadGeneration++; preloaded = ''; pendingPreload = null; preparedStream = null; preloadSuspended = false; nextAudio.pause(); nextAudio.removeAttribute('src'); nextAudio.load(); void invoke('cancelPreload').catch(() => {}); }
  /** Pause speculative buffering while playback recovers; keep the resolved stream and any in-flight resolve. */
  function suspendPreload() { preloadSuspended = true; nextAudio.pause(); }
  function refreshPreload(beforeKey: string | undefined) {
    if (beforeKey !== upcoming()?.key) resetPreload();
    preload();
  }
  function upcoming() { return items[index + 1] || (repeat === 1 ? items[0] : undefined); }
  function reportActivity(active: boolean) { void invoke('playbackActivity', { active }).catch(() => {}); }
  function preload() {
    const next = upcoming(); if (!next || preparing || buffering || !desired || failure || next.key === preloaded || preloadSuspended || !adaptivePreparation) return;
    preloaded = next.key;
    const token = generation;
    const warmToken = ++preloadGeneration;
    // Resolve the following address early; actual network buffering only starts with headroom.
    const promise = invoke('resolve', { id: next.id, purpose: 'preload' });
    pendingPreload = { key: next.key, id: next.id, promise };
    void promise.then(stream => {
      if (pendingPreload?.promise === promise) pendingPreload = null;
      if (generation !== token || preloadGeneration !== warmToken || preloaded !== next.key) return;
      preparedStream = { key: next.key, url: stream.url, format: stream.format, prepareMs: stream.prepareMs, source: stream.source };
      const ahead = (state().buffered || 0) - audio.currentTime;
      const remaining = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration - audio.currentTime : Infinity;
      // Load into nextAudio with headroom, or immediately when the rest of
      // the current song is already buffered (it cannot stall anymore).
      if (ahead >= 30 || ahead >= remaining) { preloadedFormat = stream.format; nextAudio.preload = 'auto'; nextAudio.src = stream.url; nextAudio.load(); }
    }).catch(() => {
      if (pendingPreload?.promise === promise) pendingPreload = null;
      if (preloadGeneration === warmToken) { preloaded = ''; preparedStream = null; }
    });
  }
  async function load(at: number, position = 0, refresh = false) {
    clearTimeout(retryTimer); retrying = false;
    const item = items[at]; if (!item) return;
    const token = ++generation; index = at; ended = false; failure = ''; preparing = true; buffering = false;
    const readyNext = !refresh && !position && preloaded === item.key && nextAudio.readyState >= 2;
    // Reuse an in-flight or resolved preload for this exact queue entry:
    // manual Next must continue preparation, not discard and redo it.
    const reuseStream = !refresh && !position && preparedStream?.key === item.key ? preparedStream : null;
    const reusePromise = !refresh && !position && !readyNext && !reuseStream && pendingPreload?.key === item.key ? pendingPreload.promise : null;
    audio.pause();
    if (readyNext) { [audio, nextAudio] = [nextAudio, audio]; format = preloadedFormat; sourceKind = 'prepared'; lastPrepareMs = preparedStream?.prepareMs || lastPrepareMs; }
    else { audio.removeAttribute('src'); audio.load(); }
    fadeInStart = position ? 0 : Date.now();
    applyRate();
    // Only cancel preloads for *other* tracks now; a reused in-flight
    // resolve is consumed below and cleaned up afterwards.
    if (!reusePromise) resetPreload();
    if (token !== generation) return;
    lastBufferedEnd = 0; lastBufferedAt = Date.now(); transferBps = 0;
    positionVersion++; lastAdvanceAt = Date.now(); lastTime = 0;
    try {
      let stream = readyNext ? null : reuseStream;
      if (!stream && reusePromise) stream = await reusePromise;
      if (token !== generation) return;
      if (reusePromise) resetPreload();
      if (!stream && !readyNext) stream = await invoke('resolve', { id: item.id, refresh, purpose: 'playback' });
      if (token !== generation) return;
      if (stream) {
        format = stream.format; audio.src = stream.url;
        lastPrepareMs = stream.prepareMs || 0;
        sourceKind = (reuseStream || reusePromise) && (!stream.source || stream.source === 'online')
          ? 'prepared'
          : stream.source || (stream.format === 'Offline audio' ? 'offline' : stream.format === 'Local audio' ? 'local' : stream.format === 'Cached audio' ? 'cache' : 'online');
      }
      audio.onloadedmetadata = () => { if (token === generation && position > 0) audio.currentTime = Math.min(position, Math.max(0, audio.duration - 0.1)); };
      if (!readyNext) audio.load(); preparing = false; buffering = desired; lastAdvanceAt = Date.now();
      if (navigator.mediaSession) navigator.mediaSession.metadata = new MediaMetadata({ title: item.title, artist: item.author_name });
      if (desired) { applyGain(); await audio.play(); }
    } catch (error) {
      if (token !== generation) return;
      preparing = false; recover(error);
    }
  }
  function recover(error: unknown) {
    if (!desired && error instanceof DOMException && error.name === 'AbortError') return;
    if (retrying) return;
    buffering = false; preparing = false;
    if (!desired) { failure = 'Playback failed. Retry when you are ready.'; return; }
    if (!navigator.onLine) { failure = 'Waiting for internet…'; return; }
    if (retry < 3) {
      const position = audio.currentTime || 0, token = generation, delay = [1000, 3000, 8000][retry++];
      retrying = true; buffering = true;
      retryTimer = setTimeout(() => { if (token === generation && desired) void load(index, position, true); else retrying = false; }, delay);
    } else failure = 'Playback failed. The stream could not be played. Retry or choose another song.';
    console.warn('Desktop playback:', error instanceof Error ? error.name : 'stream error');
  }
  function bind(element: HTMLAudioElement) {
  element.addEventListener('playing', () => { if (element !== audio) return; buffering = false; preparing = false; failure = ''; healthySince = lastAdvanceAt = Date.now(); lastBufferedEnd = 0; lastBufferedAt = Date.now(); reportActivity(true); preloadSuspended = false; preload(); });
  element.addEventListener('waiting', () => { if (element !== audio) return; if (desired) { if (!preparing && !buffering) interruptionTimes.push(Date.now()); buffering = true; suspendPreload(); reportActivity(true); } });
  element.addEventListener('error', () => { if (element === audio && audio.getAttribute('src')) recover(audio.error); });
  element.addEventListener('progress', () => { if (element === audio) preload(); else if (element.buffered.length && element.buffered.end(0) >= 15) element.preload = 'none'; });
  element.addEventListener('ended', () => {
    if (element !== audio) return;
    if (repeat === 2) { audio.currentTime = 0; fadeInStart = Date.now(); positionVersion++; if (desired) void audio.play(); return; }
    if (index + 1 < items.length || repeat === 1) { retry = 0; void load(index + 1 < items.length ? index + 1 : 0); }
    else { ended = true; desired = false; reportActivity(false); }
  });
  }
  bind(audio); bind(nextAudio);
  const watchdog = setInterval(() => {
    if (crossfadeSec && context) applyGain();
    if (!desired || preparing || retrying || failure || ended) { lastAdvanceAt = Date.now(); lastBufferedAt = Date.now(); lastBufferedEnd = bufferedEnd(); return; }
    const now = Date.now();
    if (now - lastBufferedAt >= 800) {
      const end = bufferedEnd();
      const delta = end - lastBufferedEnd;
      const seconds = Math.max(0.5, (now - lastBufferedAt) / 1000);
      const kbps = Number(/(\d+)\s*kbps/.exec(format)?.[1] || 0);
      if (delta > 0.05 && kbps > 0) {
        const instant = (delta * kbps * 1000 / 8) / seconds;
        transferBps = transferBps ? transferBps * 0.6 + instant * 0.4 : instant;
      } else {
        transferBps = transferBps > 4000 ? transferBps * 0.5 : 0;
      }
      lastBufferedEnd = end; lastBufferedAt = now;
    }
    if (Math.abs(audio.currentTime - lastTime) > .05) { lastTime = audio.currentTime; lastAdvanceAt = Date.now(); if (Date.now() - healthySince > 15000) retry = 0; }
    else if (Date.now() - lastAdvanceAt > 12000) recover(new Error('Audio transfer stalled'));
  }, 1000);
  (watchdog as unknown as { unref?: () => void }).unref?.();
  window.addEventListener('online', () => { if (desired && failure === 'Waiting for internet…') { retry = 0; void load(index, audio.currentTime, true); } });
  if ('mediaSession' in navigator) {
    for (const action of ['play', 'pause', 'nexttrack', 'previoustrack'] as MediaSessionAction[]) {
      navigator.mediaSession.setActionHandler(action, () => control({ nexttrack: 'next', previoustrack: 'prev' }[action as string] || action));
    }
    navigator.mediaSession.setActionHandler('seekto', event => control('seek', event.seekTime || 0));
  }
  function control(action: string, value = 0) {
    if (action === 'play') {
      desired = true; ended = false; applyGain();
      if (!audio.src && items.length) void load(index); else if (!preparing && !retrying) void audio.play().catch(recover);
    } else if (action === 'pause') { desired = false; audio.pause(); buffering = false; clearTimeout(retryTimer); retrying = false; positionVersion++; reportActivity(false); }
    else if (action === 'seek') { if (Number.isFinite(audio.duration)) audio.currentTime = Math.max(0, Math.min(value, audio.duration)); positionVersion++; }
    else if (action === 'volume') { volume = Math.max(0, Math.min(300, value)); applyGain(); }
    else if (action === 'rate') { rate = value >= 0.25 && value <= 4 ? value : 1; applyRate(); }
    else if (action === 'retry') { retry = 0; desired = true; void load(index, audio.currentTime, true); }
    else if (action === 'next' || action === 'prev') {
      if (action === 'prev' && audio.currentTime > 3) { audio.currentTime = 0; positionVersion++; return; }
      const target = index + (action === 'next' ? 1 : -1);
      if (target >= 0 && target < items.length) { desired = true; retry = 0; void load(target); }
    }
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = desired ? 'playing' : 'paused';
  }
  function eventRequest(method: string, args: Record<string, unknown>, name: string, detail: Record<string, unknown>, field: string) {
    void invoke(method, args).then(result => emit(name, { ...detail, [field]: result })).catch(() => emit(name, { ...detail, [field]: null }));
  }
  return {
    state: () => JSON.stringify(state()), appVersion: () => version,
    checkUpdates: () => { void invoke('checkUpdates'); },
    metadata: async (id: string) => JSON.stringify(await invoke('metadata', { id })),
    playQueue(json: string, startIndex: number, positionMs: number) {
      items = JSON.parse(json); index = startIndex; desired = true; retry = 0;
      if (navigator.mediaSession && items[index]) navigator.mediaSession.metadata = new MediaMetadata({ title: items[index].title, artist: items[index].author_name });
      void load(index, positionMs / 1000);
    },
    updateQueue(json:string, current:string) {
      if (items[index]?.key!==current) return;
      const next:Item[]=JSON.parse(json);
      const at=next.findIndex(i=>i.key===current);
      if(at<0)return;
      const old=upcoming()?.key;
      items=next; index=at;
      if(old!==upcoming()?.key){resetPreload();preload();}
    },
    enqueue(json: string) { const before = upcoming()?.key; items.push(...JSON.parse(json)); refreshPreload(before); },
    editQueue(key: string, direction: number) {
      const at = items.findIndex(item => item.key === key); if (at <= index) return;
      const before = upcoming()?.key;
      if (!direction) items.splice(at, 1);
      else { const target = Math.max(index + 1, Math.min(items.length - 1, at + direction)); const [item] = items.splice(at, 1); items.splice(target, 0, item); }
      refreshPreload(before);
    },
    setRepeat(mode: number) { const before = upcoming()?.key; repeat = mode; refreshPreload(before); }, control,
    search: (query: string, request: number, musicOnly: boolean) => eventRequest('search', { query, musicOnly }, 'spotitube-search', { request }, 'videos'),
    radio: (id: string, request: number, musicOnly: boolean) => eventRequest('radio', { id, musicOnly }, 'spotitube-radio', { request, seed: id }, 'videos'),
    importPlaylist: (id: string) => eventRequest('playlist', { id }, 'spotitube-playlist', { id }, 'playlist'),
    artist: (url: string, request: number) => eventRequest('artist', { url }, 'spotitube-artist', { request }, 'artist'),
    download: (id: string, title: string, artist: string, thumb: string) => { void invoke('download', { id, title, artist, thumb }); },
    deleteDownload: (id: string) => { void invoke('deleteDownload', { id }); },
    cancelDownload: (id: string) => { void invoke('cancelDownload', { id }); },
    retryDownload: (id: string) => { void invoke('retryDownload', { id }); },
    downloads: () => JSON.stringify(jobs.filter(j => j.status === 'completed').map(j => ({ ...j, size: j.received }))),
    downloadQueue: () => JSON.stringify(jobs),
    setNormalize(enabled: boolean) { normalize = enabled; if (context) applyGain(); },
    setEqualizer(bass: number, mid: number, treble: number) {
      const clamp = (value: number) => Math.max(-12, Math.min(12, Number.isFinite(value) ? value : 0));
      eqBass = clamp(bass); eqMid = clamp(mid); eqTreble = clamp(treble);
      if (context) applyEq();
    },
    setCrossfade(seconds: number) { crossfadeSec = Math.max(0, Math.min(12, Number.isFinite(seconds) ? seconds : 0)); if (context) applyGain(); },
    setPlaybackPreferences(json: string) {
      try {
        const prefs = JSON.parse(json) || {};
        const wasAdaptivePreparation = adaptivePreparation;
        adaptivePreparation = prefs.adaptivePreparation !== false;
        if (!adaptivePreparation) resetPreload();
        else if (!wasAdaptivePreparation) preload();
      } catch { /* keep defaults */ }
      void invoke('setPlaybackPreferences', { settings: json }).catch(() => {});
    },
  };
}
