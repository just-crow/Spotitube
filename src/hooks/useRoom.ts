import { useEffect, useRef, useState } from 'react';
import { uuid } from '../lib/format';
import { openRoomChannel, type RoomMessage, type RoomSession, type PresenceMember } from '../lib/rooms';
import { read, write } from '../lib/storage';
import {
  MAX_ROOM_MEMBERS,
  MAX_ROOM_QUEUE,
  MAX_UPCOMING_PER_PERSON,
  allowedAddCount,
  cleanDisplayName,
  computeClockOffset,
  currentIndexOf,
  decideCorrection,
  expectedPosition,
  generateRoomCode,
  isValidRoomCode,
  needsChannelReopen,
  nextHostId,
  normalizeRoomCode,
  resumePosition,
  slotsUsed,
  trackedBeatKey,
  type Beat,
  type ClockSample,
  type RoomEntry,
  type RoomMemberInfo,
} from '../lib/room-logic';
import { nativeSetRoomKeepAlive } from '../lib/platform';
import type { Video } from '../types';

export type RoomPlaybackState = {
  key: string | null;
  time: number;
  playing: boolean;
  loading: boolean;
  duration?: number;
};

/** Playback surface the room engine drives; App adapts its native/web players to this. */
export type RoomAdapter = {
  getState: () => RoomPlaybackState;
  playQueueAt: (entries: RoomEntry[], index: number, positionSec: number, autoplay: boolean) => void;
  applyQueue: (entries: RoomEntry[]) => void;
  seek: (seconds: number) => void;
  play: () => void;
  pause: () => void;
};

export type AddSongsOptions = { jumpWhenHost?: boolean; jumpToVideoId?: string };

/**
 * Survives process death (background kill on Android): enough to rejoin the
 * same room as the same member after relaunch. The host's next snapshot —
 * not this copy — is what actually resyncs playback.
 */
type PersistedRoom = {
  code: string;
  myId: string;
  name: string;
  isHost: boolean;
  queue: RoomEntry[];
  seq: Record<string, number>;
  nextSeq: number;
  currentKey: string | null;
  hold: boolean;
};

const ROOM_SESSION_KEY = 'spotitube-room-session';

type Phase = 'idle' | 'connecting' | 'inroom';

const HOST_GRACE_MS = 2500;
const HOST_BEAT_MS = 2000;
const CORRECT_TICK_MS = 1000;
const PING_MS = 20000;
const JOIN_TIMEOUT_MS = 4000;

