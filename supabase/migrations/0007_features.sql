-- 0007: edit, reactions, group management, push subscriptions. Content stays ciphertext-only.

-- Edit: the sender can replace the body of their own text/media message (must stay ciphertext).
alter table public.messages add column if not exists edited_at timestamptz;

create or replace function public.edit_message(mid bigint, new_body text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Age login koro'; end if;
  if new_body is null or left(new_body, 3) not in ('e1:', 'e2:') then
    raise exception 'Encrypted body lagbe';
  end if;
  update public.messages
     set body = new_body, edited_at = now()
   where id = mid and sender_id = auth.uid() and deleted = false and kind <> 'call';
  if not found then raise exception 'Edit kora jabe na'; end if;
end $$;
grant execute on function public.edit_message(bigint, text) to authenticated;

-- Reactions: one per user per message. Emoji is sealed with the chat key.
create table if not exists public.message_reactions (
  message_id bigint not null references public.messages(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  emoji text not null check (left(emoji, 3) in ('e1:', 'e2:') and char_length(emoji) <= 2000),
  created_at timestamptz not null default now(),
  primary key (message_id, user_id)
);
alter table public.message_reactions enable row level security;
drop policy if exists "reactions read" on public.message_reactions;
create policy "reactions read" on public.message_reactions for select to authenticated
  using (public.is_member(conversation_id));
drop policy if exists "reactions insert" on public.message_reactions;
create policy "reactions insert" on public.message_reactions for insert to authenticated
  with check (user_id = auth.uid() and public.is_member(conversation_id));
drop policy if exists "reactions update" on public.message_reactions;
create policy "reactions update" on public.message_reactions for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "reactions delete" on public.message_reactions;
create policy "reactions delete" on public.message_reactions for delete to authenticated
  using (user_id = auth.uid());
do $$ begin
  alter publication supabase_realtime add table public.message_reactions;
exception when duplicate_object then null; end $$;

-- Group management
create or replace function public.rename_group(cid uuid, group_name text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_member(cid) then raise exception 'Tumi ei group e nei'; end if;
  if left(group_name, 3) not in ('e1:', 'e2:') then raise exception 'Encrypted naam lagbe'; end if;
  update public.conversations set name = group_name where id = cid and type = 'group';
end $$;
grant execute on function public.rename_group(uuid, text) to authenticated;

create or replace function public.add_group_members(cid uuid, member_ids uuid[], wraps jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare u uuid;
begin
  if not public.is_member(cid) then raise exception 'Tumi ei group e nei'; end if;
  if (select type from public.conversations where id = cid) <> 'group' then raise exception 'Group na'; end if;
  foreach u in array coalesce(member_ids, '{}') loop
    if exists (select 1 from public.profiles p where p.id = u) then
      insert into public.conversation_members (conversation_id, user_id, wrapped_key)
      values (cid, u, wraps->>(u::text))
      on conflict (conversation_id, user_id) do nothing;
    end if;
  end loop;
  if (select count(*) from public.conversation_members where conversation_id = cid) > 50 then
    raise exception 'Ekta group e max 50 jon';
  end if;
end $$;
grant execute on function public.add_group_members(uuid, uuid[], jsonb) to authenticated;

create or replace function public.remove_group_member(cid uuid, uid uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.conversations c where c.id = cid and c.created_by = auth.uid()) then
    raise exception 'Shudhu group creator member remove korte parbe';
  end if;
  if uid = auth.uid() then raise exception 'Nijeke remove kora jabe na'; end if;
  delete from public.conversation_members where conversation_id = cid and user_id = uid;
end $$;
grant execute on function public.remove_group_member(uuid, uid) to authenticated;

-- Web push subscriptions (one row per browser). Owner only.
create table if not exists public.push_subscriptions (
  endpoint text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security;
drop policy if exists "push own" on public.push_subscriptions;
create policy "push own" on public.push_subscriptions for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
