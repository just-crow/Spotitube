create table public.spotitube_errors (
  id uuid primary key,
  received_at timestamptz not null default now(),
  occurred_ms bigint not null check (occurred_ms >= 0),
  app_version integer not null check (app_version > 0),
  android_api smallint not null check (android_api between 1 and 999),
  error_code integer not null,
  http_status smallint check (http_status between 100 and 599),
  stage text not null check (stage in ('resolve', 'http', 'playback')),
  connection text not null check (connection in ('offline', 'cellular', 'other')),
  stream_age_ms integer check (stream_age_ms between 0 and 18000000),
  retries smallint not null check (retries between 0 and 5),
  outcome text not null check (outcome in ('recovered', 'failed', 'cancelled'))
);

create index spotitube_errors_received_at_idx on public.spotitube_errors (received_at);
alter table public.spotitube_errors enable row level security;

revoke all on public.spotitube_errors from public, anon, authenticated, service_role;
grant select on public.spotitube_errors to service_role;
grant insert (id, occurred_ms, app_version, android_api, error_code, http_status, stage,
  connection, stream_age_ms, retries, outcome) on public.spotitube_errors to authenticated;
create policy "Signed-in clients submit diagnostic reports"
  on public.spotitube_errors for insert to authenticated with check (true);

create extension if not exists pg_cron;
select cron.schedule('spotitube-prune-errors', '17 * * * *',
  $$delete from public.spotitube_errors where received_at < now() - interval '30 days'$$);
