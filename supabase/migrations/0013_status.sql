-- 0013: Status (24h). Body is ciphertext sealed with a random per-status key.
-- That key is wrapped (ECDH) once per viewer in status_grants, so only chosen viewers can open it.
create table if not exists public.statuses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (left(body, 3) in ('e1:', 'e2:') and char_length(body) <= 20000),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '24 hours')
);
create table if not exists public.status_grants (
  status_id uuid not null references public.statuses(id) on delete cascade,
  viewer_id uuid not null references auth.users(id) on delete cascade,
  wrap text not null check (char_length(wrap) <= 2000),
  primary key (status_id, viewer_id)
);
alter table public.statuses enable row level security;
alter table public.status_grants enable row level security;

-- Helpers run as definer so policies do not recurse into each other
create or replace function public.status_owner(sid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.statuses s where s.id = sid and s.user_id = auth.uid());
$$;
create or replace function public.status_viewable(sid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.statuses s
    join public.status_grants g on g.status_id = s.id
    where s.id = sid and g.viewer_id = auth.uid() and s.expires_at > now());
$$;

drop policy if exists "status read" on public.statuses;
create policy "status read" on public.statuses for select to authenticated
  using (user_id = auth.uid() or public.status_viewable(id));
drop policy if exists "status insert" on public.statuses;
create policy "status insert" on public.statuses for insert to authenticated
  with check (user_id = auth.uid());
drop policy if exists "status delete" on public.statuses;
create policy "status delete" on public.statuses for delete to authenticated
  using (user_id = auth.uid());

drop policy if exists "grant read" on public.status_grants;
create policy "grant read" on public.status_grants for select to authenticated
  using (viewer_id = auth.uid() or public.status_owner(status_id));
drop policy if exists "grant insert" on public.status_grants;
create policy "grant insert" on public.status_grants for insert to authenticated
  with check (public.status_owner(status_id));

grant execute on function public.status_owner(uuid) to authenticated;
grant execute on function public.status_viewable(uuid) to authenticated;
