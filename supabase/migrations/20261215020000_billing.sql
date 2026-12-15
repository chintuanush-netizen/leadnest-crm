-- Razorpay subscription billing, plan limits (team seats, lead sources) and a payment log.

alter table public.workspaces
  add column if not exists billing_cycle   text check (billing_cycle in ('monthly', 'yearly')),
  add column if not exists rzp_subscription_id text,
  add column if not exists sub_status      text,           -- created | authenticated | active | pending | halted | cancelled | completed
  add column if not exists extra_seats     int not null default 0;

-- Leadnest-only fields stay protected from workspace admins.
create or replace function public.workspaces_protect_plan() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_platform_admin()
     and (new.plan is distinct from old.plan
          or new.trial_ends_at is distinct from old.trial_ends_at
          or new.paid_until is distinct from old.paid_until
          or new.ai_tier is distinct from old.ai_tier
          or new.billing_cycle is distinct from old.billing_cycle
          or new.rzp_subscription_id is distinct from old.rzp_subscription_id
          or new.sub_status is distinct from old.sub_status
          or new.extra_seats is distinct from old.extra_seats) then
    raise exception 'Plan and billing details can only be changed by Leadnest';
  end if;
  return new;
end $$;

-- Razorpay plan ids, created on first use by the billing function.
create table if not exists public.billing_plans (
  key        text primary key,                -- e.g. pro_monthly
  rzp_plan_id text not null,
  amount     int not null,                    -- paise
  created_at timestamptz not null default now()
);
alter table public.billing_plans enable row level security;  -- server only

create table if not exists public.billing_events (
  id           bigint generated always as identity primary key,
  workspace_id uuid references public.workspaces(id) on delete set null,
  event        text not null,
  rzp_id       text,
  amount       int,
  payload      jsonb not null default '{}',
  created_at   timestamptz not null default now()
);
alter table public.billing_events enable row level security;
drop policy if exists billing_events_select on public.billing_events;
create policy billing_events_select on public.billing_events for select to authenticated
  using (workspace_id is not null and public.is_admin(workspace_id));
create unique index if not exists billing_events_dedupe on public.billing_events (event, rzp_id) where rzp_id is not null;

-- Plan limits. Trial = Pro limits.
create or replace function public.plan_seat_limit(p_workspace uuid) returns int
language sql stable security definer set search_path = public as $$
  select case when w.plan = 'trial' then 10
              when w.ai_tier = 'starter' then 2
              when w.ai_tier = 'business' then 30
              else 10 end + w.extra_seats
  from workspaces w where w.id = p_workspace
$$;
create or replace function public.plan_source_limit(p_workspace uuid) returns int
language sql stable security definer set search_path = public as $$
  select case when w.plan <> 'trial' and w.ai_tier = 'starter' then 3 else 1000 end
  from workspaces w where w.id = p_workspace
$$;

create or replace function public.enforce_seat_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_used int; v_lim int;
begin
  v_lim := public.plan_seat_limit(new.workspace_id);
  select (select count(*) from workspace_members m where m.workspace_id = new.workspace_id)
       + (select count(*) from workspace_invites i where i.workspace_id = new.workspace_id and i.accepted_at is null)
    into v_used;
  if v_used >= v_lim then
    raise exception 'Your plan allows % team members. Upgrade or add a seat to invite more.', v_lim using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists enforce_seat_limit on public.workspace_invites;
create trigger enforce_seat_limit before insert on public.workspace_invites
  for each row execute function public.enforce_seat_limit();

create or replace function public.enforce_source_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_lim int;
begin
  v_lim := public.plan_source_limit(new.workspace_id);
  if (select count(*) from integrations where workspace_id = new.workspace_id) >= v_lim then
    raise exception 'Your plan allows % lead sources. Upgrade to Pro for unlimited sources.', v_lim using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger if exists enforce_source_limit on public.integrations;
create trigger enforce_source_limit before insert on public.integrations
  for each row execute function public.enforce_source_limit();

-- Plan usage for Settings (members only).
create or replace function public.plan_usage(p_workspace uuid)
returns table (seats_used int, seats_limit int, sources_used int, sources_limit int)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_member(p_workspace) and not public.is_platform_admin() then raise exception 'Not allowed'; end if;
  return query select
    ((select count(*) from workspace_members m where m.workspace_id = p_workspace)
      + (select count(*) from workspace_invites i where i.workspace_id = p_workspace and i.accepted_at is null))::int,
    public.plan_seat_limit(p_workspace),
    (select count(*) from integrations g where g.workspace_id = p_workspace)::int,
    public.plan_source_limit(p_workspace);
end $$;

-- Leadnest admin: extra seats.
create or replace function public.admin_set_extra_seats(p_workspace uuid, p_seats int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'Not allowed'; end if;
  update workspaces set extra_seats = greatest(p_seats, 0) where id = p_workspace;
end $$;

revoke execute on function public.plan_seat_limit(uuid), public.plan_source_limit(uuid),
  public.enforce_seat_limit(), public.enforce_source_limit() from public, anon, authenticated;
revoke execute on function public.plan_usage(uuid), public.admin_set_extra_seats(uuid, int) from public, anon;
grant execute on function public.plan_usage(uuid), public.admin_set_extra_seats(uuid, int) to authenticated;
