-- AI usage metering and monthly limits per workspace.
-- Buckets: 'action' (WhatsApp drafts + note tidy), 'ask' (Ask AI questions), 'score' (lead scoring batches).
-- AI tier: starter | pro | business (set by Leadnest). Trial workspaces get the trial allowance.

alter table public.workspaces add column if not exists ai_tier text not null default 'pro';
alter table public.workspaces drop constraint if exists workspaces_ai_tier_check;
alter table public.workspaces add constraint workspaces_ai_tier_check check (ai_tier in ('starter', 'pro', 'business'));

create table if not exists public.ai_usage (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  month        date not null,                 -- first day of the month (IST)
  bucket       text not null check (bucket in ('action', 'ask', 'score')),
  used         int  not null default 0,
  bonus        int  not null default 0,       -- top-ups added by Leadnest for this month
  updated_at   timestamptz not null default now(),
  primary key (workspace_id, month, bucket)
);
alter table public.ai_usage enable row level security;
drop policy if exists ai_usage_select on public.ai_usage;
create policy ai_usage_select on public.ai_usage for select to authenticated using (public.is_member(workspace_id));

-- Plan changes stay Leadnest-only: extend the existing guard to ai_tier.
create or replace function public.workspaces_protect_plan() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_platform_admin()
     and (new.plan is distinct from old.plan
          or new.trial_ends_at is distinct from old.trial_ends_at
          or new.paid_until is distinct from old.paid_until
          or new.ai_tier is distinct from old.ai_tier) then
    raise exception 'Plan and trial dates can only be changed by Leadnest';
  end if;
  return new;
end $$;

create or replace function public.ai_month() returns date
language sql stable as $$ select date_trunc('month', now() at time zone 'Asia/Kolkata')::date $$;

-- Monthly allowance for a workspace and bucket (before top-ups).
create or replace function public.ai_limit(p_workspace uuid, p_bucket text) returns int
language sql stable security definer set search_path = public as $$
  select case
    when p_bucket = 'score' then 300   -- batches of up to 20 leads = 6,000 leads a month, all plans
    when w.plan = 'trial' then case p_bucket when 'action' then 50 else 10 end
    when w.ai_tier = 'starter'  then case p_bucket when 'action' then 100  else 30   end
    when w.ai_tier = 'business' then case p_bucket when 'action' then 2500 else 1000 end
    else                             case p_bucket when 'action' then 500  else 200  end
  end
  from workspaces w where w.id = p_workspace
$$;

