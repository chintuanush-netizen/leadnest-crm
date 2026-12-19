-- Verify a WhatsApp alert number by the client SENDING a code to the Leadnest CRM number
-- (no Authentication template needed). The wa-alert-number function creates a request,
-- the wa-inbox webhook matches the incoming "VERIFY <code>" message and saves the sender's number.
create table if not exists public.wa_verify_requests (
  code_hash  text primary key,               -- sha256 of the code; the code itself is never stored
  user_id    uuid not null references auth.users (id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists wa_verify_requests_user on public.wa_verify_requests (user_id, created_at desc);
alter table public.wa_verify_requests enable row level security;
revoke all on public.wa_verify_requests from anon, authenticated;
