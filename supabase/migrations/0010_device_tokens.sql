-- Native (Android/FCM) push tokens. One row per installed app instance.
create table if not exists public.device_tokens (
  token text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  platform text not null default 'android',
  created_at timestamptz not null default now()
);
create index if not exists device_tokens_user on public.device_tokens(user_id);
alter table public.device_tokens enable row level security;
drop policy if exists "device tokens own" on public.device_tokens;
create policy "device tokens own" on public.device_tokens for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
