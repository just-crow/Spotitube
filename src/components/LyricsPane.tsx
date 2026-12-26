import { androidLyrics as bridge } from '../lib/android-lyrics';
import { useLyricsClock } from '../hooks/useLyricsClock';
import { syncLyricAnimation } from '../lib/lyrics-animation';
import { createPortal } from 'react-dom';
import type { ReactNode } from 'react';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { chooseLyrics, searchLyricsMatches, type LyricsMatch } from '../lib/lyrics';
import { readOffset, writeOffset } from '../lib/lyrics-offset';
import type { Video, LyricWord, LyricLine } from '../types';
import type { LyricsState } from '../hooks/useLyrics';
import { Icon } from './Icon';
import {
  castLyricsVote, clearLyricsDismissal, dismissLyrics, fetchSharedLyricsList, feedbackKey,
  isBetterSharedLyrics, lyricsTextKey, lyricsTimingCoverage, lyricsVariantKey, readLyricsFeedback,
  recordLyricsVote, shouldApplyShared, uploadSharedLyrics,
  writeLyricsFeedback, type FeedbackState, type SharedLyrics,
} from '../lib/lyrics-share';


const TimedWords = memo(function TimedWords({ words, active, read, offset }: {
  words: LyricWord[]; active: boolean; read: () => number; offset: number;
}) {
  const container = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const elements = container.current?.querySelectorAll<HTMLSpanElement>('.lyric-word');
    if (!elements) return;
    if (!active) {
      elements.forEach((element) => {
        element.querySelector('.lyric-word-fill')?.getAnimations().forEach((animation) => animation.cancel());
        element.classList.remove('sung');
      });
      return;
    }
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const animations = words.map((word, index) => {
      const end = word.endTime ?? words[index + 1]?.time ?? word.time + 0.3;
      const fill = elements[index].querySelector('.lyric-word-fill')!;
      const animation = fill.animate(
        [{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0% 0 0)' }],
        { duration: Math.max(25, (end - word.time) * 1000), fill: 'both', easing: 'linear' },
      );
      animation.pause();
      animation.currentTime = Math.max(0, (read() - offset - word.time) * 1000);
      return animation;
    });
    let frame = 0;
    let previous = read() - offset;
    const paint = () => {
      const effective = read() - offset;
      const moving = effective > previous;
      previous = effective;
      words.forEach((word, index) => {
        const element = elements[index];
        const animation = animations[index];
        const duration = Number(animation.effect?.getTiming().duration ?? 0);
        const expected = Math.min(duration, (effective - word.time) * 1000);
        syncLyricAnimation(animation, expected, duration, moving, reducedMotion);
        element.classList.toggle('sung', effective >= word.time &&
          (index === words.length - 1 || effective < words[index + 1].time));
      });
      frame = requestAnimationFrame(paint);
    };
    paint();
    return () => { cancelAnimationFrame(frame); animations.forEach((animation) => animation.cancel()); };
  }, [words, active, read, offset]);
  return <span ref={container}>{words.map((word, index) =>
    <span key={index} className={'lyric-word' + (active ? ' timed' : '')}>{word.text}<span className="lyric-word-fill" aria-hidden="true">{word.text}</span></span>
  )}</span>;
});

type Props = {
  state: LyricsState;
  video?: Video;
  time: number;
  playing?: boolean;
  trackKey?: string;
  fullscreenRequest?: number;
  onFullscreenClose?: () => void;
  onSeek: (seconds: number) => void;
  onRetry?: () => void;
};

