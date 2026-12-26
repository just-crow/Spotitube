-- One replaceable aggregate per installation. Only its owner may read or write it.
create table if not exists public.spotitube_taste (
  user_id uuid not null references auth.users(id) on delete cascade,
  device text not null check(length(device) between 8 and 64),
  profile jsonb not null check(jsonb_typeof(profile)='object' and octet_length(profile::text) <= 2000000),
  updated_at timestamptz not null default now(),
  primary key (user_id,device)
);
alter table public.spotitube_taste enable row level security;
revoke all on public.spotitube_taste from anon, public;
grant select,insert,update,delete on public.spotitube_taste to authenticated;
drop policy if exists taste_owner on public.spotitube_taste;
create policy taste_owner on public.spotitube_taste for all to authenticated
using ((select auth.uid())=user_id) with check ((select auth.uid())=user_id);
