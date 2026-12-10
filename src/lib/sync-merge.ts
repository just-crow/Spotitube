import type { Playlist, Video } from '../types';
import { withPlaylistIds } from './storage';
import type { ResumePosition } from './supabase';

/**
 * Merge two devices' library snapshots instead of last-write-wins.
 *
 * The old sync overwrote the whole library with whichever side had the newer
 * row timestamp, so edits made on device B while device A was offline were
 * lost when A synced. Merging is union-based:
 * - likes/history/recent: union, local order first (local is the device in
 *   hand), remote-only items appended. Trade-off: an unlike/delete made on
 *   one device while the other was offline can resurrect from the other
 *   side — accepted, since silently losing additions is worse.
 * - playlists: matched by id. Same id on both sides unions the track lists
 *   (local order first); name/source follow the newer `updatedAt`.
 * - resume position: whichever device listened most recently.
 */

export type SyncPart = {
  likes: string[];
  history: string[];
  recent: Video[];
  playlists: Playlist[];
  resume: ResumePosition | null;
};

function unionStrings(local: readonly string[], remote: readonly string[], cap: number): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of [...local, ...remote]) {
    if (typeof id !== 'string' || !id || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
    if (result.length >= cap) break;
  }
  return result;
}

function unionRecent(local: readonly Video[], remote: readonly Video[], cap = 20): Video[] {
  const seen = new Set<string>();
  const result: Video[] = [];
  for (const video of [...local, ...remote]) {
    if (!video || typeof video.id !== 'string' || !video.id || seen.has(video.id)) continue;
    seen.add(video.id);
    result.push(video);
    if (result.length >= cap) break;
  }
  return result;
}

function playlistIds(playlist: Playlist): string[] {
  return Array.isArray(playlist.ids) ? playlist.ids.filter((id) => typeof id === 'string' && id) : [];
}

export function mergePlaylists(local: readonly Playlist[], remote: readonly Playlist[]): Playlist[] {
  const remoteById = new Map<string, Playlist>();
  for (const playlist of remote) {
    if (playlist && typeof playlist.id === 'string' && playlist.id) remoteById.set(playlist.id, playlist);
  }
  const merged: Playlist[] = [];
  const usedRemote = new Set<string>();
  for (const localPlaylist of local) {
    if (!localPlaylist || typeof localPlaylist.id !== 'string' || !localPlaylist.id) continue;
    const remotePlaylist = remoteById.get(localPlaylist.id);
    if (!remotePlaylist) {
      merged.push(localPlaylist);
      continue;
    }
    usedRemote.add(localPlaylist.id);
    const localIds = playlistIds(localPlaylist);
    const remoteIds = playlistIds(remotePlaylist);
    const union = [...localIds];
    for (const id of remoteIds) if (!union.includes(id)) union.push(id);
    const remoteNewer = (remotePlaylist.updatedAt ?? 0) > (localPlaylist.updatedAt ?? 0);
    const base = remoteNewer ? remotePlaylist : localPlaylist;
    const updatedAt = Math.max(localPlaylist.updatedAt ?? 0, remotePlaylist.updatedAt ?? 0);
    merged.push(withPlaylistIds(
      { ...base, ids: union, ...(updatedAt ? { updatedAt } : {}) },
      union,
    ));
  }
  for (const playlist of remote) {
    if (playlist && typeof playlist.id === 'string' && playlist.id && !usedRemote.has(playlist.id)
      && !merged.some((item) => item.id === playlist.id)) {
      merged.push(playlist);
    }
  }
  return merged;
}

export function mergeSyncState(local: SyncPart, remote: SyncPart): SyncPart {
  const resume = !local.resume ? remote.resume
    : !remote.resume ? local.resume
    : (remote.resume.at > local.resume.at ? remote.resume : local.resume);
  return {
    likes: unionStrings(local.likes, remote.likes, Number.MAX_SAFE_INTEGER),
    history: unionStrings(local.history, remote.history, 30),
    recent: unionRecent(local.recent, remote.recent),
    playlists: mergePlaylists(local.playlists, remote.playlists),
    resume,
  };
}
