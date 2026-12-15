-- Security hardening (Dec 15 security check)

-- 1. Fixed search_path on ai_month (advisor warning)
alter function public.ai_month() set search_path = public;

-- 2. Stop free-trial farming: one person can create at most 3 workspaces; names capped at 80 chars
create or replace function public.create_workspace(p_name text)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'Workspace name is required'; end if;
  if length(trim(p_name)) > 80 then raise exception 'Workspace name is too long (max 80 characters)'; end if;
  if (select count(*) from workspaces where created_by = auth.uid()) >= 3 then
    raise exception 'You can create up to 3 workspaces. Contact Lead Nest support for more.';
  end if;

  insert into profiles (id, email)
  select id, email from auth.users where id = auth.uid()
  on conflict (id) do nothing;

  insert into workspaces (name, created_by) values (trim(p_name), auth.uid())
  returning id into v_id;
  insert into workspace_members (workspace_id, user_id, role) values (v_id, auth.uid(), 'owner');
  return v_id;
end $$;

-- 3. Fast per-source counting for intake rate limits
create index if not exists leads_integration_created_idx
  on public.leads (integration_id, created_at desc) where integration_id is not null;

-- service-role only: how many leads did this source send in the last N seconds?
create or replace function public.intake_recent_count(p_integration uuid, p_seconds int)
returns int language sql stable security definer set search_path = public as $$
  select count(*)::int from leads
  where integration_id = p_integration and created_at > now() - make_interval(secs => p_seconds);
$$;
revoke all on function public.intake_recent_count(uuid, int) from public, anon, authenticated;
grant execute on function public.intake_recent_count(uuid, int) to service_role;
