import { supabase } from './supabase';
import type { Beat, RoomEntry } from './room-logic';
import type { Video } from '../types';

/**
 * Listen Together transport over Supabase Realtime. Rooms are ephemeral:
 * one broadcast channel per room code plus presence for the member list.
 * Nothing is written to the database and no account is required.
 */

export type RoomMessage =
  | { kind: 'snapshot-request'; from: string; name: string }
  | { kind: 'snapshot'; to: string; hostId: string; hostName: string; seq: Record<string, number>; queue: RoomEntry[]; beat: Beat }
  | { kind: 'queue'; hostId: string; queue: RoomEntry[] }
  | { kind: 'beat'; hostId: string; beat: Beat }
  | { kind: 'add'; from: string; name: string; videos: Video[] }
  | { kind: 'add-result'; to: string; ok: boolean; message: string }
  | { kind: 'remove'; from: string; key: string }
  | { kind: 'ping'; from: string; t0: number }
  | { kind: 'pong'; to: string; t0: number; hostNow: number }
  | { kind: 'host-claim'; from: string; name: string; seq: number }
  | { kind: 'closed'; hostId: string };

export type PresenceMember = { id: string; name: string };

export type RoomSession = {
  send: (message: RoomMessage) => void;
  track: (member: PresenceMember) => void;
  /** Fully tear the channel down. Must be awaited before opening a new
   * channel on the same topic: supabase-js returns the still-present old
   * channel for a duplicate topic, and subscribe() on a non-closed channel
   * is a no-op — reopening synchronously after close() silently replaces
   * the session with a dead channel. */
  close: () => Promise<void>;
  /** Nudge the underlying socket to reconnect (e.g. after backgrounding). */
  reconnect?: () => void;
};

type Callbacks = {
  onMessage: (message: RoomMessage) => void;
  onPresence: (members: PresenceMember[]) => void;
  onStatus: (status: string) => void;
};

export function openRoomChannel(code: string, memberId: string, callbacks: Callbacks): RoomSession {
  const channel = supabase.channel('room:' + code, {
    config: { presence: { key: memberId }, broadcast: { self: false } },
  });

  channel.on('broadcast', { event: 'room' }, ({ payload }: { payload: unknown }) => {
    if (payload && typeof payload === 'object' && typeof (payload as { kind?: unknown }).kind === 'string') {
      callbacks.onMessage(payload as RoomMessage);
    }
  });

  channel.on('presence', { event: 'sync' }, () => {
    const state = channel.presenceState() as Record<string, unknown>;
    const members: PresenceMember[] = [];
    const seen = new Set<string>();
    for (const [key, value] of Object.entries(state)) {
      const rows = Array.isArray(value) ? value : [value];
      for (const row of rows) {
        const record = (row && typeof row === 'object' ? row : {}) as Record<string, unknown>;
        const id = typeof record.id === 'string' ? record.id : key;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        members.push({ id, name: typeof record.name === 'string' && record.name ? record.name : 'Guest' });
      }
    }
    callbacks.onPresence(members);
  });

  // Messages sent before the channel finishes joining (exactly what happens
  // when resyncing right after foregrounding) would otherwise be dropped by
  // supabase-js. Buffer them and flush once subscribed; beats/queues are
  // repeated by the sender anyway, so a capped FIFO is plenty.
  let joined = false;
  const pending: RoomMessage[] = [];
  const flush = () => {
    while (joined && pending.length) {
      const message = pending.shift()!;
      void channel.send({ type: 'broadcast', event: 'room', payload: message }).catch(() => {});
    }
  };

  void channel.subscribe((status) => {
    joined = status === 'SUBSCRIBED';
    if (joined) flush();
    callbacks.onStatus(status);
  });

  return {
    send(message) {
      if (!joined) {
        if (pending.length >= 100) pending.shift();
        pending.push(message);
        return;
      }
      void channel.send({ type: 'broadcast', event: 'room', payload: message }).catch(() => {
        if (pending.length < 100) pending.push(message);
      });
    },
    track(member) {
      void channel.track(member).catch(() => {});
    },
    async close() {
      joined = false;
      pending.length = 0;
      try {
        // Short leave timeout: on a dead socket the default 10s unsubscribe
        // would stall reopening for no benefit — the socket is gone anyway.
        await channel.unsubscribe(2000);
      } catch { /* socket already gone */ }
      try {
        await Promise.race([
          supabase.removeChannel(channel),
          new Promise((resolve) => setTimeout(resolve, 3000)),
        ]);
      } catch { /* already removed */ }
      try {
        // Ensure the topic is released even if leave timed out, so the next
        // supabase.channel() call creates a fresh channel (see close() docs).
        (channel as unknown as { teardown?: () => void }).teardown?.();
      } catch { /* nothing left to release */ }
    },
    reconnect() {
      try {
        const realtime = supabase.realtime as unknown as {
          isConnected?: () => boolean;
          connect?: () => unknown;
          reconnect?: () => unknown;
        };
        if (realtime.isConnected?.()) void realtime.reconnect?.();
        else void realtime.connect?.();
      } catch { /* the reopen path in useRoom covers a dead socket */ }
    },
  };
}
