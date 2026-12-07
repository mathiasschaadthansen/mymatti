-- Mymatti gemmer hele husstandens data som ét JSON-dokument.
create table if not exists public.mymatti_state (
  id text primary key,
  data jsonb not null,
  updated_at timestamptz not null default now()
);

-- Ingen policies og ingen rettigheder til anon/authenticated:
-- kun appens server (service_role-nøglen) kan læse og skrive.
alter table public.mymatti_state enable row level security;
revoke all on public.mymatti_state from anon, authenticated;

-- Push-notifikationer (VAPID-nøgler og cron-token) og det timelige job: se supabase/migrations/20261207120000_push.sql.
create table if not exists public.mymatti_config (
  key text primary key,
  value jsonb not null
);
alter table public.mymatti_config enable row level security;
revoke all on public.mymatti_config from anon, authenticated;
