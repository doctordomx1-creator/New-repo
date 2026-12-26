-- 0009: documents as a message kind (encrypted like other media)
alter table public.messages drop constraint if exists messages_kind_check;
alter table public.messages add constraint messages_kind_check check (kind in ('text', 'image', 'audio', 'video', 'call', 'file'));
