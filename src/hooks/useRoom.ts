import { useEffect, useRef, useState } from 'react';
import { uuid } from '../lib/format';
import { openRoomChannel, type RoomMessage, type RoomSession, type PresenceMember } from '../lib/rooms';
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
  nextHostId,
  normalizeRoomCode,
  slotsUsed,
  type Beat,
  type ClockSample,
  type RoomEntry,
  type RoomMemberInfo,
} from '../lib/room-logic';
import type { Entry, Video } from '../types';

export type RoomPlaybackState = {
  key: string | null;
  time: number;
  playing: boolean;
  loading: boolean;
  duration?: number;
};

/** Playback surface the room engine drives; App adapts its native/web players to this. */
export type RoomAdapter = {
  getQueue: () => Entry[];
  getState: () => RoomPlaybackState;
  playQueueAt: (entries: RoomEntry[], index: number, positionSec: number, autoplay: boolean) => void;
  applyQueue: (entries: RoomEntry[]) => void;
  seek: (seconds: number) => void;
  play: () => void;
  pause: () => void;
};

export type AddSongsOptions = { jumpWhenHost?: boolean; jumpToVideoId?: string };

type Phase = 'idle' | 'connecting' | 'inroom';

const HOST_GRACE_MS = 2500;
const HOST_BEAT_MS = 2000;
const CORRECT_TICK_MS = 1000;
const PING_MS = 20000;
const JOIN_TIMEOUT_MS = 4000;

export function useRoom(adapter: RoomAdapter, onNotice?: (message: string) => void) {
  const myIdRef = useRef(uuid());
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
  const joinRetryRef = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const joinTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const promotionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const setPhaseBoth = (next: Phase) => { phaseRef.current = next; setPhase(next); };
  const setIsHostBoth = (next: boolean) => { isHostRef.current = next; setIsHost(next); };
  const setHostBoth = (id: string | null, name: string) => {
    hostIdRef.current = id; hostNameRef.current = name; setHostId(id); setHostName(name);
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
      key: state.key ?? currentKeyRef.current,
      pos: state.time || 0,
      playing: state.playing,
      hostNow: Date.now(),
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

  function cleanupSession(message?: string) {
    clearJoinTimers();
    cancelPromotion();
    sessionRef.current?.close();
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
    setMembers([]);
    setIsHostBoth(false);
    setHostBoth(null, '');
    setCode('');
    setPhaseBoth('idle');
    setStatus('');
    if (message) notice(message);
  }

  function claimHost() {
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
    const next = [...queueRef.current, ...fresh];
    setQueueBoth(next);
    adapter.applyQueue(next);
    broadcastQueue(next);
    if (!adapter.getState().key && next.length) {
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
        if (message.to !== myId || isHostRef.current) return;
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
        if (isHostRef.current) return;
        if (hostIdRef.current && message.hostId !== hostIdRef.current && message.hostId !== pendingHostRef.current) return;
        if (!hostIdRef.current) setHostBoth(message.hostId, hostName || 'Host');
        setQueueBoth(message.queue);
        adapterRef.current.applyQueue(message.queue);
        return;
      }
      case 'beat': {
        if (isHostRef.current) return;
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
        if (isHostRef.current || message.from === myId) return;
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
    seqMapRef.current = { [myId]: 0 };
    nextSeqRef.current = 1;
    const initial: RoomEntry[] = adapterRef.current.getQueue().slice(0, MAX_ROOM_QUEUE).map((entry) => ({
      key: entry.key,
      video: entry.video,
      byId: myId,
      byName: myNameRef.current,
      at: Date.now(),
    }));
    setQueueBoth(initial);
    const state = adapterRef.current.getState();
    setCurrentKeyBoth(state.key ?? initial[0]?.key ?? null);
    setHostBoth(myId, myNameRef.current);
    setIsHostBoth(true);
    setPhaseBoth('inroom');
    setStatus('Room created — share the code with friends');
    refreshMembers();
  }

  function failJoin() {
    clearJoinTimers();
    if (phaseRef.current !== 'connecting') return;
    cleanupSession();
    setError('No room found for that code. Check the code and that the host still has the room open.');
  }

  function startJoinRetry() {
    requestSnapshot();
    joinRetryRef.current = setInterval(requestSnapshot, 700);
    joinTimeoutRef.current = setTimeout(failJoin, JOIN_TIMEOUT_MS);
  }

  function handleStatus(status: string) {
    if (status === 'SUBSCRIBED') {
      sessionRef.current?.track({ id: myId, name: myNameRef.current });
      if (!subscribedOnceRef.current) {
        subscribedOnceRef.current = true;
        if (pendingRoleRef.current === 'host') finishHostCreate();
        else if (pendingRoleRef.current === 'guest') startJoinRetry();
      } else if (phaseRef.current === 'inroom') {
        // Reconnected after a network drop: re-sync from the host.
        if (isHostRef.current) {
          broadcastQueue(queueRef.current);
          sendBeat(true);
        } else {
          requestSnapshot();
          pingNow();
        }
      }
      return;
    }
    if ((status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') && phaseRef.current !== 'idle') {
      setStatus('Reconnecting…');
    }
  }

  function openSession(roomCode: string) {
    sessionRef.current?.close();
    subscribedOnceRef.current = false;
    presenceRef.current = [];
    sessionRef.current = openRoomChannel(roomCode, myId, {
      onMessage: handleMessage,
      onPresence: handlePresence,
      onStatus: handleStatus,
    });
  }

  function createRoom(nameRaw: string): boolean {
    if (phaseRef.current !== 'idle') return false;
    const clean = cleanDisplayName(nameRaw, `Guest-${myId.slice(0, 4).toUpperCase()}`);
    myNameRef.current = clean;
    setMyName(clean);
    const roomCode = generateRoomCode();
    setCode(roomCode);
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
    setCode(roomCode);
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
        setStatus('Reconnecting to the host…');
        if (now - lastSnapshotRequestRef.current > 5000) requestSnapshot();
      }
      const state = adapterRef.current.getState();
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
      });
      const adapter = adapterRef.current;
      if (correction.kind === 'playqueue') {
        adapter.playQueueAt(queueRef.current, correction.index, correction.positionSec, beat.playing);
        suppressUntilRef.current = now + 2500;
      } else if (correction.kind === 'seek') {
        adapter.seek(correction.positionSec);
        suppressUntilRef.current = now + 2000;
      } else if (correction.kind === 'play') {
        adapter.play();
        suppressUntilRef.current = now + 1200;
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

  useEffect(() => () => {
    clearJoinTimers();
    cancelPromotion();
    sessionRef.current?.close();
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
    notifyTransport: () => sendBeat(false),
    clearError: () => setError(''),
  };
}

export type Room = ReturnType<typeof useRoom>;
