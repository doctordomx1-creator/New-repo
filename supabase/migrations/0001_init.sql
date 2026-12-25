-- ER Moto schema (Supabase / Postgres)
-- Tables: profiles, conversations, conversation_members, messages
-- Security: Row Level Security on every table. Chat access = membership.

-- ---------- tables ----------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique check (username ~ '^[a-z0-9_]{3,20}$'),
  display_name text not null check (char_length(display_name) between 1 and 40),
  bio text not null default '' check (char_length(bio) <= 160),
  avatar_url text,
  created_at timestamptz not null default now()
);

create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  type text not null check (type in ('direct', 'group')),
  name text check (name is null or char_length(name) between 1 and 50),
  direct_key text unique,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists public.conversation_members (
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  last_read_at timestamptz not null default to_timestamp(0),
  joined_at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);
create index if not exists idx_members_user on public.conversation_members(user_id);

create table if not exists public.messages (
  id bigint generated always as identity primary key,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null default 'text' check (kind in ('text', 'image', 'audio')),
  body text not null default '' check (char_length(body) <= 4000),
  attachment_path text,
  duration integer,
  deleted boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists idx_messages_conv on public.messages(conversation_id, id);

-- ---------- helpers ----------
create or replace function public.is_member(cid uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.conversation_members
    where conversation_id = cid and user_id = auth.uid()
  );
$$;

-- create profile automatically when a user signs up
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, username, display_name)
  values (
    new.id,
    lower(new.raw_user_meta_data->>'username'),
    coalesce(new.raw_user_meta_data->>'display_name', new.raw_user_meta_data->>'username')
  );
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- RLS ----------
alter table public.profiles enable row level security;
alter table public.conversations enable row level security;
alter table public.conversation_members enable row level security;
alter table public.messages enable row level security;

drop policy if exists "profiles readable" on public.profiles;
create policy "profiles readable" on public.profiles
  for select to authenticated using (true);

drop policy if exists "profiles update own" on public.profiles;
create policy "profiles update own" on public.profiles
  for update to authenticated using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists "conversations member read" on public.conversations;
create policy "conversations member read" on public.conversations
  for select to authenticated using (public.is_member(id));

drop policy if exists "members read" on public.conversation_members;
create policy "members read" on public.conversation_members
  for select to authenticated using (public.is_member(conversation_id));

drop policy if exists "members mark own read" on public.conversation_members;
create policy "members mark own read" on public.conversation_members
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "messages member read" on public.messages;
create policy "messages member read" on public.messages
  for select to authenticated using (public.is_member(conversation_id));

drop policy if exists "messages send as self" on public.messages;
create policy "messages send as self" on public.messages
  for insert to authenticated
  with check (sender_id = auth.uid() and public.is_member(conversation_id));

