-- 0008: admin panel support. Admins are rows in public.admins. Nothing is hardcoded in the app.
-- Admins see account metadata and counts only. Message and media content stay encrypted.

create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.admins enable row level security;
-- no policies: only the service role (edge function) reads or writes this table

create table if not exists public.admin_log (
  id bigint generated always as identity primary key,
  admin_id uuid references auth.users(id) on delete set null,
  action text not null,
  target text,
  created_at timestamptz not null default now()
);
alter table public.admin_log enable row level security;

create or replace function public.is_admin(uid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins a where a.user_id = uid);
$$;

-- Per-user counts for the admin table (counts only, no content)
create or replace function public.admin_user_stats()
returns table(user_id uuid, chats bigint, messages bigint)
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin(auth.uid()) then raise exception 'Admin nai'; end if;
  return query
    select p.id,
      (select count(*) from public.conversation_members m where m.user_id = p.id),
      (select count(*) from public.messages x where x.sender_id = p.id)
    from public.profiles p;
end $$;
grant execute on function public.admin_user_stats() to authenticated;

-- The first admin is granted by the owner with one SQL line (see the admin panel README):
-- insert into public.admins (user_id) select id from auth.users where email = '<username>@users.ermoto.app';
