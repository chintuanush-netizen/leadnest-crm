-- Send lead results (qualified, site visit, booking) back to Meta (Conversions API for CRM / "Conversion leads").

-- per-workspace connection; the access token lives in a table nobody can read from the app
create table if not exists public.meta_capi (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  dataset_id   text not null check (dataset_id ~ '^[0-9]{5,25}$'),
  enabled      boolean not null default true,
  stages       text[] not null default '{lead,qualified,site_visit_scheduled,site_visit_done,booked}',
  test_event_code text,
  connected_by uuid references auth.users(id) on delete set null,
  last_sent_at timestamptz,
  last_error   text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
alter table public.meta_capi enable row level security;
drop policy if exists meta_capi_select on public.meta_capi;
create policy meta_capi_select on public.meta_capi for select using (is_admin(workspace_id));

create table if not exists public.meta_capi_secrets (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  access_token text not null
);
alter table public.meta_capi_secrets enable row level security; -- no policies: service role only

-- one row per lead per stage, so each result is sent once
create table if not exists public.capi_events (
  id           bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lead_id      uuid not null references public.leads(id) on delete cascade,
  stage        text not null,
  event_name   text not null,
  ok           boolean,
  response     text,
  sent_at      timestamptz not null default now(),
  unique (lead_id, stage)
);
create index if not exists capi_events_ws_idx on public.capi_events (workspace_id, sent_at desc);
alter table public.capi_events enable row level security;
drop policy if exists capi_events_select on public.capi_events;
create policy capi_events_select on public.capi_events for select using (is_admin(workspace_id));

-- tell the sender when a Meta lead arrives or moves to a tracked stage
create or replace function public.notify_capi() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_stage text;
begin
  if new.source <> 'meta' or coalesce(new.external_id, '') !~ '^[0-9]+$' then return new; end if;
  v_stage := case when tg_op = 'INSERT' then 'lead' else new.status::text end;
  if tg_op = 'UPDATE' and new.status is not distinct from old.status then return new; end if;
  if not exists (select 1 from meta_capi c where c.workspace_id = new.workspace_id and c.enabled and v_stage = any (c.stages)) then
    return new;
  end if;
  if exists (select 1 from capi_events e where e.lead_id = new.id and e.stage = v_stage and e.ok) then return new; end if;
  perform net.http_post(
    url := 'https://iwsqynaeiantomtfbbqo.supabase.co/functions/v1/meta-capi',
    headers := jsonb_build_object('content-type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'autoscore_cron_secret')),
    body := jsonb_build_object('lead_id', new.id, 'stage', v_stage),
    timeout_milliseconds := 10000
  );
  return new;
exception when others then
  return new; -- never block saving a lead
end $$;

drop trigger if exists leads_capi_after_insert on public.leads;
create trigger leads_capi_after_insert after insert on public.leads
  for each row execute function public.notify_capi();
drop trigger if exists leads_capi_after_status on public.leads;
create trigger leads_capi_after_status after update of status on public.leads
  for each row execute function public.notify_capi();
