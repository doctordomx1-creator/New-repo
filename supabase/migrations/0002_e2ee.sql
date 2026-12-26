-- 0002: end-to-end encryption support.
-- Server only stores ciphertext for message bodies and media. Keys never leave the client unencrypted.

-- Encrypted private key (wrapped with a key derived from the user's PIN). Only the owner can read it.
create table if not exists public.user_keys (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  enc_privkey text not null,
  pin_salt text not null,
  updated_at timestamptz not null default now()
);
alter table public.user_keys enable row level security;
drop policy if exists "user_keys own" on public.user_keys;
create policy "user_keys own" on public.user_keys for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Public key (safe to share) and per-member wrapped chat key
alter table public.profiles add column if not exists pubkey text;
alter table public.conversation_members add column if not exists wrapped_key text;

-- Ciphertext is longer than plaintext, so widen the body limit
alter table public.messages drop constraint if exists messages_body_check;
alter table public.messages add constraint messages_body_check check (char_length(body) <= 20000);

-- Encrypted files are uploaded as opaque bytes
update storage.buckets
set allowed_mime_types = array['image/jpeg','image/png','image/webp','image/gif','audio/webm','audio/ogg','audio/mp4','audio/mpeg','application/octet-stream']
where id = 'chat-media';

-- Direct chat: caller passes wrapped chat key for both members
drop function if exists public.create_direct_conversation(uuid);
create or replace function public.create_direct_conversation(other uuid, my_wrap text default null, other_wrap text default null)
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
    insert into public.conversation_members (conversation_id, user_id, wrapped_key)
    values (cid, me, my_wrap), (cid, other, other_wrap);
  end if;
  return cid;
end $$;

-- Group chat: wraps is a json object { "<user uuid>": "<wrapped key>" }
drop function if exists public.create_group_conversation(text, uuid[]);
create or replace function public.create_group_conversation(group_name text, member_ids uuid[], wraps jsonb default null)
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
  insert into public.conversation_members (conversation_id, user_id, wrapped_key)
  select cid, m, case when wraps is null then null else wraps->>(m::text) end
  from unnest(members) as m;
  return cid;
end $$;

-- Leave a chat (used for "delete chat" on this device). Removes the chat when nobody is left.
create or replace function public.leave_conversation(cid uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Age login koro'; end if;
  delete from public.conversation_members where conversation_id = cid and user_id = auth.uid();
  if not found then raise exception 'Ei chat tomar member na'; end if;
  delete from public.conversations c
  where c.id = cid and not exists (select 1 from public.conversation_members m where m.conversation_id = cid);
end $$;

-- list_conversations now also returns my wrapped key for each chat
create or replace function public.list_conversations()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(x order by x.updated_at desc), '[]'::jsonb)
  from (
    select
      c.id,
      c.type,
      c.name,
      cm.wrapped_key as my_key,
      greatest(
        coalesce((select max(m.created_at) from public.messages m where m.conversation_id = c.id), c.created_at),
        c.created_at
      ) as updated_at,
      (select jsonb_agg(jsonb_build_object(
          'id', p.id, 'username', p.username, 'displayName', p.display_name,
          'bio', p.bio, 'avatar', p.avatar_url, 'createdAt', p.created_at, 'pubkey', p.pubkey)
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

revoke execute on function public.create_direct_conversation(uuid, text, text) from public, anon;
revoke execute on function public.create_group_conversation(text, uuid[], jsonb) from public, anon;
revoke execute on function public.leave_conversation(uuid) from public, anon;
revoke execute on function public.list_conversations() from public, anon;
grant execute on function public.create_direct_conversation(uuid, text, text) to authenticated;
grant execute on function public.create_group_conversation(text, uuid[], jsonb) to authenticated;
grant execute on function public.leave_conversation(uuid) to authenticated;
grant execute on function public.list_conversations() to authenticated;