export function LyricsPane({ state, time, onSeek, onRetry, video, playing = false, trackKey, fullscreenRequest = 0, onFullscreenClose }: Props) {
  const [fullscreen, setFullscreen] = useState(false);
  const [closing, setClosing] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const returnFocus = useRef<HTMLElement | null>(null);
  function closeFullscreen() {
    clearTimeout(closeTimer.current);
    setClosing(true);
    closeTimer.current = setTimeout(() => {
      setFullscreen(false);
      setClosing(false);
      onFullscreenClose?.();
      returnFocus.current?.focus({ preventScroll: true });
    }, window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 220);
  }
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  const [bottomInset, setBottomInset] = useState(0);
  useEffect(() => {
    if (!fullscreen) return;
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') closeFullscreen(); };
    window.addEventListener('keydown', close);
    // Full screen lyrics end above the visible transport (sheet bar on phones, player bar on desktop).
    const measure = () => {
      const sheetTransport = document.querySelector('.now.is-open .now-transport');
      const rect = sheetTransport?.getBoundingClientRect();
      if (rect && rect.height > 0) {
        setBottomInset(Math.max(0, Math.round(window.innerHeight - rect.top)));
        return;
      }
      const player = document.querySelector('.player');
      setBottomInset(player?.getBoundingClientRect().height ?? 0);
    };
    const observer = new ResizeObserver(measure);
    const sheetTransport = document.querySelector('.now.is-open .now-transport');
    const player = document.querySelector('.player');
    if (sheetTransport) observer.observe(sheetTransport);
    if (player) observer.observe(player);
    window.addEventListener('resize', measure);
    measure();
    return () => { document.body.style.overflow = previous; observer.disconnect(); window.removeEventListener('resize', measure); window.removeEventListener('keydown', close); };
  }, [fullscreen]);
  function present(content: ReactNode) {
    return fullscreen ? createPortal(<section className={'lyrics-fullscreen' + (closing ? ' is-closing' : '')} aria-label="Full screen now playing"
      style={{ bottom: bottomInset }}>{content}</section>, document.body) : content;
  }
  const [chosen, setChosen] = useState<LyricsMatch>();
  const [searching, setSearching] = useState(false);
  const [pasteFor, setPasteFor] = useState<string>();
  const [pasteText, setPasteText] = useState('');
  const pasting = Boolean(video && pasteFor === video.id);
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<LyricsMatch[]>([]);
  const [searchError, setSearchError] = useState('');
  const matchRequest = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => matchRequest.current?.abort(), [video?.id]);
  const [following, setFollowing] = useState(true);
  useEffect(() => {
    if (fullscreenRequest > 0) {
      clearTimeout(closeTimer.current); setClosing(false); setFullscreen(true); setFollowing(true);
    }
  }, [fullscreenRequest]);
  const [shared, setShared] = useState<{ id: string; key: string; candidates: SharedLyrics[] }>();
  // The shared variant locked in for this track (set once, on first fetch, so
  // a later better variant can be *recommended* instead of silently swapped
  // in) and a variant the user declined for this track session.
  const [sharedChoice, setSharedChoice] = useState<{ id: string; key: string; variantKey: string }>();
  const [declinedVariant, setDeclinedVariant] = useState<{ id: string; key: string; variantKey: string }>();
  // A shared variant the user explicitly accepted over their own generated
  // timing for this track (generated timings otherwise take precedence).
  const [sharedOverride, setSharedOverride] = useState<{ id: string; key: string; variantKey: string }>();
  const [feedback, setFeedback] = useState<FeedbackState>(() => readLyricsFeedback());
  const [shareNotice, setShareNotice] = useState('');
  useEffect(() => { setChosen(undefined); setSearching(false); setMatches([]); setPasteFor(undefined); setPasteText(''); setShared(undefined); setSharedChoice(undefined); setDeclinedVariant(undefined); setSharedOverride(undefined); setShareNotice(''); }, [video?.id]);
  const [offset, setOffset] = useState(0);
  const activeRef = useRef<HTMLParagraphElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  function changeOffset(next: number) {
    const rounded = Math.round(next * 10) / 10;
    setOffset(rounded);
    if (video) writeOffset(video.id, rounded);
  }
  useEffect(() => {
    const container = listRef.current;
    if (!container) return;
    const resize = new ResizeObserver(() => {
      const padding = Math.max(24, container.clientHeight / 2 - 32);
      container.style.paddingTop = '16px';
      container.style.paddingBottom = padding + 'px';
      const line = activeRef.current;
      if (line && following) container.scrollTop = Math.max(0, line.offsetTop - container.clientHeight / 2 + line.clientHeight / 2);
    });
    resize.observe(container);
    return () => resize.disconnect();
  }, [state, chosen, fullscreen, following]);
  const manualUntil = useRef(0);
  useEffect(() => {
    setOffset(video?.id ? readOffset(video.id) : 0);
    manualUntil.current = 0;
    setFollowing(true);
  }, [video?.id]);

  const displayState: LyricsState = chosen ? { status: 'ready', lyrics: chosen.lyrics } : state;
  state = displayState;
  const sourceLines = state.status === 'ready' ? state.lyrics.synced : [];
  const plain = state.status === 'ready' && !state.lyrics.instrumental ? state.lyrics.plain : '';
  const input = sourceLines.length ? sourceLines : plain.split(/\r?\n/).map(text => text.trim())
    .filter(text => /\p{L}/u.test(text)).map(text => ({ text }));
  // Only synced lyrics have anchors to correct. Plain lyrics are placed from the audio
  // itself, so a display offset must not fragment their cache or move the search.
  const alignmentOffset = sourceLines.length ? offset : 0;
  const key = JSON.stringify(input);
  const textKey = useMemo(() => lyricsTextKey(input), [key]);
  const [generated, setGenerated] = useState<{ id: string; key: string; lines: LyricLine[] }>();
  const [job, setJob] = useState({ stage: '', progress: 0 });
  useEffect(() => {
    if (!bridge?.lyricsTimingResult || !video || key === '[]') return;
    const id = video.id;
    const request = bridge.lyricsTimingRequest?.(id, key, alignmentOffset);
    let disposed = false;
    let polling = false;
    let lastResult: string | undefined;
    const refresh = async () => {
      if (polling) return;
      polling = true;
      try {
      const status = JSON.parse((await bridge?.lyricsTimingStatus?.()) || '{}');
      const result = await bridge?.lyricsTimingResult?.(id, key, alignmentOffset);
      const requestKey = await request;
      if (disposed) return;
      setJob(status.id === id && (!requestKey || status.request === requestKey) ? { stage: status.stage, progress: status.progress } : { stage: '', progress: 0 });
      if (result === lastResult) return;
      lastResult = result;
      // A changed offset may not have a cached result yet. Keep the previous timings
      // visible (the player already shifts them) until the user regenerates.
      setGenerated(current => result
        ? { id, key, lines: JSON.parse(result) }
        : current && current.id === id && current.key === key ? current : undefined);
      if (result && state.status === 'ready') {
        try { localStorage.setItem('spotitube-local-lyrics:' + id, JSON.stringify(state.lyrics)); } catch { /* Storage can be full. */ }
      }
      } catch {
        if (!disposed) setJob({ stage: 'Could not read timing status', progress: 0 });
      } finally { polling = false; }
    };
    void refresh();
    const timer = window.setInterval(refresh, 1000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [video?.id, key, alignmentOffset]);

  // Shared word timings other listeners rated good: fetched per track and
  // re-polled, so a better variant published mid-track can be recommended
  // to a listener who is already using a shared copy.
  useEffect(() => {
    if (!video || key === '[]') return;
    const id = video.id;
    let disposed = false;
    const load = () => void fetchSharedLyricsList(id, textKey).then((candidates) => {
      if (!disposed) setShared({ id, key: textKey, candidates });
    });
    load();
    const timer = window.setInterval(load, 30_000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [video?.id, textKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Feedback is recorded per timing variant; the legacy text-level entry
  // (from before variants existed) still applies to every variant.
  const feedbackFor = (videoId: string, variantKey: string) =>
    feedback[feedbackKey(videoId, textKey, variantKey)] ?? feedback[feedbackKey(videoId, textKey)];

  const generatedRaw = generated && generated.id === video?.id && generated.key === key ? generated : undefined;
  const generatedVariantKey = generatedRaw ? 'local:' + lyricsVariantKey(generatedRaw.lines) : undefined;
  const generatedEntry = video && generatedVariantKey ? feedbackFor(video.id, generatedVariantKey) : undefined;
  const generatedActive = generatedRaw && !generatedEntry?.dismissed && (generatedEntry?.vote ?? 0) >= 0
    ? generatedRaw : undefined;

  const sharedCandidates = shared && video && shared.id === video.id && shared.key === textKey
    ? shared.candidates : [];
  const applicableShared = video ? sharedCandidates.filter((candidate) => {
    const entry = feedbackFor(video.id, candidate.variantKey);
    return shouldApplyShared({
      aggregate: candidate.aggregate,
      myVote: entry?.vote ?? 0,
      dismissed: Boolean(entry?.dismissed),
    });
  }) : [];
  // Lock in the first applicable variant for this track. Later polls may
  // surface a better one; that becomes a recommendation (below), not a
  // silent swap. Accepting a recommendation re-locks the choice.
  const choiceForTrack = sharedChoice && video && sharedChoice.id === video.id && sharedChoice.key === textKey
    ? sharedChoice : undefined;
  useEffect(() => {
    if (!video || choiceForTrack || !applicableShared.length) return;
    setSharedChoice({ id: video.id, key: textKey, variantKey: applicableShared[0].variantKey });
  }, [video?.id, textKey, choiceForTrack?.variantKey, applicableShared[0]?.variantKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const chosenShared = choiceForTrack
    ? applicableShared.find((candidate) => candidate.variantKey === choiceForTrack.variantKey)
    : undefined;
  const overrideForTrack = sharedOverride && video && sharedOverride.id === video.id && sharedOverride.key === textKey
    ? sharedOverride : undefined;
  const overrideShared = overrideForTrack
    ? applicableShared.find((candidate) => candidate.variantKey === overrideForTrack.variantKey)
    : undefined;
  const sharedActive = overrideShared ?? (!generatedActive ? (chosenShared ?? applicableShared[0]) : undefined);

  // What a recommendation has to beat: the shared copy on screen, or — when
  // the listener is using their own generated timing — that timing itself
  // (scored on coverage alone unless they already rated/published it, in
  // which case its pool votes count). Someone else's timing that aligns
  // more lines or is better rated wins, so it is always recommended over
  // yours; accepting it overrides the generated timing for this track.
  const ownPoolCopy = generatedRaw && video
    ? sharedCandidates.find((candidate) => candidate.variantKey === lyricsVariantKey(generatedRaw.lines))
    : undefined;
  const currentForCompare = sharedActive ?? (generatedActive && generatedVariantKey ? {
    variantKey: generatedVariantKey,
    lines: generatedActive.lines,
    aggregate: ownPoolCopy?.aggregate ?? { up: 0, down: 0 },
    promoted: false,
  } : undefined);
  // A better shared variant than the one on screen (dismissed recommendations
  // for the same variant are not repeated; a still-better one may reappear).
  // Only other listeners' timings are recommended — never your own copy.
  const declinedForTrack = declinedVariant && video && declinedVariant.id === video.id && declinedVariant.key === textKey
    ? declinedVariant : undefined;
  const recommendedShared = currentForCompare ? applicableShared.find((candidate) =>
    !candidate.mine &&
    candidate.variantKey !== currentForCompare.variantKey &&
    candidate.variantKey !== declinedForTrack?.variantKey &&
    isBetterSharedLyrics(candidate, currentForCompare)) : undefined;

  const lines = sharedActive ? sharedActive.lines : generatedActive ? generatedActive.lines : sourceLines;
  const usingGenerated = Boolean(generatedActive) && !sharedActive;
  const usingShared = Boolean(sharedActive);
  const feedbackTarget = sharedActive ? { kind: 'shared' as const, lines: sharedActive.lines, variantKey: sharedActive.variantKey }
    : generatedActive && generatedVariantKey ? { kind: 'local' as const, lines: generatedActive.lines, variantKey: generatedVariantKey } : undefined;
  const myVote = video && feedbackTarget ? (feedbackFor(video.id, feedbackTarget.variantKey)?.vote ?? 0) : 0;
  const timedLineCount = lines.filter(line => line.words?.length).length;
  const lyricLineCount = lines.filter(line => /\p{L}/u.test(line.text)).length;
  const timingLabel = timedLineCount === 0 ? 'Synced lyrics' : timedLineCount < lyricLineCount
    ? 'Word timing on ' + timedLineCount + ' of ' + lyricLineCount + ' lines'
    : 'Word-synced lyrics';
  const [timingPrompt, setTimingPrompt] = useState<{ id: string; key: string; model: boolean; audio: boolean }>();
  const prompt = timingPrompt && timingPrompt.id === video?.id && timingPrompt.key === key ? timingPrompt : undefined;
  async function startTiming(id: string) {
    setTimingPrompt(undefined);
    // Explicitly (re)generating is a vote of confidence: undismiss timings.
    if (video) {
      let next = clearLyricsDismissal(feedback, feedbackKey(video.id, textKey));
      if (generatedVariantKey) next = clearLyricsDismissal(next, feedbackKey(video.id, textKey, generatedVariantKey));
      setFeedback(next);
      writeLyricsFeedback(next);
    }
    if (await bridge?.startLyricsTiming?.(id, key, alignmentOffset)) {
      setJob({ stage: 'Preparing', progress: 0 });
      if (state.status === 'ready') {
        try { localStorage.setItem('spotitube-local-lyrics:' + id, JSON.stringify(state.lyrics)); } catch { /* Storage can be full. */ }
      }
    }
    else setJob({ stage: 'Could not start word timing. Try again after the current job finishes.', progress: 0 });
  }
  async function refreshShared() {
    if (!video) return;
    const candidates = await fetchSharedLyricsList(video.id, textKey);
    setShared({ id: video.id, key: textKey, candidates });
  }

  /**
   * Rate the generated/shared timings on screen. Good local timings are
   * published to the shared pool (as their own variant, so a better copy
   * never has to displace an existing one to be shared) so other listeners
   * get word-synced lyrics too; a downvote demotes that variant for
   * everyone and reverts this device from it.
   */
  async function rateGenerated(vote: 1 | -1) {
    if (!video || !feedbackTarget) return;
    const entryKey = feedbackKey(video.id, textKey, feedbackTarget.variantKey);
    const next = recordLyricsVote(feedback, entryKey, vote);
    setFeedback(next);
    writeLyricsFeedback(next);
    const serverVariant = feedbackTarget.kind === 'local' ? lyricsVariantKey(feedbackTarget.lines) : feedbackTarget.variantKey;
    if (vote > 0) {
      if (feedbackTarget.kind === 'local') {
        const sharedOk = await uploadSharedLyrics(video.id, textKey, feedbackTarget.lines);
        const voteOk = await castLyricsVote(video.id, textKey, 1, serverVariant);
        setShareNotice(sharedOk && voteOk ? 'Shared with other listeners — thanks!'
          : sharedOk ? 'Shared with other listeners.'
          : 'Rating saved. Sharing is unavailable right now.');
      } else {
        const voteOk = await castLyricsVote(video.id, textKey, 1, serverVariant);
        setShareNotice(voteOk ? 'Thanks for rating!' : 'Rating saved on this device.');
      }
      await refreshShared();
    } else {
      void castLyricsVote(video.id, textKey, -1, serverVariant);
      // Rejecting a timing falls back to any remaining shared copy, else normal lyrics.
      setShareNotice('Switched away from that word timing.');
    }
  }

  function useNormalLyrics() {
    if (!video || !feedbackTarget) return;
    const next = dismissLyrics(feedback, feedbackKey(video.id, textKey, feedbackTarget.variantKey));
    setFeedback(next);
    writeLyricsFeedback(next);
    setShareNotice('Showing the normal lyrics.');
  }

  const generating = ['Preparing', 'Downloading model', 'Fetching audio', 'Aligning lyrics', 'Checking word boundaries with Whisper', 'Waiting to resume analysis'].includes(job.stage);
  // Offer timing whenever any lyric line still lacks words, so partial lrcmux timing
  // can be completed instead of hiding the control after the first word-timed line.
  const needsTiming = sourceLines.length
    ? sourceLines.some(line => /\p{L}/u.test(line.text) && !line.words?.length)
    : /\p{L}/u.test(plain);
  const someTimed = sourceLines.some(line => line.words?.length);
  const timingControl = bridge?.startLyricsTiming && video && input.length > 0 && needsTiming && (
      <div className="lyrics-match-toggle">
        {generating ? <button onClick={() => bridge?.cancelLyricsTiming?.()}>Cancel word timing</button> :
          <button onClick={async () => {
            const model = !(await bridge?.lyricsModelInstalled?.());
            const audio = !(await bridge?.lyricsAudioDownloaded?.(video.id));
            if (model || audio) setTimingPrompt({ id: video.id, key, model, audio });
            else startTiming(video.id);
          }}>{lines !== sourceLines ? 'Regenerate word timing' : someTimed ? 'Complete word timing' : 'Generate word timing'}</button>}
        {job.stage && <span role="status">{job.stage}{job.progress > 0 ? ' · ' + Math.round(job.progress * 100) + '%' : ''}</span>}
      </div>
    );
  const clock = useLyricsClock(time, playing, trackKey);
  const effective = clock.time - offset;

  const active = useMemo(() => {
    let index = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].time <= effective) index = i;
      else break;
    }
    return index;
  }, [lines, effective]);

  const lastScroll = useRef<{ revision: number; lines: typeof lines; fullscreen: boolean }>(undefined);
  useLayoutEffect(() => {
    if (!following) { lastScroll.current = undefined; return; }
    const container = listRef.current;
    if (container && active < 0) { container.scrollTop = 0; return; }
    const line = activeRef.current;
    if (!container || !line) return;
    const previous = lastScroll.current;
    const jump = !previous || previous.revision !== clock.revision ||
      previous.lines !== lines || previous.fullscreen !== fullscreen;
    lastScroll.current = { revision: clock.revision, lines, fullscreen };
    // Scroll only the lyric list, never the page around it.
    const top = line.offsetTop - container.clientHeight / 2 + line.clientHeight / 2;
    container.scrollTo({ top: Math.max(0, top), behavior: jump || window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }, [active, following, fullscreen, bottomInset, clock.revision, lines]);
  function browse() {
    setFollowing(false);
    manualUntil.current = Date.now();
  }
  useEffect(() => {
    const timer = setInterval(() => {
      if (manualUntil.current && Date.now() - manualUntil.current >= 5000) {
        manualUntil.current = 0;
        setFollowing(true);
      }
    }, 250);
    return () => clearInterval(timer);
  }, []);
  const recommendedDetail = recommendedShared && currentForCompare ? (() => {
    const better = lyricsTimingCoverage(recommendedShared.lines);
    const current = lyricsTimingCoverage(currentForCompare.lines);
    if (better.timedLines > current.timedLines) {
      const diff = better.timedLines - current.timedLines;
      return `${diff} more line${diff === 1 ? '' : 's'} word-synced`;
    }
    if (better.timedWords > current.timedWords) return 'word timing on more words';
    return 'top-rated by other listeners';
  })() : '';
  const header = <div className="lyrics-heading">
    <div className="lyrics-toolbar">
      <span className="lyrics-label">Lyrics</span>
    <button className="lyrics-expand" onClick={() => {
      setFollowing(true);
      if (fullscreen) closeFullscreen();
      else setFullscreen(true);
    }}
      aria-label={fullscreen ? 'Close full screen lyrics' : 'Open full screen lyrics'}>
      {fullscreen ? 'Close' : 'Full screen'}
    </button>
    </div>
    <div className="lyrics-track"><strong>{video?.title || 'Your next sing-along'}</strong><small>{video?.author_name}</small></div>
    {feedbackTarget && video && (
      <div className="lyrics-feedback" role="group" aria-label="Rate word timing">
        <span>{usingGenerated ? 'Generated word timing — accurate?'
          : sharedActive?.promoted ? 'Community word-synced lyrics — accurate?'
          : 'Shared word timing — accurate?'}</span>
        <button type="button" className={'lyrics-rate' + (myVote > 0 ? ' is-rated' : '')}
          aria-label="Good word timing" aria-pressed={myVote > 0}
          onClick={() => void rateGenerated(1)}><Icon name="thumb-up" size={15} /></button>
        <button type="button" className={'lyrics-rate' + (myVote < 0 ? ' is-rated' : '')}
          aria-label="Bad word timing, use normal lyrics" aria-pressed={myVote < 0}
          onClick={() => void rateGenerated(-1)}><Icon name="thumb-down" size={15} /></button>
        {myVote === 0 && <button type="button" className="lyrics-rate-text" onClick={useNormalLyrics}>Use normal lyrics</button>}
      </div>
    )}
    {recommendedShared && video && (
      <div className="lyrics-feedback lyrics-recommendation" role="group" aria-label="Recommended shared word timing">
        <span>{usingGenerated ? 'Better shared word timing than yours' : 'Better shared word timing available'} — {recommendedDetail}.</span>
        <button type="button" className="lyrics-rate-text"
          onClick={() => {
            setSharedChoice({ id: video.id, key: textKey, variantKey: recommendedShared.variantKey });
            if (usingGenerated) setSharedOverride({ id: video.id, key: textKey, variantKey: recommendedShared.variantKey });
            setShareNotice('Using the recommended word timing. Rate it below if it looks right.');
          }}>
          Use it
        </button>
        <button type="button" className="lyrics-rate-text"
          onClick={() => setDeclinedVariant({ id: video.id, key: textKey, variantKey: recommendedShared.variantKey })}>
          Keep current
        </button>
      </div>
    )}
    {shareNotice && <small className="lyrics-share-notice" role="status">{shareNotice}</small>}
    {video && <details className="lyrics-options">
      <summary>Lyrics options</summary>
      <div className="lyrics-option-controls">
        {lines.length > 0 && <small>{timingLabel}</small>}
        {usingShared && <small>{sharedActive?.promoted ? 'Top-rated community word timing' : 'Shared word timing from another listener'}</small>}
        {usingGenerated && myVote > 0 && <small>Shared with other listeners</small>}
        {state.status === 'ready' && state.lyrics.source && <small>{state.lyrics.source}</small>}
    {timingControl}
    {prompt && <div className="lyrics-paste" role="group" aria-label="Start word timing">
      {prompt.model && <small>The lyrics model is a 1.26 GB download and requires 1.30 GB of free space.</small>}
      {prompt.audio && <small>Spotitube will fetch a temporary copy of the audio for analysis.</small>}
      <button className="primary" onClick={() => startTiming(prompt.id)}>
        {prompt.model ? 'Download model and generate' : 'Start word timing'}
      </button>
      <button className="secondary" onClick={() => setTimingPrompt(undefined)}>Cancel</button>
    </div>}
    {video && <button type="button" className="lyrics-match-toggle" aria-expanded={pasting}
      onClick={() => {
        setPasteFor(pasting ? undefined : video.id);
        setPasteText(state.status === 'ready' && state.lyrics.source === 'Pasted lyrics' ? state.lyrics.plain : '');
        setSearching(false);
      }}>{pasting ? 'Close pasted lyrics' : 'Paste lyrics'}</button>}
    {video && pasting && <form className="lyrics-paste" onSubmit={(event) => {
      event.preventDefault();
      const plain = pasteText.replace(/\r\n?/g, '\n').trim();
      if (!/\p{L}/u.test(plain)) return;
      const lyrics = { plain, synced: [], source: 'Pasted lyrics' };
      chooseLyrics(video.id, lyrics);
      setChosen({ title: video.title, artist: video.author_name, duration: video.duration ?? 0, lyrics });
      setPasteFor(undefined);
      setPasteText('');
      changeOffset(0);
    }}>
      <label htmlFor="lyrics-paste-text">Lyrics for this recording</label>
      <textarea id="lyrics-paste-text" rows={6} maxLength={20000} value={pasteText}
        onChange={event => setPasteText(event.target.value)} />
      <button type="submit" className="secondary" disabled={!/\p{L}/u.test(pasteText)}>Save lyrics</button>
    </form>}
    <button className="lyrics-match-toggle" aria-expanded={searching} onClick={() => { setQuery(video?.title || ''); setPasteFor(undefined); setSearching(!searching); }}>{searching ? 'Close search' : 'Change lyrics match'}<span aria-hidden="true">{searching ? '−' : '+'}</span></button>
    {searching && <form onSubmit={async (event) => {
      event.preventDefault(); setSearchError('');
      matchRequest.current?.abort();
      const request = new AbortController();
      matchRequest.current = request;
      try {
        const results = await searchLyricsMatches(query, request.signal);
        if (!request.signal.aborted) setMatches(results);
      }
      catch { if (!request.signal.aborted) setSearchError('Could not search lyrics. Try again.'); }
    }}>
      <input aria-label="Song and artist" value={query} onChange={(event) => setQuery(event.target.value)} />
      <button>Search</button>
      {searchError && <p role="alert">{searchError}</p>}
      {matches.map((match, index) => <button type="button" key={index} onClick={() => {
        if (video) chooseLyrics(video.id, match.lyrics);
        setChosen(match); setSearching(false); changeOffset(0);
      }}>{match.title} · {match.artist} · {Math.floor(match.duration / 60)}:{String(match.duration % 60).padStart(2, '0')} · {match.lyrics.synced.length ? 'Synced' : 'Unsynced'}</button>)}
    </form>}
      </div>
    </details>}
  </div>;

  if (fullscreen && video && (state.status !== 'ready' || state.lyrics.instrumental ||
      (!state.lyrics.synced.length && !state.lyrics.plain.trim()))) {
    return present(
      <div className="lyrics-wrap now-playing-artwork">
        {header}
        <div className="now-playing-cover"><img src={video.thumbnail_url} alt={video.title} /></div>
        <p role="status">{state.status === 'loading' ? 'Finding lyrics…' :
          state.status === 'ready' && state.lyrics.instrumental ? 'Instrumental' : 'Lyrics unavailable for this song'}</p>
        {onRetry && state.status !== 'loading' && <button className="secondary" onClick={onRetry}>Try lyrics again</button>}
      </div>,
    );
  }

  if (state.status === 'loading') {
    return present(
      <div className="lyrics lyrics-status lyrics-loading" aria-busy="true">{header}
        <div className="lyrics-skeleton" aria-hidden="true"><i /><i /><i /></div>
        <strong>Finding lyrics…</strong>
        <small>Searching for a synced match.</small>
      </div>
    );
  }

  if (state.status === 'none' || state.status === 'error') {
    return present(
      <div className="lyrics lyrics-status">{header}
        <strong>{state.status === 'error' ? 'Lyrics unavailable' : 'No lyrics found'}</strong>
        <small>
          {state.status === 'error'
            ? 'Could not reach the lyrics service. Check your connection.'
            : 'Nothing matched this track yet.'}
        </small>
        {state.status === 'error' && onRetry && (
          <button type="button" className="secondary" onClick={onRetry}>
            Try again
          </button>
        )}
      </div>
    );
  }

  if (state.status !== 'ready') {
    return present(
      <div className="lyrics lyrics-status">{header}
        <strong>Lyrics</strong>
        <small>Play a track to see its lyrics.</small>
      </div>
    );
  }

  if (state.lyrics.instrumental) {
    return present(
      <div className="lyrics lyrics-status">{header}
        <strong>Instrumental</strong>
        <small>This track has no lyrics.</small>
      </div>
    );
  }

  if (!lines.length) {
    return present(
      <div className="lyrics-wrap">{header}<small className="lyrics-mode">Unsynced lyrics</small>
        <div className="lyrics lyrics-plain">{state.lyrics.plain.split(/\r?\n/).map((line, index) =>
          <p key={index}>{line || '\u00a0'}</p>)}</div>
      </div>
    );
  }

  return present(
    <div className="lyrics-wrap">{header}
      {!following && <div className="lyrics-follow-bar">
        <span className="lyrics-mode"><span className="lyrics-sync-dot" aria-hidden="true" />{following ? timingLabel : 'Browsing lyrics'}</span>
        {!following && <button className="lyrics-resume" onClick={() => { manualUntil.current = 0; setFollowing(true); }}>Resume</button>}
      </div>}
      <div className="lyrics" ref={listRef}
        onWheel={browse}
        onTouchMove={browse}>
        {lines.map((line, index) => (
          <p
            key={index + ':' + line.time}
            ref={index === active ? activeRef : undefined}
            className={'lyrics-line' + (active >= 0 && line.time === lines[active].time ? ' active' : index < active ? ' past' : '')}
            role="button" tabIndex={0}
            aria-current={index === active ? 'true' : undefined}
            onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              manualUntil.current = 0;
              setFollowing(true);
              onSeek(Math.max(0, line.time + offset));
            } }}
            onClick={() => { manualUntil.current = 0; setFollowing(true); onSeek(Math.max(0, line.time + offset)); }}
            title="Seek to this line"
          >
            {line.words?.length ? <TimedWords words={line.words} active={active >= 0 && line.time === lines[active].time}
              read={clock.read} offset={offset} /> : <span>{line.text || '♪'}</span>}
          </p>
        ))}
      </div>
      <div className="lyrics-footer">
        <span>{state.lyrics.source || 'lrclib.net'}</span>
        <details className="lyrics-offset"><summary>Timing</summary>
          <button type="button" onClick={() => changeOffset(offset - 0.5)}>
            −0.5s
          </button>
          <button type="button" onClick={() => changeOffset(offset - 0.1)}>
            −0.1s
          </button>
          <span>{offset.toFixed(1)}s</span>
          <button type="button" onClick={() => changeOffset(offset + 0.1)}>
            +0.1s
          </button>
          <button type="button" onClick={() => changeOffset(offset + 0.5)}>
            +0.5s
          </button>
          <button type="button" onClick={() => changeOffset(0)}>
            Reset
          </button>
        </details>
      </div>
    </div>
  );
}