export function useRoom(adapter: RoomAdapter, onNotice?: (message: string) => void) {
  const myIdRef = useRef(read<PersistedRoom | null>(ROOM_SESSION_KEY, null)?.myId || uuid());
  const myId = myIdRef.current;
  const adapterRef = useRef(adapter);
  adapterRef.current = adapter;
  const onNoticeRef = useRef(onNotice);
  onNoticeRef.current = onNotice;
  const notice = (message: string) => onNoticeRef.current?.(message);

  const [phase, setPhase] = useState<Phase>('idle');
  const [code, setCode] = useState('');
  const [isHost, setIsHost] = useState(false);
  const [hostId, setHostId] = useState<string | null>(null);
  const [hostName, setHostName] = useState('');
  const [myName, setMyName] = useState('');
  const [members, setMembers] = useState<RoomMemberInfo[]>([]);
  const [queue, setQueueState] = useState<RoomEntry[]>([]);
  const [currentKey, setCurrentKey] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [personalHold, setPersonalHold] = useState(false);

  const phaseRef = useRef<Phase>('idle');
  const isHostRef = useRef(false);
  const hostIdRef = useRef<string | null>(null);
  const hostNameRef = useRef('');
  const pendingHostRef = useRef<string | null>(null);
  const pendingHostNameRef = useRef('');
  const myNameRef = useRef('');
  const queueRef = useRef<RoomEntry[]>([]);
  const currentKeyRef = useRef<string | null>(null);
  const seqMapRef = useRef<Record<string, number>>({});
  const nextSeqRef = useRef(1);
  const presenceRef = useRef<PresenceMember[]>([]);
  const sessionRef = useRef<RoomSession | null>(null);
  const subscribedOnceRef = useRef(false);
  const pendingRoleRef = useRef<'host' | 'guest' | null>(null);
  const beatRef = useRef<Beat | null>(null);
  const lastBeatReceivedRef = useRef(0);
  const lastBeatSentRef = useRef(0);
  const lastSnapshotRequestRef = useRef(0);
  const clockSamplesRef = useRef<ClockSample[]>([]);
  const clockOffsetRef = useRef(0);
  const clockReadyRef = useRef(false);
  const suppressUntilRef = useRef(0);
  const codeRef = useRef('');
  const personalHoldRef = useRef(false);
  const holdSinceRef = useRef(0);
  const playMismatchRef = useRef(0);
  const prevBeatPlayingRef = useRef<boolean | undefined>(undefined);
  const lastSubscribedAtRef = useRef(0);
  const lastChannelStatusRef = useRef('');
  const lastResyncAtRef = useRef(0);
  const sessionCheckedRef = useRef(false);
  const rejoiningHostRef = useRef(false);
  const joinRetryRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const joinTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const promotionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Bumped on every open/cleanup so a late async close-then-open cannot
  // resurrect a superseded or cleaned-up session.
  const sessionGenerationRef = useRef(0);
  const reopenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reopenAttemptsRef = useRef(0);
  const lastReopenAtRef = useRef(0);
  const pendingReopenRef = useRef(false);
  const reassertedForRef = useRef<string | null>(null);
  const resumeGenerationRef = useRef(0);
  const resurrectionTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const setPhaseBoth = (next: Phase) => { phaseRef.current = next; setPhase(next); };
  const setIsHostBoth = (next: boolean) => { isHostRef.current = next; setIsHost(next); };
  const setHostBoth = (id: string | null, name: string) => {
    hostIdRef.current = id; hostNameRef.current = name; setHostId(id); setHostName(name);
  };
  const setCodeBoth = (next: string) => { codeRef.current = next; setCode(next); };
  const setHoldBoth = (next: boolean) => {
    personalHoldRef.current = next;
    setPersonalHold(next);
    if (next) { holdSinceRef.current = Date.now(); playMismatchRef.current = 0; }
  };
  const setQueueBoth = (next: RoomEntry[]) => { queueRef.current = next; setQueueState(next); };
  const setCurrentKeyBoth = (next: string | null) => {
    if (currentKeyRef.current === next) return;
    currentKeyRef.current = next; setCurrentKey(next);
  };

  function refreshMembers(raw: PresenceMember[] = presenceRef.current) {
    const merged = raw.map((member) => ({
      id: member.id,
      name: member.name,
      seq: seqMapRef.current[member.id],
      isHost: member.id === hostIdRef.current,
    }));
    merged.sort((a, b) => {
      const seqA = a.seq ?? Number.POSITIVE_INFINITY;
      const seqB = b.seq ?? Number.POSITIVE_INFINITY;
      return seqA !== seqB ? seqA - seqB : a.name.localeCompare(b.name);
    });
    setMembers(merged);
  }

  function currentBeat(): Beat {
    const state = adapterRef.current.getState();
    return {
      // Only room-queue tracks are broadcast. Before the first room song the
      // host may still be playing their solo queue locally; that playback is
      // not part of the room and must not leak to guests as a phantom track.
      key: trackedBeatKey(queueRef.current, state.key, currentKeyRef.current),
      pos: state.time || 0,
      playing: state.playing,
      hostNow: Date.now(),
      seq: seqMapRef.current[myId],
    };
  }

  function sendBeat(force = false) {
    if (!isHostRef.current || phaseRef.current !== 'inroom' || !sessionRef.current) return;
    const now = Date.now();
    if (!force && now - lastBeatSentRef.current < 350) return;
    lastBeatSentRef.current = now;
    const beat = currentBeat();
    setCurrentKeyBoth(beat.key);
    sessionRef.current.send({ kind: 'beat', hostId: myId, beat });
  }

  function broadcastQueue(next: RoomEntry[]) {
    sessionRef.current?.send({ kind: 'queue', hostId: myId, queue: next });
  }

  function pingNow() {
    if (isHostRef.current || !sessionRef.current) return;
    sessionRef.current.send({ kind: 'ping', from: myId, t0: Date.now() });
  }

  function requestSnapshot() {
    lastSnapshotRequestRef.current = Date.now();
    sessionRef.current?.send({ kind: 'snapshot-request', from: myId, name: myNameRef.current });
  }

  function clearJoinTimers() {
    if (joinRetryRef.current) clearInterval(joinRetryRef.current);
    if (joinTimeoutRef.current) clearTimeout(joinTimeoutRef.current);
    joinRetryRef.current = undefined;
    joinTimeoutRef.current = undefined;
  }

  function cancelPromotion() {
    if (promotionTimerRef.current) clearTimeout(promotionTimerRef.current);
    promotionTimerRef.current = null;
  }

  /** Snapshot of the in-room session for process-death recovery. */
  function persistSession() {
    if (phaseRef.current !== 'inroom') return;
    const saved: PersistedRoom = {
      code: codeRef.current, myId, name: myNameRef.current, isHost: isHostRef.current, queue: queueRef.current,
      seq: seqMapRef.current, nextSeq: nextSeqRef.current,
      currentKey: currentKeyRef.current, hold: personalHoldRef.current,
    };
    write(ROOM_SESSION_KEY, saved);
  }

  /**
   * Another member wins host arbitration (see resolveCompetingHost): yield
   * and follow as a guest, resyncing from their snapshot.
   */
  function adoptHost(hostId: string, hostName?: string) {
    if (!isHostRef.current || hostId === myId) return;
    reassertedForRef.current = null;
    setIsHostBoth(false);
    pendingRoleRef.current = 'guest';
    setHostBoth(hostId, hostName || pendingHostNameRef.current || 'Host');
    pendingHostRef.current = null;
    setStatus('Listening together');
    notice(`${hostNameRef.current || 'Another member'} is hosting now`);
    // Our queue/beat state is stale relative to the acting host: resync.
    requestSnapshot();
    pingNow();
  }

  /**
   * Two members both think they host (e.g. the original host foregrounds
   * after a successor was promoted while it was minimized). Join order
   * arbitrates so exactly one wins: the earlier joiner reasserts with a
   * host-claim (guests and the successor then converge on them), the later
   * joiner yields. Returns true when this device is still the host.
   */
  function resolveCompetingHost(otherId: string, otherSeq: number | undefined): boolean {
    if (!isHostRef.current || otherId === myId) return isHostRef.current;
    const mySeq = seqMapRef.current[myId];
    if (otherSeq === undefined || mySeq === undefined || otherSeq < mySeq) {
      adoptHost(otherId);
      return false;
    }
    if (otherSeq > mySeq && reassertedForRef.current !== otherId) {
      reassertedForRef.current = otherId;
      sessionRef.current?.send({ kind: 'host-claim', from: myId, name: myNameRef.current, seq: mySeq });
      broadcastQueue(queueRef.current);
      sendBeat(true);
    }
    return true;
  }

  /**
   * Reopen the channel after a backoff. While hidden, reopening is pointless
   * (a fresh subscribe just errors again), so defer to the foreground resync.
   */
  function scheduleReopen() {
    if (phaseRef.current === 'idle' || reopenTimerRef.current) return;
    const attempt = reopenAttemptsRef.current++;
    const delay = Math.min(15000, 1000 * 2 ** Math.min(attempt, 4));
    reopenTimerRef.current = setTimeout(() => {
      reopenTimerRef.current = null;
      if (phaseRef.current === 'idle') return;
      if (document.hidden) { pendingReopenRef.current = true; return; }
      reopenSession();
    }, delay);
  }

  function cleanupSession(message?: string) {
    clearJoinTimers();
    cancelPromotion();
    if (reopenTimerRef.current) clearTimeout(reopenTimerRef.current);
    reopenTimerRef.current = null;
    if (resurrectionTimerRef.current) clearInterval(resurrectionTimerRef.current);
    resurrectionTimerRef.current = null;
    pendingReopenRef.current = false;
    reopenAttemptsRef.current = 0;
    sessionGenerationRef.current++;
    void sessionRef.current?.close().catch(() => {});
    sessionRef.current = null;
    subscribedOnceRef.current = false;
    pendingRoleRef.current = null;
    pendingHostRef.current = null;
    presenceRef.current = [];
    seqMapRef.current = {};
    nextSeqRef.current = 1;
    beatRef.current = null;
    clockSamplesRef.current = [];
    clockOffsetRef.current = 0;
    clockReadyRef.current = false;
    setQueueBoth([]);
    setCurrentKeyBoth(null);
    setHoldBoth(false);
    prevBeatPlayingRef.current = undefined;
    setMembers([]);
    setIsHostBoth(false);
    setHostBoth(null, '');
    setCodeBoth('');
    setPhaseBoth('idle');
    setStatus('');
    if (message) notice(message);
  }

  function claimHost() {
    reassertedForRef.current = null;
    setHoldBoth(false);
    const mySeq = seqMapRef.current[myId] ?? nextSeqRef.current++;
    seqMapRef.current[myId] = mySeq;
    setIsHostBoth(true);
    setHostBoth(myId, myNameRef.current);
    refreshMembers();
    sessionRef.current?.send({ kind: 'host-claim', from: myId, name: myNameRef.current, seq: mySeq });
    notice("You're hosting now — the room keeps playing in sync.");
    window.setTimeout(() => {
      broadcastQueue(queueRef.current);
      sendBeat(true);
    }, 80);
  }

  /**
   * Guest-only local pause: the room keeps playing, this device stops.
   * While held, beats/queue still update silently (corrections suppressed)
   * so resuming can jump straight to the host's current position.
   */
  function enterPersonalHold() {
    if (phaseRef.current !== 'inroom' || isHostRef.current || personalHoldRef.current) return;
    setHoldBoth(true);
    adapterRef.current.pause();
    setStatus('Paused for you — play to rejoin at the room position');
    notice('Paused for you only. The room keeps playing.');
  }

  function resumeFromHold() {
    if (!personalHoldRef.current || isHostRef.current) return;
    setHoldBoth(false);
    const adapter = adapterRef.current;
    const beat = beatRef.current;
    if (beat?.key) {
      const index = currentIndexOf(queueRef.current, beat.key);
      if (index >= 0) {
        const expected = expectedPosition(beat, Date.now() + clockOffsetRef.current);
        const pos = resumePosition(expected, queueRef.current[index].video.duration);
        if (adapter.getState().key === beat.key) {
          // Same track: seek to the host and follow their play state.
          adapter.seek(pos);
          if (beat.playing) adapter.play();
        } else {
          // Host moved on (or the local queue went stale): rebuild at the host.
          adapter.playQueueAt(queueRef.current, index, pos, beat.playing);
        }
      } else {
        adapter.play();
      }
    } else {
      adapter.play();
    }
    suppressUntilRef.current = Date.now() + 2500;
    playMismatchRef.current = 0;
    setStatus('Listening together');
  }

  function togglePersonalPause() {
    if (phaseRef.current !== 'inroom' || isHostRef.current) return;
    if (personalHoldRef.current) resumeFromHold();
    else enterPersonalHold();
  }

  function checkPromotion() {
    promotionTimerRef.current = null;
    if (phaseRef.current !== 'inroom' || isHostRef.current) return;
    const departed = hostIdRef.current;
    if (!departed || presenceRef.current.some((member) => member.id === departed)) return;
    const successor = nextHostId(
      presenceRef.current.map((member) => ({ id: member.id, seq: seqMapRef.current[member.id] })),
      departed,
    );
    if (!successor) {
      setStatus('Waiting for the host…');
      return;
    }
    if (successor === myId) {
      claimHost();
    } else {
      setStatus('Host left — a new host will take over…');
      promotionTimerRef.current = setTimeout(checkPromotion, 3000);
    }
  }

  function hostHandleSnapshotRequest(message: Extract<RoomMessage, { kind: 'snapshot-request' }>) {
    if (!isHostRef.current || message.from === myId) return;
    if (seqMapRef.current[message.from] === undefined && presenceRef.current.length >= MAX_ROOM_MEMBERS) {
      sessionRef.current?.send({ kind: 'add-result', to: message.from, ok: false, message: 'That room is full (10 people max).' });
      return;
    }
    if (seqMapRef.current[message.from] === undefined) {
      seqMapRef.current[message.from] = nextSeqRef.current++;
    }
    sessionRef.current?.send({
      kind: 'snapshot',
      to: message.from,
      hostId: myId,
      hostName: myNameRef.current,
      seq: { ...seqMapRef.current },
      queue: queueRef.current,
      beat: currentBeat(),
    });
    refreshMembers();
  }

  function hostAppend(from: string, fromName: string, videos: Video[]): number {
    const adapter = adapterRef.current;
    const currentKeyNow = adapter.getState().key ?? currentKeyRef.current;
    const allowed = allowedAddCount(queueRef.current, from, currentKeyNow, videos.length);
    if (allowed <= 0) return 0;
    const name = cleanDisplayName(fromName, 'Guest');
    const fresh: RoomEntry[] = videos.slice(0, allowed).map((video) => ({
      key: uuid(), video, byId: from, byName: name, at: Date.now(),
    }));
    const wasEmpty = queueRef.current.length === 0;
    const next = [...queueRef.current, ...fresh];
    setQueueBoth(next);
    adapter.applyQueue(next);
    broadcastQueue(next);
    if (wasEmpty && next.length) {
      // The first song in an (empty) room starts playback for everyone —
      // including the host, whose solo track is not a room track.
      adapter.playQueueAt(next, 0, 0, true);
      suppressUntilRef.current = Date.now() + 2500;
    }
    sendBeat(true);
    return fresh.length;
  }

  function handleMessage(message: RoomMessage) {
    switch (message.kind) {
      case 'snapshot-request':
        hostHandleSnapshotRequest(message);
        return;
      case 'snapshot': {
        if (message.to !== myId) return;
        if (resolveCompetingHost(message.hostId, message.seq[message.hostId])) return;
        clearJoinTimers();
        seqMapRef.current = { ...message.seq };
        nextSeqRef.current = Math.max(1, ...Object.values(message.seq).map((value) => value + 1));
        beatRef.current = message.beat;
        lastBeatReceivedRef.current = Date.now();
        setCurrentKeyBoth(message.beat.key);
        pendingHostRef.current = null;
        setHostBoth(message.hostId, message.hostName);
        setIsHostBoth(false);
        setQueueBoth(message.queue);
        setPhaseBoth('inroom');
        setStatus('Listening together');
        refreshMembers();
        cancelPromotion();
        if (personalHoldRef.current) {
          // Held guest: track the room silently, stay paused locally.
          setStatus('Paused for you — play to rejoin at the room position');
          adapterRef.current.applyQueue(message.queue);
          suppressUntilRef.current = Date.now() + 2500;
          pingNow();
          return;
        }
        const state = adapterRef.current.getState();
        const index = message.beat.key ? currentIndexOf(message.queue, message.beat.key) : -1;
        if (message.beat.key && index >= 0 && state.key !== message.beat.key) {
          adapterRef.current.playQueueAt(
            message.queue, index,
            expectedPosition(message.beat, Date.now() + clockOffsetRef.current),
            message.beat.playing,
          );
          suppressUntilRef.current = Date.now() + 2500;
        } else {
          adapterRef.current.applyQueue(message.queue);
        }
        pingNow();
        return;
      }
      case 'queue': {
        if (resolveCompetingHost(message.hostId, seqMapRef.current[message.hostId])) return;
        if (hostIdRef.current && message.hostId !== hostIdRef.current && message.hostId !== pendingHostRef.current) return;
        if (!hostIdRef.current) setHostBoth(message.hostId, hostName || 'Host');
        setQueueBoth(message.queue);
        adapterRef.current.applyQueue(message.queue);
        return;
      }
      case 'beat': {
        if (resolveCompetingHost(message.hostId, message.beat.seq ?? seqMapRef.current[message.hostId])) return;
        if (hostIdRef.current && message.hostId !== hostIdRef.current && message.hostId !== pendingHostRef.current) return;
        if (!hostIdRef.current || message.hostId === pendingHostRef.current) {
          setHostBoth(message.hostId, message.hostId === pendingHostRef.current ? pendingHostNameRef.current : hostNameRef.current || 'Host');
          pendingHostRef.current = null;
        }
        beatRef.current = message.beat;
        lastBeatReceivedRef.current = Date.now();
        setCurrentKeyBoth(message.beat.key);
        cancelPromotion();
        setStatus((current) => (current.startsWith('Reconnecting') ? 'Listening together' : current));
        return;
      }
      case 'add': {
        if (!isHostRef.current) return;
        const videos = (message.videos || []).filter((video) => video && typeof video.id === 'string');
        const added = hostAppend(message.from, message.name, videos);
        sessionRef.current?.send({
          kind: 'add-result',
          to: message.from,
          ok: added > 0,
          message: added > 0
            ? `Added ${added} song${added === 1 ? '' : 's'} to the room queue`
            : `You already have ${MAX_UPCOMING_PER_PERSON} songs waiting — wait for one to play.`,
        });
        return;
      }
      case 'add-result':
        if (message.to === myId) notice(message.message);
        return;
      case 'remove': {
        if (!isHostRef.current) return;
        const queueNow = queueRef.current;
        const index = queueNow.findIndex((entry) => entry.key === message.key);
        if (index < 0) return;
        const currentIdx = currentIndexOf(queueNow, adapterRef.current.getState().key ?? currentKeyRef.current);
        if (currentIdx >= 0 && index <= currentIdx) return;
        if (queueNow[index].byId !== message.from) return;
        const next = queueNow.filter((entry) => entry.key !== message.key);
        setQueueBoth(next);
        adapterRef.current.applyQueue(next);
        broadcastQueue(next);
        sendBeat(true);
        return;
      }
      case 'ping':
        if (isHostRef.current) {
          sessionRef.current?.send({ kind: 'pong', to: message.from, t0: message.t0, hostNow: Date.now() });
        }
        return;
      case 'pong': {
        if (message.to !== myId || isHostRef.current) return;
        clockSamplesRef.current = [
          ...clockSamplesRef.current.slice(-4),
          { t0: message.t0, hostNow: message.hostNow, t1: Date.now() },
        ];
        clockOffsetRef.current = computeClockOffset(clockSamplesRef.current);
        clockReadyRef.current = true;
        return;
      }
      case 'host-claim': {
        if (message.from === myId) return;
        if (isHostRef.current) {
          const mySeq = seqMapRef.current[myId];
          if (mySeq !== undefined && message.seq >= mySeq) return;
          adoptHost(message.from, message.name);
        }
        seqMapRef.current[message.from] = message.seq;
        nextSeqRef.current = Math.max(nextSeqRef.current, message.seq + 1);
        pendingHostRef.current = null;
        clockSamplesRef.current = [];
        clockOffsetRef.current = 0;
        clockReadyRef.current = false;
        suppressUntilRef.current = Date.now() + HOST_GRACE_MS;
        beatRef.current = null;
        setHostBoth(message.from, message.name);
        cancelPromotion();
        refreshMembers();
        setStatus('Listening together');
        notice(`${message.name} is hosting now`);
        requestSnapshot();
        pingNow();
        return;
      }
      case 'closed':
        if (message.hostId === hostIdRef.current || message.hostId === pendingHostRef.current) {
          cleanupSession('The host ended the room. Your playback continues locally.');
        }
        return;
    }
  }

  function handlePresence(raw: PresenceMember[]) {
    presenceRef.current = raw;
    refreshMembers(raw);
    if (phaseRef.current !== 'inroom' || isHostRef.current) return;
    const departed = hostIdRef.current;
    if (!departed) return;
    if (raw.some((member) => member.id === departed)) {
      cancelPromotion();
      return;
    }
    if (!promotionTimerRef.current) {
      promotionTimerRef.current = setTimeout(checkPromotion, HOST_GRACE_MS);
    }
  }

  function finishHostCreate() {
    reassertedForRef.current = null;
    setHoldBoth(false);
    const rejoining = rejoiningHostRef.current;
    if (!rejoining) {
      // A freshly created room starts empty. The host's personal queue is
      // never imported into the room; songs enter only when someone adds
      // them (the first one starts room playback). Reconnects of an
      // existing room keep the in-memory room queue instead.
      seqMapRef.current = { [myId]: 0 };
      nextSeqRef.current = 1;
      setQueueBoth([]);
      setCurrentKeyBoth(null);
    } else {
      if (seqMapRef.current[myId] === undefined) seqMapRef.current[myId] = 0;
      nextSeqRef.current = Math.max(nextSeqRef.current, 1,
        ...Object.values(seqMapRef.current).map((value) => value + 1));
      const state = adapterRef.current.getState();
      setCurrentKeyBoth(trackedBeatKey(queueRef.current, state.key, currentKeyRef.current));
    }
    setHostBoth(myId, myNameRef.current);
    setIsHostBoth(true);
    setPhaseBoth('inroom');
    setStatus('Room created — share the code with friends');
    refreshMembers();
  }

  /**
   * Keep asking the host for a snapshot until they answer. There is
   * deliberately no hard failure: a host who minimized the app (frozen
   * WebView timers, expired presence) looks exactly like a nonexistent
   * room for a few seconds, and declaring "no room found" then would
   * forget a perfectly good code. The connecting screen offers Cancel;
   * when the host foregrounds and rejoins, the next request syncs.
   */
  function startJoinRetry() {
    clearJoinTimers();
    requestSnapshot();
    joinRetryRef.current = setInterval(requestSnapshot, 700);
    joinTimeoutRef.current = setTimeout(() => {
      if (phaseRef.current !== 'connecting') return;
      setStatus('Waiting for the host — if they minimized the app, this connects when they return…');
    }, JOIN_TIMEOUT_MS);
  }

  /** Re-open the channel for the same code/role (dead socket after backgrounding). */
  function reopenSession() {
    const code = codeRef.current;
    if (!code || phaseRef.current === 'idle') return;
    lastReopenAtRef.current = Date.now();
    pendingReopenRef.current = false;
    if (phaseRef.current !== 'connecting') {
      pendingRoleRef.current = isHostRef.current ? 'host' : 'guest';
    }
    if (pendingRoleRef.current === 'host') rejoiningHostRef.current = true;
    openSession(code);
  }

  /**
   * Coming back to the foreground: nudge the socket, force an immediate
   * resync (buffered by the transport until the channel rejoins), and
   * reopen the channel if nothing re-subscribed within a few seconds —
   * whatever the last status label was. The old check only reopened for
   * CLOSED/CHANNEL_ERROR or a stale-beat guest, so a TIMED_OUT host (or a
   * channel whose subscribe() became a no-op) stayed dead forever.
   */
  function resyncNow() {
    if (phaseRef.current === 'idle') return;
    const at = Date.now();
    lastResyncAtRef.current = at;
    const resumeGen = ++resumeGenerationRef.current;
    sessionRef.current?.reconnect?.();
    if (pendingReopenRef.current) {
      pendingReopenRef.current = false;
      reopenSession();
      return;
    }
    if (isHostRef.current) {
      broadcastQueue(queueRef.current);
      sendBeat(true);
    } else if (phaseRef.current === 'inroom') {
      pingNow();
      requestSnapshot();
    }
    window.setTimeout(() => {
      if (phaseRef.current === 'idle' || resumeGenerationRef.current !== resumeGen) return;
      if (lastSubscribedAtRef.current >= at) return; // socket recovered on the same channel
      reopenSession();
    }, 3500);
  }

  function handleStatus(status: string) {
    lastChannelStatusRef.current = status;
    if (status === 'SUBSCRIBED') {
      lastSubscribedAtRef.current = Date.now();
      reopenAttemptsRef.current = 0;
      pendingReopenRef.current = false;
      sessionRef.current?.track({ id: myId, name: myNameRef.current });
      if (!subscribedOnceRef.current) {
        subscribedOnceRef.current = true;
        if (pendingRoleRef.current === 'host') {
          finishHostCreate();
          if (rejoiningHostRef.current) {
            rejoiningHostRef.current = false;
            setStatus('Listening together');
          }
        } else if (pendingRoleRef.current === 'guest') {
          startJoinRetry();
        }
      } else if (phaseRef.current === 'inroom') {
        // Reconnected after a network drop: re-sync from the host.
        if (isHostRef.current) {
          broadcastQueue(queueRef.current);
          sendBeat(true);
        } else {
          requestSnapshot();
          pingNow();
        }
      } else if (phaseRef.current === 'connecting' && pendingRoleRef.current === 'guest') {
        // Same channel re-subscribed while a join/rejoin is still waiting
        // for its first snapshot: make sure the retry loop is running.
        if (!joinRetryRef.current) startJoinRetry();
      }
      return;
    }
    if ((status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') && phaseRef.current !== 'idle') {
      // The server closed/errored the channel (heartbeat starved while
      // backgrounded): it will not rejoin by itself. Back off and reopen
      // the same room/role instead of silently leaving it.
      setStatus('Reconnecting…');
      scheduleReopen();
    }
  }

  function openSession(roomCode: string) {
    const generation = ++sessionGenerationRef.current;
    const previous = sessionRef.current;
    sessionRef.current = null;
    subscribedOnceRef.current = false;
    presenceRef.current = [];
    // Await the old channel's teardown before creating the new one on the
    // same topic — supabase-js would otherwise hand back the dying channel
    // and subscribe() on it is a no-op (see RoomSession.close).
    void (async () => {
      if (previous) await previous.close().catch(() => {});
      if (generation !== sessionGenerationRef.current || phaseRef.current === 'idle') return;
      sessionRef.current = openRoomChannel(roomCode, myId, {
        onMessage: handleMessage,
        onPresence: handlePresence,
        onStatus: handleStatus,
      });
    })();
  }

  function createRoom(nameRaw: string): boolean {
    if (phaseRef.current !== 'idle') return false;
    const clean = cleanDisplayName(nameRaw, `Guest-${myId.slice(0, 4).toUpperCase()}`);
    myNameRef.current = clean;
    setMyName(clean);
    const roomCode = generateRoomCode();
    setCodeBoth(roomCode);
    setError('');
    setStatus('Creating room…');
    pendingRoleRef.current = 'host';
    setPhaseBoth('connecting');
    openSession(roomCode);
    return true;
  }

  function joinRoom(codeRaw: string, nameRaw: string): boolean {
    if (phaseRef.current !== 'idle') return false;
    const roomCode = normalizeRoomCode(codeRaw);
    if (!isValidRoomCode(roomCode)) {
      setError('Enter the 6-character room code exactly as shown.');
      return false;
    }
    const clean = cleanDisplayName(nameRaw, `Guest-${myId.slice(0, 4).toUpperCase()}`);
    myNameRef.current = clean;
    setMyName(clean);
    setCodeBoth(roomCode);
    setError('');
    setStatus('Joining room…');
    pendingRoleRef.current = 'guest';
    setPhaseBoth('connecting');
    openSession(roomCode);
    return true;
  }

  function addSongs(videos: Video[], options: AddSongsOptions = {}): boolean {
    if (phaseRef.current !== 'inroom') return false;
    const clean = videos.filter((video) => video && typeof video.id === 'string');
    if (!clean.length) return false;
    if (!isHostRef.current) {
      sessionRef.current?.send({ kind: 'add', from: myId, name: myNameRef.current, videos: clean });
      notice('Adding to the room queue…');
      return true;
    }
    const before = queueRef.current;
    const currentKeyNow = adapterRef.current.getState().key ?? currentKeyRef.current;
    const added = hostAppend(myId, myNameRef.current, clean);
    if (added <= 0) {
      notice(`You already have ${MAX_UPCOMING_PER_PERSON} songs waiting — wait for one to play.`);
      return false;
    }
    const next = queueRef.current;
    const jump = options.jumpWhenHost && next.length > before.length;
    const targetId = options.jumpToVideoId;
    const targetIndex = targetId
      ? next.findIndex((entry) => entry.video.id === targetId && entry.at >= (before[before.length - 1]?.at ?? 0))
      : before.length;
    if (jump && targetIndex >= 0 && targetIndex < next.length) {
      adapterRef.current.playQueueAt(next, targetIndex, 0, true);
      suppressUntilRef.current = Date.now() + 2500;
    }
    setCurrentKeyBoth(adapterRef.current.getState().key ?? currentKeyRef.current);
    sendBeat(true);
    notice(added < clean.length
      ? `Added ${added} song${added === 1 ? '' : 's'} — ${MAX_UPCOMING_PER_PERSON} waiting max`
      : 'Added to the room queue');
    return true;
  }

  function removeSong(key: string) {
    if (phaseRef.current !== 'inroom') return;
    if (!isHostRef.current) {
      sessionRef.current?.send({ kind: 'remove', from: myId, key });
      return;
    }
    const queueNow = queueRef.current;
    const index = queueNow.findIndex((entry) => entry.key === key);
    if (index < 0) return;
    const currentIdx = currentIndexOf(queueNow, adapterRef.current.getState().key ?? currentKeyRef.current);
    if (currentIdx >= 0 && index <= currentIdx) {
      notice('The current song cannot be removed.');
      return;
    }
    const next = queueNow.filter((entry) => entry.key !== key);
    setQueueBoth(next);
    adapterRef.current.applyQueue(next);
    broadcastQueue(next);
    sendBeat(true);
    notice('Removed from the room queue');
  }

  function replaceQueue(videos: Video[]) {
    if (!isHostRef.current || phaseRef.current !== 'inroom') return;
    const next: RoomEntry[] = videos.filter((video) => video && typeof video.id === 'string').slice(0, MAX_ROOM_QUEUE).map((video) => ({
      key: uuid(), video, byId: myId, byName: myNameRef.current, at: Date.now(),
    }));
    setQueueBoth(next);
    adapterRef.current.applyQueue(next);
    broadcastQueue(next);
    if (next.length) {
      adapterRef.current.playQueueAt(next, 0, 0, true);
      suppressUntilRef.current = Date.now() + 2500;
    }
    sendBeat(true);
    notice('Room queue replaced');
  }

  function leaveRoom(endForAll = false) {
    if (isHostRef.current && endForAll) {
      sessionRef.current?.send({ kind: 'closed', hostId: myId });
      // Give the broadcast a moment to flush before the channel closes,
      // otherwise guests fall back to host-promotion instead of ending.
      window.setTimeout(() => cleanupSession(), 350);
      return;
    }
    cleanupSession();
  }

  // Host heartbeat: guests extrapolate position between beats.
  useEffect(() => {
    if (phase !== 'inroom' || !isHost) return;
    sendBeat(true);
    const timer = setInterval(() => sendBeat(true), HOST_BEAT_MS);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, isHost]);

  // Guest clock sync + correction loop.
  useEffect(() => {
    if (phase !== 'inroom' || isHost) return;
    pingNow();
    const pingTimer = setInterval(pingNow, PING_MS);
    const tick = () => {
      const beat = beatRef.current;
      if (!beat) return;
      const now = Date.now();
      if (now - lastBeatReceivedRef.current > 6000) {
        if (!personalHoldRef.current) setStatus('Reconnecting to the host…');
        if (now - lastSnapshotRequestRef.current > 5000) requestSnapshot();
      }
      const state = adapterRef.current.getState();
      // Playback started outside the UI (media keys/notification) while held:
      // that is a resume intent — rejoin at the host position, not this one.
      // The grace window avoids mistaking our own just-sent pause as a resume.
      if (personalHoldRef.current && state.playing && now - holdSinceRef.current > 1500) {
        resumeFromHold();
        prevBeatPlayingRef.current = beat.playing;
        return;
      }
      const expected = expectedPosition(beat, now + clockOffsetRef.current);
      const correction = decideCorrection({
        beat,
        expected,
        stateKey: state.key,
        stateTime: state.time,
        statePlaying: state.playing,
        loading: state.loading,
        queue: queueRef.current,
        suppressUntil: suppressUntilRef.current,
        now,
        offsetReady: clockReadyRef.current,
        personalHold: personalHoldRef.current,
      });
      const adapter = adapterRef.current;
      const hostWasPlaying = prevBeatPlayingRef.current;
      prevBeatPlayingRef.current = beat.playing;
      if (correction.kind === 'play') {
        if (hostWasPlaying === false) {
          // The host just resumed: follow immediately.
          playMismatchRef.current = 0;
          adapter.play();
          suppressUntilRef.current = now + 1200;
        } else {
          // Host was already playing but this device is paused: a local pause
          // via media keys/notification. Confirm on a second tick so a
          // transient same-track pause cannot enter hold, then hold locally
          // instead of fighting the user's pause.
          playMismatchRef.current += 1;
          if (playMismatchRef.current >= 2) {
            playMismatchRef.current = 0;
            enterPersonalHold();
          }
        }
        return;
      }
      playMismatchRef.current = 0;
      if (correction.kind === 'playqueue') {
        adapter.playQueueAt(queueRef.current, correction.index, correction.positionSec, beat.playing);
        suppressUntilRef.current = now + 2500;
      } else if (correction.kind === 'seek') {
        adapter.seek(correction.positionSec);
        suppressUntilRef.current = now + 2000;
      } else if (correction.kind === 'pause') {
        adapter.pause();
        suppressUntilRef.current = now + 1200;
      }
    };
    const timer = setInterval(tick, CORRECT_TICK_MS);
    return () => {
      clearInterval(timer);
      clearInterval(pingTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, isHost]);

  // Persist an in-room session so a background process kill (Android) can
  // rejoin on next launch instead of silently leaving the room.
  useEffect(() => {
    if (phase === 'inroom') {
      persistSession();
    } else if (phase === 'idle' && sessionCheckedRef.current) {
      // Guarded: on first mount the restore effect below must read the
      // persisted session before this effect may clear it.
      write(ROOM_SESSION_KEY, null);
    }
  }, [phase, code, queue, currentKey, isHost, myName, personalHold, myId]);

  // While connecting/in a room on Android, hold a lightweight foreground
  // service so minimizing the app does not freeze/kill the WebView process
  // (and with it the realtime socket) mid-room.
  useEffect(() => {
    nativeSetRoomKeepAlive(phase !== 'idle', code);
  }, [phase, code]);

  // Transport watchdog: catches channels that died quietly (no status
  // callback, no beats) without waiting for the next foreground event.
  useEffect(() => {
    if (phase === 'idle') return;
    const timer = setInterval(() => {
      if (document.hidden || phaseRef.current === 'idle') return;
      const now = Date.now();
      if (now - lastReopenAtRef.current < 8000) return;
      if (needsChannelReopen({
        status: lastChannelStatusRef.current,
        phase: phaseRef.current,
        isHost: isHostRef.current,
        now,
        lastSubscribedAt: lastSubscribedAtRef.current,
        lastBeatAt: lastBeatReceivedRef.current,
      })) {
        setStatus('Reconnecting…');
        reopenSession();
      }
    }, 5000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);

  // Relaunch after process death: rejoin as a guest under the same member id.
  // If this device was the host and nobody else claimed the room meanwhile,
  // the normal promotion path hands hosting back; if a successor already
  // claimed it, we simply resync as a guest.
  useEffect(() => {
    if (phaseRef.current !== 'idle') return;
    const saved = read<PersistedRoom | null>(ROOM_SESSION_KEY, null);
    sessionCheckedRef.current = true;
    if (!saved?.code || !isValidRoomCode(saved.code)) return;
    myNameRef.current = cleanDisplayName(saved.name, 'Guest');
    setMyName(myNameRef.current);
    setCodeBoth(saved.code);
    seqMapRef.current = saved.seq ?? {};
    nextSeqRef.current = Math.max(1, saved.nextSeq ?? 1,
      ...Object.values(seqMapRef.current).map((value) => value + 1));
    setQueueBoth(Array.isArray(saved.queue) ? saved.queue : []);
    setCurrentKeyBoth(saved.currentKey ?? null);
    if (saved.hold) setHoldBoth(true);
    pendingRoleRef.current = 'guest';
    setError('');
    setStatus('Rejoining room…');
    setPhaseBoth('connecting');
    openSession(saved.code);
    if (saved.isHost) {
      // Sole-host resurrection: if this device was hosting and nobody else is
      // in the room, no snapshot will ever arrive (there is no other host).
      // Re-claim hosting with the restored queue. Poll instead of a one-shot
      // timer: presence sync may not have landed by any fixed deadline, and
      // missing it used to leave the restored host stuck outside the room.
      if (resurrectionTimerRef.current) clearInterval(resurrectionTimerRef.current);
      resurrectionTimerRef.current = setInterval(() => {
        if (phaseRef.current !== 'connecting') {
          if (resurrectionTimerRef.current) clearInterval(resurrectionTimerRef.current);
          resurrectionTimerRef.current = null;
          return;
        }
        if (presenceRef.current.length !== 1 || presenceRef.current[0]?.id !== myId) return;
        if (resurrectionTimerRef.current) clearInterval(resurrectionTimerRef.current);
        resurrectionTimerRef.current = null;
        clearJoinTimers();
        setPhaseBoth('inroom');
        claimHost();
        setStatus('Listening together');
      }, 1000);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Backgrounding (minimize/home): snapshot the session for process-death
  // recovery. Foreground again (home-screen return / tab visible / network
  // back): force a resync now instead of waiting for heartbeat timeouts to
  // notice a dead socket — a minimized app must come back *in* the room,
  // reconnecting if needed, never silently out of it.
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        persistSession();
      } else {
        resyncNow();
      }
    };
    const onVisible = () => { if (!document.hidden) resyncNow(); };
    const onOnline = () => resyncNow();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('spotitube-resume', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('spotitube-resume', onVisible);
      window.removeEventListener('online', onOnline);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => () => {
    clearJoinTimers();
    cancelPromotion();
    if (reopenTimerRef.current) clearTimeout(reopenTimerRef.current);
    if (resurrectionTimerRef.current) clearInterval(resurrectionTimerRef.current);
    sessionGenerationRef.current++;
    void sessionRef.current?.close().catch(() => {});
    nativeSetRoomKeepAlive(false, '');
  }, []);

  return {
    phase,
    inRoom: phase === 'inroom',
    connecting: phase === 'connecting',
    code,
    isHost,
    hostId,
    hostName,
    myId,
    myName,
    members,
    queue,
    currentKey,
    personalHold,
    status,
    error,
    myUpcoming: slotsUsed(queue, myId, currentKey),
    createRoom,
    joinRoom,
    leaveRoom,
    endRoom: () => leaveRoom(true),
    addSongs,
    removeSong,
    replaceQueue,
    togglePersonalPause,
    enterPersonalHold,
    resumeFromHold,
    notifyTransport: () => sendBeat(false),
    clearError: () => setError(''),
  };
}

export type Room = ReturnType<typeof useRoom>;
