-- Synchronize playback preferences (adaptive buffering etc.) across devices.
-- Device-local state (file paths, folder permissions, cache contents, storage
-- stats) intentionally stays off the server.
alter table public.spotitube_state
  add column if not exists playback_prefs jsonb;
