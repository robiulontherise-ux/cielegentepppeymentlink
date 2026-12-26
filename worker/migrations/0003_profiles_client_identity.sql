-- Mother-client identity columns used by authworker.
--
-- `hmac_secret`      : per-client `whsec_<64 hex>` signing key for the Android app /
--                      SMS forwarder. Written on the FIRST login only (and on an
--                      explicit regenerate from the dashboard). The Durable Object
--                      always holds the authoritative copy.
-- `telegram_chat_id` : Telegram chat id captured by the Telegram login webhook. Only
--                      set for accounts that signed in through Telegram; email and
--                      Telegram identities are never merged.
--
-- No secret values are stored in this file; the columns are filled at runtime.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS hmac_secret text,
  ADD COLUMN IF NOT EXISTS telegram_chat_id text;
