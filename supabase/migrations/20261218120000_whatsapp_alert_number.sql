-- WhatsApp number for lead alerts (Settings → WhatsApp lead alerts).
-- Separate from the login phone: verified by a WhatsApp OTP, with an explicit opt-in.
-- profiles.whatsapp_new_leads is the "I agree to get lead alerts on WhatsApp" consent.

alter table public.profiles
  add column if not exists wa_alert_phone text,
  add column if not exists wa_alert_verified_at timestamptz,
  add column if not exists wa_alert_consent_at timestamptz;

alter table public.profiles drop constraint if exists profiles_wa_alert_phone_chk;
alter table public.profiles add constraint profiles_wa_alert_phone_chk
  check (wa_alert_phone is null or wa_alert_phone ~ '^\+91[6-9][0-9]{9}$');

comment on column public.profiles.wa_alert_phone is 'Verified WhatsApp number (+91XXXXXXXXXX) for new/assigned lead alerts. Set only by the wa-alert-number function.';
comment on column public.profiles.whatsapp_new_leads is 'Consent: user agreed to get lead alerts on WhatsApp (from the shared Leadnest CRM number), sent to profiles.wa_alert_phone';

-- People already opted in keep getting alerts on their verified login number
update public.profiles
   set wa_alert_phone = phone, wa_alert_verified_at = now(), wa_alert_consent_at = now()
 where whatsapp_new_leads and wa_alert_phone is null and phone ~ '^\+91[6-9][0-9]{9}$';
update public.profiles set whatsapp_new_leads = false where whatsapp_new_leads and wa_alert_phone is null;

-- One pending code per user. Only the edge function (service role) reads or writes it.
create table if not exists public.wa_alert_otps (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  phone        text not null,
  code_hash    text not null,
  expires_at   timestamptz not null,
  attempts     int not null default 0,
  sent_at      timestamptz not null default now(),
  window_start timestamptz not null default now(),
  send_count   int not null default 1
);
alter table public.wa_alert_otps enable row level security;
revoke all on public.wa_alert_otps from anon, authenticated;

-- Users can edit their own name/preferences, but contact numbers change only through verification,
-- and alerts can be switched on only once a WhatsApp number is verified.
create or replace function public.profiles_protect_contact() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    new.email := old.email;
    new.phone := old.phone;
    new.wa_alert_phone := old.wa_alert_phone;
    new.wa_alert_verified_at := old.wa_alert_verified_at;
    if new.whatsapp_new_leads and not coalesce(old.whatsapp_new_leads, false) then
      if new.wa_alert_phone is null then
        raise exception 'Verify your WhatsApp number first';
      end if;
      new.wa_alert_consent_at := now();
    else
      new.wa_alert_consent_at := old.wa_alert_consent_at;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists profiles_protect_contact on public.profiles;
create trigger profiles_protect_contact before update on public.profiles
  for each row execute function public.profiles_protect_contact();

-- Who gets a WhatsApp alert for a lead: the assigned person, else the workspace owners/admins,
-- only if they agreed and have a verified number. For Pabbly / server use only.
create or replace function public.whatsapp_alert_recipients(p_lead uuid)
returns table (user_id uuid, full_name text, wa_phone text)
language sql stable security definer set search_path = public as $$
  with l as (select workspace_id, assigned_to from leads where id = p_lead),
  who as (
    select assigned_to as uid from l where assigned_to is not null
    union
    select m.user_id from workspace_members m, l
     where l.assigned_to is null and m.workspace_id = l.workspace_id and m.role in ('owner', 'admin')
  )
  select p.id, p.full_name, p.wa_alert_phone
    from profiles p join who on who.uid = p.id
   where p.whatsapp_new_leads and p.wa_alert_phone is not null;
$$;
revoke all on function public.whatsapp_alert_recipients(uuid) from public, anon, authenticated;
grant execute on function public.whatsapp_alert_recipients(uuid) to service_role;
