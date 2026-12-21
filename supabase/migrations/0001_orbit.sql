-- Orbit: what is synced between your computers. Every row belongs to one user, and only that user can see it (RLS).
-- Run once in the Supabase SQL editor.

-- Apps, spaces, favorites and settings: one document per user (see src/shared/sync.ts).
create table if not exists public.orbit_state (
  user_id uuid primary key default auth.uid() references auth.users on delete cascade,
  doc jsonb not null,
  rev bigint not null default 1,
  updated_by uuid,
  updated_at timestamptz not null default now()
);

-- Browsing history, per app (the suggestions in the command bar).
create sequence if not exists public.orbit_history_seq;
grant usage on sequence public.orbit_history_seq to authenticated;
create table if not exists public.orbit_history (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  app_id text not null,
  url text not null,
  title text not null default '',
  at bigint not null,
  -- Goes up on every insert and update: computers read what changed after the last seq they saw, so visits
  -- sent late (from a computer that was offline) still arrive.
  seq bigint not null default nextval('public.orbit_history_seq'),
  primary key (user_id, app_id, url)
);
create index if not exists orbit_history_seq_idx on public.orbit_history (user_id, seq);

create or replace function public.orbit_history_bump() returns trigger language plpgsql as $$
begin
  new.seq := nextval('public.orbit_history_seq');
  return new;
end $$;
drop trigger if exists orbit_history_bump on public.orbit_history;
create trigger orbit_history_bump before update on public.orbit_history for each row execute function public.orbit_history_bump();

-- Your computers, where tabs can be sent.
-- The id is made per account on each computer (logging in with another account makes another device).
create table if not exists public.orbit_devices (
  id uuid primary key,
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  name text not null,
  platform text not null default '',
  last_seen timestamptz not null default now()
);

-- Tabs sent to one of your computers, waiting for it to pick them up.
create table if not exists public.orbit_sent_tabs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  from_device uuid,
  to_device uuid not null references public.orbit_devices on delete cascade,
  url text not null,
  title text,
  app_id text,
  created_at timestamptz not null default now()
);
create index if not exists orbit_sent_tabs_to on public.orbit_sent_tabs (to_device);

alter table public.orbit_state enable row level security;
alter table public.orbit_history enable row level security;
alter table public.orbit_devices enable row level security;
alter table public.orbit_sent_tabs enable row level security;

drop policy if exists "own rows" on public.orbit_state;
drop policy if exists "own rows" on public.orbit_history;
drop policy if exists "own rows" on public.orbit_devices;
drop policy if exists "own rows" on public.orbit_sent_tabs;
create policy "own rows" on public.orbit_state for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own rows" on public.orbit_history for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own rows" on public.orbit_devices for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
-- A tab may only be sent to one of your own computers.
create policy "own rows" on public.orbit_sent_tabs for all to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid() and exists (select 1 from public.orbit_devices d where d.id = to_device and d.user_id = auth.uid()));

-- Send history in batches: the later visit of a page wins, and each app keeps its latest 2000 pages.
create or replace function public.orbit_push_history(rows jsonb)
returns void
language sql
security invoker
set search_path = public
as $$
  insert into orbit_history (user_id, app_id, url, title, at)
  select auth.uid(), r->>'app_id', r->>'url', coalesce(r->>'title', ''), (r->>'at')::bigint
  from jsonb_array_elements(rows) r
  where auth.uid() is not null
  on conflict (user_id, app_id, url) do update
    set at = greatest(orbit_history.at, excluded.at),
        title = case when excluded.at >= orbit_history.at then excluded.title else orbit_history.title end;
  delete from orbit_history h
  using (
    select app_id, url, row_number() over (partition by app_id order by at desc) as n
    from orbit_history where user_id = auth.uid()
  ) ranked
  where h.user_id = auth.uid() and h.app_id = ranked.app_id and h.url = ranked.url and ranked.n > 2000;
$$;

-- Changes to these reach your other computers at once (Realtime keeps to the same RLS).
do $$
begin
  begin
    alter publication supabase_realtime add table public.orbit_state;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.orbit_sent_tabs;
  exception when duplicate_object then null;
  end;
end $$;
