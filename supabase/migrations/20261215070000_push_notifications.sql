-- Push notifications (Android app, Firebase Cloud Messaging)

-- 1. Phone tokens: one row per device; a device belongs to whoever logged in last
create table if not exists public.push_tokens (
  token      text primary key,
  user_id    uuid not null references public.profiles(id) on delete cascade,
  platform   text not null default 'android',
  created_at timestamptz not null default now(),
  last_seen  timestamptz not null default now()
);
create index if not exists push_tokens_user_idx on public.push_tokens (user_id);
alter table public.push_tokens enable row level security;
create policy push_tokens_own on public.push_tokens for select using (user_id = (select auth.uid()));

create or replace function public.register_push_token(p_token text, p_platform text default 'android')
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if length(coalesce(p_token, '')) < 20 or length(p_token) > 4096 then raise exception 'Invalid token'; end if;
  insert into push_tokens (token, user_id, platform) values (p_token, auth.uid(), left(coalesce(p_platform, 'android'), 20))
  on conflict (token) do update set user_id = excluded.user_id, platform = excluded.platform, last_seen = now();
end $$;

create or replace function public.unregister_push_token(p_token text)
returns void language sql security definer set search_path = public as $$
  delete from push_tokens where token = p_token and user_id = auth.uid();
$$;
revoke all on function public.register_push_token(text, text) from public, anon;
revoke all on function public.unregister_push_token(text) from public, anon;
grant execute on function public.register_push_token(text, text) to authenticated;
grant execute on function public.unregister_push_token(text) to authenticated;

-- 2. Per-person switch (on by default)
alter table public.profiles add column if not exists push_new_leads boolean not null default true;

-- 3. Tell the push function about new leads and reassignments (fire-and-forget)
create or replace function public.notify_push(p_lead uuid, p_kind text, p_actor uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  -- only when someone could receive it
  if not exists (select 1 from push_tokens limit 1) then return; end if;
  perform net.http_post(
    url := 'https://iwsqynaeiantomtfbbqo.supabase.co/functions/v1/push-new-lead',
    headers := jsonb_build_object('content-type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'autoscore_cron_secret')),
    body := jsonb_build_object('lead_id', p_lead, 'kind', p_kind, 'actor', p_actor),
    timeout_milliseconds := 10000
  );
exception when others then
  null; -- never block saving a lead because of a notification
end $$;
revoke all on function public.notify_push(uuid, text, uuid) from public, anon, authenticated;

create or replace function public.leads_push_after_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.source <> 'import' then perform notify_push(new.id, 'new', auth.uid()); end if;
  return new;
end $$;
drop trigger if exists leads_push_after_insert on public.leads;
create trigger leads_push_after_insert after insert on public.leads
  for each row execute function public.leads_push_after_insert();

create or replace function public.leads_push_after_assign() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.assigned_to is not null and new.assigned_to is distinct from old.assigned_to
     and new.assigned_to is distinct from auth.uid() then
    perform notify_push(new.id, 'assigned', auth.uid());
  end if;
  return new;
end $$;
drop trigger if exists leads_push_after_assign on public.leads;
create trigger leads_push_after_assign after update of assigned_to on public.leads
  for each row execute function public.leads_push_after_assign();
