-- 0011: encrypted group names are longer than the old 50-character plaintext limit.
-- Replace the old length check with the same 2000-char limit used by create_group_conversation / rename_group.
alter table public.conversations drop constraint if exists conversations_name_check;
alter table public.conversations add constraint conversations_name_check check (name is null or char_length(name) between 1 and 2000);
