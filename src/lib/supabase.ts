import { createClient, type Session } from '@supabase/supabase-js';
import type { Playlist, Video } from '../types';
import { read, write } from './storage';
import type { PlaybackSettings } from './playback/playback-settings';

/**
 * The publishable key is public by design (it identifies the project, not a
 * user). The secret key is for server-side scripts only and must never ship
 * in the app — vite.config.ts fails the build if one sneaks in.
 */
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || 'https://pziuggvgkpocmnyvcbzk.supabase.co';
const SUPABASE_PUBLISHABLE_KEY =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || 'sb_publishable_bbpQpmCcPD7YXl8goZdXJQ_D3TIQRx9';

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: true, storageKey: 'spotitube-auth' },
  realtime: {
    // Heartbeat from a dedicated worker instead of a page timer: Android
    // throttles/freezes timers in a hidden WebView when the app is
    // minimized, which starves the socket heartbeat and the server drops
    // the channel (presence expires — the room "does not exist" for anyone
    // trying to join). Worker timers are exempt from page throttling.
    worker: typeof Worker !== 'undefined',
  },
});

export type ResumePosition = {
  id: string;
  title: string;
  author_name: string;
  thumbnail_url: string;
  time: number;
  at: number;
};

export type SyncSnapshot = {
  likes: string[];
  history: string[];
  recent: Video[];
  playlists: Playlist[];
  resume: ResumePosition | null;
  /** Playback preferences only; device-local paths/cache stay local. */
  playbackPrefs?: PlaybackSettings | null;
  updatedAt: string;
};

const STAMP_KEY = 'spotitube-sync-updated';

export function localStamp(): string {
  return read<string>(STAMP_KEY, '');
}

export function rememberStamp(stamp: string): void {
  write(STAMP_KEY, stamp);
}

export async function currentSession(): Promise<Session | null> {
  const { data } = await supabase.auth.getSession();
  return data.session;
}

export async function signIn(email: string, password: string): Promise<string | null> {
  const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
  return error ? error.message : null;
}

export async function signUp(email: string, password: string): Promise<string | null> {
  const { error } = await supabase.auth.signUp({ email: email.trim(), password });
  return error ? error.message : null;
}

export async function signOut(): Promise<void> {
  await supabase.auth.signOut();
}

/** Sends the recovery email; the link lands back here with a recovery session. */
export async function sendPasswordReset(email: string): Promise<string | null> {
  const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
    redirectTo: `${location.origin}${location.pathname}`,
  });
  return error ? error.message : null;
}

export async function updatePassword(newPassword: string): Promise<string | null> {
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  return error ? error.message : null;
}

export async function pullState(userId: string): Promise<SyncSnapshot | null> {
  const base = 'likes,history,recent,playlists,resume,updated_at';
  let result = await supabase
    .from('spotitube_state')
    .select(base + ',playback_prefs')
    .eq('user_id', userId)
    .maybeSingle();
  if (result.error && /playback_prefs|column/i.test(result.error.message)) {
    // Database predates the playback_prefs migration: sync without it.
    result = await supabase.from('spotitube_state').select(base).eq('user_id', userId).maybeSingle();
  }
  const { data, error } = result;
  if (error) throw new Error(error.message);
  if (!data) return null;
  const row = data as unknown as Record<string, unknown>;
  return {
    likes: Array.isArray(row.likes) ? (row.likes as string[]) : [],
    history: Array.isArray(row.history) ? (row.history as string[]) : [],
    recent: Array.isArray(row.recent) ? (row.recent as Video[]) : [],
    playlists: Array.isArray(row.playlists) ? (row.playlists as Playlist[]) : [],
    resume: (row.resume as ResumePosition | null) ?? null,
    playbackPrefs: (row.playback_prefs as PlaybackSettings | null) ?? null,
    updatedAt: row.updated_at as string,
  };
}

export async function pushState(userId: string, snapshot: Omit<SyncSnapshot, 'updatedAt'>): Promise<string> {
  const updatedAt = new Date().toISOString();
  const base = {
    user_id: userId,
    likes: snapshot.likes,
    history: snapshot.history,
    recent: snapshot.recent,
    playlists: snapshot.playlists,
    resume: snapshot.resume,
    updated_at: updatedAt,
  };
  let { error } = await supabase.from('spotitube_state').upsert({ ...base, playback_prefs: snapshot.playbackPrefs ?? null });
  if (error && /playback_prefs|column/i.test(error.message)) {
    ({ error } = await supabase.from('spotitube_state').upsert(base));
  }
  if (error) throw new Error(error.message);
  return updatedAt;
}
