-- Spotitube sync: one row per user holding their library as JSON.
-- Run once in the Supabase SQL editor (or with your DB connection string).

create table if not exists public.spotitube_state (
  user_id uuid primary key references auth.users (id) on delete cascade,
  likes jsonb not null default '[]'::jsonb,
  history jsonb not null default '[]'::jsonb,
  recent jsonb not null default '[]'::jsonb,
  playlists jsonb not null default '[]'::jsonb,
  resume jsonb,
  updated_at timestamptz not null default now()
);

alter table public.spotitube_state enable row level security;

drop policy if exists "spotitube_state read own" on public.spotitube_state;
create policy "spotitube_state read own"
  on public.spotitube_state for select
  using (auth.uid() = user_id);

drop policy if exists "spotitube_state insert own" on public.spotitube_state;
create policy "spotitube_state insert own"
  on public.spotitube_state for insert
  with check (auth.uid() = user_id);

drop policy if exists "spotitube_state update own" on public.spotitube_state;
create policy "spotitube_state update own"
  on public.spotitube_state for update
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Shared word-timed lyrics: generated timings a listener rated good are
-- published here so other listeners get word-synced lyrics without
-- generating them. Votes are per anonymous device id; consistently
-- positive copies are promoted by the client-side rule (>= 3 votes,
-- >= 80% positive) and shown to everyone by default.
create table if not exists public.spotitube_lyrics (
  video_id text not null,
  lyrics_key text not null,
  lines jsonb not null,
  uploader text not null,
  created_at timestamptz not null default now(),
  primary key (video_id, lyrics_key)
);

create table if not exists public.spotitube_lyrics_votes (
  video_id text not null,
  lyrics_key text not null,
  voter text not null,
  vote smallint not null check (vote in (-1, 1)),
  updated_at timestamptz not null default now(),
  primary key (video_id, lyrics_key, voter)
);

alter table public.spotitube_lyrics enable row level security;
alter table public.spotitube_lyrics_votes enable row level security;

drop policy if exists "spotitube_lyrics read all" on public.spotitube_lyrics;
create policy "spotitube_lyrics read all"
  on public.spotitube_lyrics for select
  using (true);

drop policy if exists "spotitube_lyrics insert all" on public.spotitube_lyrics;
create policy "spotitube_lyrics insert all"
  on public.spotitube_lyrics for insert
  with check (true);

drop policy if exists "spotitube_lyrics_votes read all" on public.spotitube_lyrics_votes;
create policy "spotitube_lyrics_votes read all"
  on public.spotitube_lyrics_votes for select
  using (true);

drop policy if exists "spotitube_lyrics_votes insert all" on public.spotitube_lyrics_votes;
create policy "spotitube_lyrics_votes insert all"
  on public.spotitube_lyrics_votes for insert
  with check (true);

drop policy if exists "spotitube_lyrics_votes update own" on public.spotitube_lyrics_votes;
create policy "spotitube_lyrics_votes update own"
  on public.spotitube_lyrics_votes for update
  using (true)
  with check (true);
