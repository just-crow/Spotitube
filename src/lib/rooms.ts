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
  close: () => void;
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

  void channel.subscribe((status) => callbacks.onStatus(status));

  return {
    send(message) {
      void channel.send({ type: 'broadcast', event: 'room', payload: message }).catch(() => {});
    },
    track(member) {
      void channel.track(member).catch(() => {});
    },
    close() {
      void supabase.removeChannel(channel).catch(() => {});
    },
    reconnect() {
      try { void (supabase.realtime as { reconnect?: () => unknown }).reconnect?.(); }
      catch { /* the reopen path in useRoom covers a dead socket */ }
    },
  };
}