-- Atomically use one unit if the workspace is under its limit. Called by the "ai" edge function (service role).
create or replace function public.ai_consume(p_workspace uuid, p_bucket text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_limit int; v_row ai_usage;
begin
  v_limit := public.ai_limit(p_workspace, p_bucket);
  insert into ai_usage (workspace_id, month, bucket) values (p_workspace, public.ai_month(), p_bucket)
    on conflict do nothing;
  update ai_usage set used = used + 1, updated_at = now()
   where workspace_id = p_workspace and month = public.ai_month() and bucket = p_bucket
     and used < v_limit + bonus
   returning * into v_row;
  if v_row is null then
    select * into v_row from ai_usage where workspace_id = p_workspace and month = public.ai_month() and bucket = p_bucket;
    return jsonb_build_object('ok', false, 'used', v_row.used, 'limit', v_limit + v_row.bonus);
  end if;
  return jsonb_build_object('ok', true, 'used', v_row.used, 'limit', v_limit + v_row.bonus);
end $$;

-- Give the unit back when the AI call itself failed.
create or replace function public.ai_refund(p_workspace uuid, p_bucket text) returns void
language sql security definer set search_path = public as $$
  update ai_usage set used = greatest(used - 1, 0)
   where workspace_id = p_workspace and month = public.ai_month() and bucket = p_bucket;
$$;

-- Usage this month for the Settings page (members only).
create or replace function public.ai_usage_status(p_workspace uuid)
returns table (bucket text, used int, lim int)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_member(p_workspace) and not public.is_platform_admin() then raise exception 'Not allowed'; end if;
  return query
  select b.bucket, coalesce(u.used, 0), public.ai_limit(p_workspace, b.bucket) + coalesce(u.bonus, 0)
    from (values ('action'), ('ask'), ('score')) b(bucket)
    left join ai_usage u on u.workspace_id = p_workspace and u.month = public.ai_month() and u.bucket = b.bucket;
end $$;

-- Leadnest admin: change a workspace's AI tier, or add a top-up for this month.
create or replace function public.admin_set_ai_tier(p_workspace uuid, p_tier text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'Not allowed'; end if;
  update workspaces set ai_tier = p_tier where id = p_workspace;
end $$;

create or replace function public.admin_ai_topup(p_workspace uuid, p_actions int, p_asks int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'Not allowed'; end if;
  insert into ai_usage (workspace_id, month, bucket, bonus) values
    (p_workspace, public.ai_month(), 'action', greatest(p_actions, 0)),
    (p_workspace, public.ai_month(), 'ask', greatest(p_asks, 0))
  on conflict (workspace_id, month, bucket) do update set bonus = ai_usage.bonus + excluded.bonus, updated_at = now();
end $$;

-- Admin overview gains AI tier and this month's usage.
drop function if exists public.admin_overview();
create or replace function public.admin_overview()
returns table (
  id uuid, name text, created_at timestamptz, plan text, trial_ends_at timestamptz, paid_until timestamptz,
  owner_email text, members bigint, leads bigint, leads_7d bigint, last_lead timestamptz, sources bigint,
  ai_tier text, ai_actions int, ai_actions_limit int, ai_asks int, ai_asks_limit int
)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'Not allowed'; end if;
  return query
  select w.id, w.name, w.created_at, w.plan, w.trial_ends_at, w.paid_until,
    (select p.email from workspace_members m join profiles p on p.id = m.user_id
      where m.workspace_id = w.id and m.role = 'owner' order by m.created_at limit 1),
    (select count(*) from workspace_members m where m.workspace_id = w.id),
    (select count(*) from leads l where l.workspace_id = w.id),
    (select count(*) from leads l where l.workspace_id = w.id and l.created_at > now() - interval '7 days'),
    (select max(l.created_at) from leads l where l.workspace_id = w.id),
    (select count(*) from integrations i where i.workspace_id = w.id),
    w.ai_tier,
    coalesce((select u.used from ai_usage u where u.workspace_id = w.id and u.month = public.ai_month() and u.bucket = 'action'), 0),
    public.ai_limit(w.id, 'action') + coalesce((select u.bonus from ai_usage u where u.workspace_id = w.id and u.month = public.ai_month() and u.bucket = 'action'), 0),
    coalesce((select u.used from ai_usage u where u.workspace_id = w.id and u.month = public.ai_month() and u.bucket = 'ask'), 0),
    public.ai_limit(w.id, 'ask') + coalesce((select u.bonus from ai_usage u where u.workspace_id = w.id and u.month = public.ai_month() and u.bucket = 'ask'), 0)
  from workspaces w
  order by w.created_at desc;
end $$;

revoke execute on function public.ai_limit(uuid, text), public.ai_consume(uuid, text), public.ai_refund(uuid, text)
  from public, anon, authenticated;
revoke execute on function public.ai_usage_status(uuid), public.admin_set_ai_tier(uuid, text),
  public.admin_ai_topup(uuid, int, int), public.admin_overview() from public, anon;
grant execute on function public.ai_usage_status(uuid), public.admin_set_ai_tier(uuid, text),
  public.admin_ai_topup(uuid, int, int), public.admin_overview() to authenticated;
grant execute on function public.ai_consume(uuid, text), public.ai_refund(uuid, text) to service_role;
