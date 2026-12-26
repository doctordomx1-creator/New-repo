-- 0003: video messages, call log messages, and larger encrypted media (video up to 25 MB).

-- New message kinds: video (encrypted clip) and call (encrypted call log line).
alter table public.messages drop constraint if exists messages_kind_check;
alter table public.messages add constraint messages_kind_check
  check (kind in ('text', 'image', 'audio', 'video', 'call'));

-- Media bucket: 25 MB limit (was 10 MB). Files are encrypted blobs.
update storage.buckets set file_size_limit = 26214400 where id = 'chat-media';
