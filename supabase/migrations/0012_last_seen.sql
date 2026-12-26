-- 0012: "last seen" time per user. Each signed-in app reports it about once a minute (only while visible).
alter table public.profiles add column if not exists last_seen timestamptz;

create or replace function public.touch_last_seen()
returns void language sql security definer set search_path = public as $$
  update public.profiles set last_seen = now() where id = auth.uid();
$$;

revoke execute on function public.touch_last_seen() from public, anon;
grant execute on function public.touch_last_seen() to authenticated;
