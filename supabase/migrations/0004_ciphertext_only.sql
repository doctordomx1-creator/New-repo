-- Server accepts message bodies only as ciphertext (or the empty string used by delete_message).
-- Plaintext can no longer be stored even by a modified client.
alter table public.messages drop constraint if exists messages_body_ciphertext_check;
alter table public.messages add constraint messages_body_ciphertext_check
  check (body = '' or body like 'e1:%' or body like 'e2:%');
