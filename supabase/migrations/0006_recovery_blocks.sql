-- Recovery key: a second copy of the private key, wrapped with the recovery phrase (ciphertext only).
alter table public.user_keys add column if not exists rec_enc text;
alter table public.user_keys add column if not exists rec_salt text;

-- Blocks: a user can block another user. Blocks are private to the blocker.
create table if not exists public.blocks (
  blocker uuid not null references auth.users(id) on delete cascade,
  blocked uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker, blocked),
  check (blocker <> blocked)
);
alter table public.blocks enable row level security;
drop policy if exists "blocks own" on public.blocks;
create policy "blocks own" on public.blocks for all to authenticated
  using (blocker = auth.uid()) with check (blocker = auth.uid());

-- Nobody can send into a one-to-one chat with a user who blocked them, or whom they blocked.
drop policy if exists "messages send as self" on public.messages;
create policy "messages send as self" on public.messages for insert to authenticated
  with check (
    sender_id = auth.uid()
    and public.is_member(conversation_id)
    and not exists (
      select 1
      from public.conversation_members o
      join public.conversations c on c.id = o.conversation_id and c.type = 'direct'
      join public.blocks b
        on (b.blocker = auth.uid() and b.blocked = o.user_id)
        or (b.blocked = auth.uid() and b.blocker = o.user_id)
      where o.conversation_id = messages.conversation_id
        and o.user_id <> auth.uid()
    )
  );
