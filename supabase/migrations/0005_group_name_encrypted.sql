-- Group names are encrypted on the device (sealed with the chat key) before they are sent.
-- The server accepts only ciphertext for new group names. NOT VALID keeps rows created before this change
-- (legacy plaintext names) readable; the check still applies to every new insert and update.
alter table public.conversations drop constraint if exists conversations_group_name_ciphertext_check;
alter table public.conversations add constraint conversations_group_name_ciphertext_check
  check (type <> 'group' or name is null or name like 'e1:%' or name like 'e2:%') not valid;

create or replace function public.create_group_conversation(group_name text, member_ids uuid[], wraps jsonb default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  cid uuid;
  members uuid[];
begin
  if me is null then raise exception 'Age login koro'; end if;
  -- must be a sealed value (ciphertext), not readable text
  if group_name is null or char_length(group_name) not between 1 and 2000
     or not (group_name like 'e1:%' or group_name like 'e2:%') then
    raise exception 'Group naam encrypted hote hobe';
  end if;

  select array_agg(distinct m) into members
  from unnest(array_append(coalesce(member_ids, '{}'), me)) as m
  where exists (select 1 from public.profiles p where p.id = m);

  if array_length(members, 1) < 2 then raise exception 'Antot 1 jon member select koro'; end if;
  if array_length(members, 1) > 50 then raise exception 'Ekta group e max 50 jon'; end if;

  insert into public.conversations (type, name, created_by)
  values ('group', group_name, me) returning id into cid;
  insert into public.conversation_members (conversation_id, user_id, wrapped_key)
  select cid, m, case when wraps is null then null else wraps->>(m::text) end
  from unnest(members) as m;
  return cid;
end $$;
