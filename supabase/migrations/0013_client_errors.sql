-- 0013: crash reports from the app. Anyone (even signed-out) can insert one row; nobody can read them
-- through the public key. Admin tools read with the service role.
create table if not exists public.client_errors (
  id bigserial primary key,
  user_id uuid,
  build int,
  message text not null check (char_length(message) <= 500),
  stack text check (char_length(stack) <= 4000),
  url text check (char_length(url) <= 200),
  ua text check (char_length(ua) <= 300),
  created_at timestamptz not null default now()
);
create index if not exists client_errors_created_idx on public.client_errors (created_at desc);
alter table public.client_errors enable row level security;
drop policy if exists "report an error" on public.client_errors;
create policy "report an error" on public.client_errors for insert to anon, authenticated with check (true);