-- ---------- RPC: create conversations ----------
create or replace function public.create_direct_conversation(other uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  cid uuid;
  k text;
begin
  if me is null then raise exception 'Age login koro'; end if;
  if other is null or other = me then raise exception 'Valid user select koro'; end if;
  if not exists (select 1 from public.profiles where id = other) then
    raise exception 'User paoa jay ni';
  end if;

  k := least(me::text, other::text) || ':' || greatest(me::text, other::text);
  select id into cid from public.conversations where direct_key = k;
  if cid is null then
    insert into public.conversations (type, direct_key, created_by)
    values ('direct', k, me) returning id into cid;
    insert into public.conversation_members (conversation_id, user_id)
    values (cid, me), (cid, other);
  end if;
  return cid;
end $$;

create or replace function public.create_group_conversation(group_name text, member_ids uuid[])
returns uuid language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  cid uuid;
  members uuid[];
begin
  if me is null then raise exception 'Age login koro'; end if;
  if group_name is null or char_length(trim(group_name)) not between 1 and 50 then
    raise exception 'Group naam 1-50 character hote hobe';
  end if;

  select array_agg(distinct m) into members
  from unnest(array_append(coalesce(member_ids, '{}'), me)) as m
  where exists (select 1 from public.profiles p where p.id = m);

  if array_length(members, 1) < 2 then raise exception 'Antot 1 jon member select koro'; end if;
  if array_length(members, 1) > 50 then raise exception 'Ekta group e max 50 jon'; end if;

  insert into public.conversations (type, name, created_by)
  values ('group', trim(group_name), me) returning id into cid;
  insert into public.conversation_members (conversation_id, user_id)
  select cid, unnest(members);
  return cid;
end $$;

-- ---------- RPC: delete own message (keeps the row as "deleted") ----------
create or replace function public.delete_message(mid bigint)
returns text language plpgsql security definer set search_path = public as $$
declare
  p text;
begin
  select attachment_path into p from public.messages
  where id = mid and sender_id = auth.uid();
  if not found then raise exception 'Shudhu nijer message delete korte parba'; end if;

  update public.messages
  set deleted = true, body = '', attachment_path = null
  where id = mid;
  return p; -- caller removes the storage object
end $$;

-- ---------- RPC: conversation list with last message + unread ----------
create or replace function public.list_conversations()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(x order by x.updated_at desc), '[]'::jsonb)
  from (
    select
      c.id,
      c.type,
      c.name,
      (select max(m.created_at) from public.messages m where m.conversation_id = c.id) as last_at,
      greatest(
        coalesce((select max(m.created_at) from public.messages m where m.conversation_id = c.id), c.created_at),
        c.created_at
      ) as updated_at,
      (select jsonb_agg(jsonb_build_object(
          'id', p.id, 'username', p.username, 'displayName', p.display_name,
          'bio', p.bio, 'avatar', p.avatar_url, 'createdAt', p.created_at)
          order by p.display_name)
       from public.conversation_members cm2
       join public.profiles p on p.id = cm2.user_id
       where cm2.conversation_id = c.id) as members,
      (select jsonb_build_object(
          'id', msg.id,
          'conversationId', msg.conversation_id,
          'senderId', msg.sender_id,
          'senderName', sp.display_name,
          'senderAvatar', sp.avatar_url,
          'kind', msg.kind,
          'body', case when msg.deleted then null else msg.body end,
          'attachment', case when msg.deleted then null else msg.attachment_path end,
          'duration', msg.duration,
          'deleted', msg.deleted,
          'createdAt', msg.created_at)
       from public.messages msg
       join public.profiles sp on sp.id = msg.sender_id
       where msg.conversation_id = c.id
       order by msg.id desc limit 1) as last_message,
      (select count(*) from public.messages msg
       where msg.conversation_id = c.id
         and msg.created_at > cm.last_read_at
         and msg.sender_id <> auth.uid()
         and msg.deleted = false) as unread
    from public.conversation_members cm
    join public.conversations c on c.id = cm.conversation_id
    where cm.user_id = auth.uid()
  ) x;
$$;

-- lock RPCs to logged-in users only
revoke execute on function public.create_direct_conversation(uuid) from public, anon;
revoke execute on function public.create_group_conversation(text, uuid[]) from public, anon;
revoke execute on function public.delete_message(bigint) from public, anon;
revoke execute on function public.list_conversations() from public, anon;
revoke execute on function public.is_member(uuid) from public, anon;
grant execute on function public.create_direct_conversation(uuid) to authenticated;
grant execute on function public.create_group_conversation(text, uuid[]) to authenticated;
grant execute on function public.delete_message(bigint) to authenticated;
grant execute on function public.list_conversations() to authenticated;
grant execute on function public.is_member(uuid) to authenticated;

-- ---------- realtime ----------
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'messages') then
    alter publication supabase_realtime add table public.messages;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'conversation_members') then
    alter publication supabase_realtime add table public.conversation_members;
  end if;
end $$;

-- ---------- storage: chat-media bucket (images + voice) ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'chat-media', 'chat-media', true, 10485760,
  array['image/jpeg','image/png','image/webp','image/gif','audio/webm','audio/ogg','audio/mp4','audio/mpeg']
)
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "chat-media upload own folder" on storage.objects;
create policy "chat-media upload own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'chat-media' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "chat-media delete own" on storage.objects;
create policy "chat-media delete own" on storage.objects
  for delete to authenticated
  using (bucket_id = 'chat-media' and (storage.foldername(name))[1] = auth.uid()::text);

-- profile changes (name / avatar) pushed to clients live
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'profiles') then
    alter publication supabase_realtime add table public.profiles;
  end if;
end $$;
