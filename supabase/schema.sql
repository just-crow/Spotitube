-- Spotitube sync: one row per user holding their library as JSON.
-- Run once in the Supabase SQL editor (or with your DB connection string).

create table if not exists public.spotitube_state (
  user_id uuid primary key references auth.users (id) on delete cascade,
  likes jsonb not null default '[]'::jsonb,
  history jsonb not null default '[]'::jsonb,
  recent jsonb not null default '[]'::jsonb,
  playlists jsonb not null default '[]'::jsonb,
  resume jsonb,
  playback_prefs jsonb,
  updated_at timestamptz not null default now()
);

-- Databases created before playback-preference sync existed:
alter table public.spotitube_state
  add column if not exists playback_prefs jsonb;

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
-- generating them. Several timing variants coexist per lyrics text (keyed
-- by variant_id, a hash of the timings) so a later, better generation is
-- shared alongside the existing copy and can be recommended over it
-- instead of being dropped as a duplicate. Votes are per anonymous device
-- id and per variant; consistently positive copies are promoted by the
-- client-side rule (>= 3 votes, >= 80% positive).
create table if not exists public.spotitube_lyrics (
  video_id text not null,
  lyrics_key text not null,
  variant_id text not null default '',
  lines jsonb not null,
  uploader text not null,
  created_at timestamptz not null default now(),
  primary key (video_id, lyrics_key, variant_id)
);

create table if not exists public.spotitube_lyrics_votes (
  video_id text not null,
  lyrics_key text not null,
  variant_id text not null default '',
  voter text not null,
  vote smallint not null check (vote in (-1, 1)),
  updated_at timestamptz not null default now(),
  primary key (video_id, lyrics_key, variant_id, voter)
);

-- Migration for databases created before variants existed: backfill the
-- single legacy copy (and its votes) as its variant, then widen the keys.
alter table public.spotitube_lyrics
  add column if not exists variant_id text;
update public.spotitube_lyrics
  set variant_id = md5(lines::text)
  where variant_id is null or variant_id = '';
alter table public.spotitube_lyrics
  alter column variant_id set not null;
alter table public.spotitube_lyrics
  drop constraint if exists spotitube_lyrics_pkey;
alter table public.spotitube_lyrics
  add primary key (video_id, lyrics_key, variant_id);

alter table public.spotitube_lyrics_votes
  add column if not exists variant_id text;
update public.spotitube_lyrics_votes v
  set variant_id = l.variant_id
  from public.spotitube_lyrics l
  where v.video_id = l.video_id and v.lyrics_key = l.lyrics_key
    and (v.variant_id is null or v.variant_id = '');
update public.spotitube_lyrics_votes
  set variant_id = 'legacy'
  where variant_id is null or variant_id = '';
alter table public.spotitube_lyrics_votes
  alter column variant_id set not null;
alter table public.spotitube_lyrics_votes
  drop constraint if exists spotitube_lyrics_votes_pkey;
alter table public.spotitube_lyrics_votes
  add primary key (video_id, lyrics_key, variant_id, voter);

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
