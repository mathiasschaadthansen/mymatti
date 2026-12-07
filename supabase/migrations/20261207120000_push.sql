-- Push-notifikationer: opsætningstabel, cron-token og et cron-job, der hver time kalder funktionen.

-- 1) Opsætning, som kun serveren kender (VAPID-nøgler og cron-token).
--    Ingen policies og ingen rettigheder til anon/authenticated: kun service_role (funktionen) og postgres (cron-jobbet).
create table if not exists public.mymatti_config (
  key text primary key,
  value jsonb not null
);
alter table public.mymatti_config enable row level security;
revoke all on public.mymatti_config from anon, authenticated;

-- 2) Cron-tokenet laves her i databasen, så det findes før jobbets første kørsel.
--    To UUID v4 uden bindestreger = 64 hex-tegn (244 tilfældige bit). Findes det allerede, bevares det.
--    VAPID-nøglerne laves af funktionen selv ved første kald (ES256-nøgler kan ikke laves i ren SQL).
insert into public.mymatti_config (key, value)
values ('cron_token', to_jsonb(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')))
on conflict (key) do nothing;

-- 3) Udvidelser til planlagte job og HTTP-kald fra databasen.
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;
grant usage on schema cron to postgres;

-- 4) Hver time 7 minutter over: kald funktionens cron-adresse.
--    Tokenet læses fra tabellen, når jobbet kører, så det aldrig står i jobbets tekst (cron.job).
--    cron.schedule med samme navn erstatter et eksisterende job, så migrationen kan køres igen.
select cron.schedule(
  'mymatti-push',
  '7 * * * *',
  $job$
  select net.http_post(
    url := 'https://dmwgqmdvvuognflntjdb.supabase.co/functions/v1/mymatti-mcp/cron',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cron-token', (select value #>> '{}' from public.mymatti_config where key = 'cron_token')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
  $job$
);
