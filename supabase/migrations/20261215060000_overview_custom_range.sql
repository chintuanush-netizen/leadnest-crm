-- Overview: custom date range (p_from / p_to, both days included) and monthly buckets for long ranges
drop function if exists public.workspace_overview(uuid, text, text, uuid);
create or replace function public.workspace_overview(
  p_workspace uuid, p_period text, p_project text default null, p_only_user uuid default null,
  p_from date default null, p_to date default null
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  tz constant text := 'Asia/Kolkata';
  v_now timestamptz := now();
  v_sod timestamptz := (date_trunc('day', now() at time zone tz)) at time zone tz;
  v_eod timestamptz := v_sod + interval '1 day' - interval '1 microsecond';
  v_from timestamptz; v_to timestamptz; v_pfrom timestamptz; v_pto timestamptz;
  v_tfrom timestamptz; v_step interval; v_unit text;
  v_user uuid := p_only_user;
  v_proj uuid; v_noproj boolean := coalesce(p_project = 'none', false);
  r jsonb;
begin
  if not is_member(p_workspace) then raise exception 'Not allowed'; end if;
  if not is_admin(p_workspace) then v_user := auth.uid(); end if;
  if p_project is not null and p_project <> 'none' then v_proj := p_project::uuid; end if;

  case p_period
    when 'today' then v_from := v_sod; v_to := v_sod + interval '1 day';
    when '7d' then v_from := v_sod - interval '6 days'; v_to := v_sod + interval '1 day';
    when '90d' then v_from := v_sod - interval '89 days'; v_to := v_sod + interval '1 day';
    when 'this_month' then v_from := (date_trunc('month', now() at time zone tz)) at time zone tz; v_to := v_sod + interval '1 day';
    when 'last_month' then v_from := (date_trunc('month', now() at time zone tz) - interval '1 month') at time zone tz;
                           v_to := (date_trunc('month', now() at time zone tz)) at time zone tz;
    when 'custom' then
      if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 3660 then raise exception 'Invalid date range'; end if;
      v_from := p_from::timestamp at time zone tz; v_to := (p_to + 1)::timestamp at time zone tz;
    else v_from := v_sod - interval '29 days'; v_to := v_sod + interval '1 day';
  end case;
  if p_period in ('this_month', 'last_month') then
    v_pfrom := ((v_from at time zone tz) - interval '1 month') at time zone tz;
    v_pto := case when p_period = 'this_month' then v_pfrom + (v_to - v_from) else v_from end;
  else
    v_pfrom := v_from - (v_to - v_from); v_pto := v_from;
  end if;
  v_unit := case when v_to - v_from > interval '370 days' then 'month' when v_to - v_from > interval '62 days' then 'week' else 'day' end;
  v_step := case v_unit when 'month' then interval '1 month' when 'week' then interval '7 days' else interval '1 day' end;
  v_tfrom := case when v_to - v_from <= interval '1 day' then v_to - interval '14 days' else v_from end;

  with scoped as (
    select l.id, l.name, l.phone, l.project_id, l.source, l.status, l.assigned_to, l.next_follow_up, l.ai_score, l.created_at
    from leads l
    where l.workspace_id = p_workspace
      and (v_proj is null or l.project_id = v_proj) and (not v_noproj or l.project_id is null)
      and (v_user is null or l.assigned_to = v_user)
  ),
  cur as (select * from scoped where created_at >= v_from and created_at < v_to),
  prv as (select * from scoped where created_at >= v_pfrom and created_at < v_pto),
  ft as (  -- first human touch per lead in either period
    select a.lead_id, min(a.created_at) as first_at
    from lead_activities a
    where a.workspace_id = p_workspace and a.actor_id is not null and a.type in ('status', 'call', 'note', 'whatsapp')
      and a.lead_id in (select id from cur union all select id from prv)
    group by a.lead_id
  ),
  ftm as (select s.id, s.assigned_to, extract(epoch from (f.first_at - s.created_at)) / 60 as m,
                 (s.created_at >= v_from) as is_cur
          from (select * from cur union all select * from prv) s join ft f on f.lead_id = s.id),
  k as (
    select
      jsonb_build_object(
        'leads', (select count(*) from cur),
        'contacted', (select count(*) from cur where status not in ('new', 'junk')),
        'visits', (select count(*) from cur where status in ('site_visit_scheduled', 'site_visit_done', 'negotiation', 'booked')),
        'booked', (select count(*) from cur where status = 'booked'),
        'first_contact_min', (select round(percentile_cont(0.5) within group (order by greatest(m, 0)))::int from ftm where is_cur)
      ) as kpis,
      jsonb_build_object(
        'leads', (select count(*) from prv),
        'contacted', (select count(*) from prv where status not in ('new', 'junk')),
        'visits', (select count(*) from prv where status in ('site_visit_scheduled', 'site_visit_done', 'negotiation', 'booked')),
        'booked', (select count(*) from prv where status = 'booked'),
        'first_contact_min', (select round(percentile_cont(0.5) within group (order by greatest(m, 0)))::int from ftm where not is_cur)
      ) as prev
  )
  select jsonb_build_object(
    'kpis', (select kpis from k),
    'prev', (select prev from k),
    'funnel', (select jsonb_build_object(
        'leads', count(*),
        'contacted', count(*) filter (where status not in ('new', 'junk')),
        'visit_scheduled', count(*) filter (where status in ('site_visit_scheduled', 'site_visit_done', 'negotiation', 'booked')),
        'visit_done', count(*) filter (where status in ('site_visit_done', 'negotiation', 'booked')),
        'negotiation', count(*) filter (where status in ('negotiation', 'booked')),
        'booked', count(*) filter (where status = 'booked'),
        'lost', count(*) filter (where status = 'lost'),
        'junk', count(*) filter (where status = 'junk')) from cur),
    'projects', coalesce((
      select jsonb_agg(x order by (x->>'leads')::int desc, x->>'name') from (
        select jsonb_build_object(
          'id', p.id, 'name', coalesce(pr.name, 'No project'),
          'leads', (select count(*) from cur c where c.project_id is not distinct from p.id),
          'not_contacted', (select count(*) from cur c where c.project_id is not distinct from p.id and c.status = 'new'),
          'contacted', (select count(*) from cur c where c.project_id is not distinct from p.id and c.status not in ('new', 'junk')),
          'followups_due', (select count(*) from scoped s where s.project_id is not distinct from p.id
                              and s.status not in ('booked', 'lost', 'junk') and s.next_follow_up <= v_eod),
          'visits', (select count(*) from cur c where c.project_id is not distinct from p.id
                       and c.status in ('site_visit_scheduled', 'site_visit_done', 'negotiation', 'booked')),
          'booked', (select count(*) from cur c where c.project_id is not distinct from p.id and c.status = 'booked'),
          'top_source', (select c.source from cur c where c.project_id is not distinct from p.id
                           group by c.source order by count(*) desc limit 1)
        ) as x
        from (
          select id from projects where workspace_id = p_workspace
            and (v_proj is null or id = v_proj) and not v_noproj
          union
          select distinct project_id from cur
        ) p left join projects pr on pr.id = p.id
      ) t where (x->>'leads')::int > 0 or (x->>'followups_due')::int > 0 or x->>'id' is not null
    ), '[]'::jsonb),
    'trend', (
      select coalesce(jsonb_agg(jsonb_build_object('bucket', b, 'label', to_char(b at time zone tz, case when v_unit = 'month' then 'Mon YY' else 'FMDD Mon' end), 'counts', counts) order by b), '[]'::jsonb)
      from (
        select b, jsonb_build_object(
          'meta', count(s.id) filter (where s.source = 'meta'),
          'google', count(s.id) filter (where s.source = 'google'),
          'website', count(s.id) filter (where s.source = 'website'),
          'portal', count(s.id) filter (where s.source = 'portal'),
          'whatsapp', count(s.id) filter (where s.source = 'whatsapp'),
          'other', count(s.id) filter (where s.source not in ('meta', 'google', 'website', 'portal', 'whatsapp'))) as counts
        from generate_series(v_tfrom, v_to - interval '1 second', v_step) b
        left join scoped s on s.created_at >= b and s.created_at < b + v_step and s.created_at < v_to
        group by b
      ) tb
    ),
    'trend_unit', v_unit,
    'sources', coalesce((
      select jsonb_agg(o order by (o->>'leads')::int desc) from (
        select jsonb_build_object(
          'source', source, 'leads', count(*),
          'contacted', count(*) filter (where status not in ('new', 'junk')),
          'visits', count(*) filter (where status in ('site_visit_scheduled', 'site_visit_done', 'negotiation', 'booked')),
          'booked', count(*) filter (where status = 'booked'),
          'junk', count(*) filter (where status = 'junk')) as o
        from cur group by source
      ) so
    ), '[]'::jsonb),
    'attention', jsonb_build_object(
      'overdue', (select count(*) from scoped where status not in ('booked', 'lost', 'junk') and next_follow_up < v_now),
      'due_today', (select count(*) from scoped where status not in ('booked', 'lost', 'junk') and next_follow_up >= v_now and next_follow_up <= v_eod),
      'untouched', (select count(*) from scoped where status = 'new' and created_at < v_now - interval '1 hour'),
      'items', coalesce((select jsonb_agg(i) from (select i from (
          (select jsonb_build_object('id', s.id, 'name', coalesce(s.name, 'Unknown'), 'phone', s.phone, 'kind', 'overdue',
                  'at', s.next_follow_up, 'project', pr.name, 'ord', '1') i
             from scoped s left join projects pr on pr.id = s.project_id
            where s.status not in ('booked', 'lost', 'junk') and s.next_follow_up < v_now order by s.next_follow_up limit 6)
          union all
          (select jsonb_build_object('id', s.id, 'name', coalesce(s.name, 'Unknown'), 'phone', s.phone, 'kind', 'untouched',
                  'at', s.created_at, 'project', pr.name, 'ord', '2')
             from scoped s left join projects pr on pr.id = s.project_id
            where s.status = 'new' and s.created_at < v_now - interval '1 hour' order by s.created_at limit 6)
          union all
          (select jsonb_build_object('id', s.id, 'name', coalesce(s.name, 'Unknown'), 'phone', s.phone, 'kind', 'today',
                  'at', s.next_follow_up, 'project', pr.name, 'ord', '3')
             from scoped s left join projects pr on pr.id = s.project_id
            where s.status not in ('booked', 'lost', 'junk') and s.next_follow_up >= v_now and s.next_follow_up <= v_eod
            order by s.next_follow_up limit 6)
        ) q order by i->>'ord', i->>'at' limit 6) q2), '[]'::jsonb)
    ),
    'team', case when v_user is not null then '[]'::jsonb else coalesce((
      select jsonb_agg(t order by (t->>'booked')::int desc, (t->>'visits')::int desc, (t->>'leads')::int desc) from (
        select jsonb_build_object(
          'user_id', m.user_id, 'name', coalesce(nullif(pf.full_name, ''), pf.email, 'Member'),
          'leads', (select count(*) from cur c where c.assigned_to = m.user_id),
          'contacted', (select count(*) from cur c where c.assigned_to = m.user_id and c.status not in ('new', 'junk')),
          'calls', (select count(*) from lead_activities a where a.workspace_id = p_workspace and a.actor_id = m.user_id
                      and a.type = 'call' and a.created_at >= v_from and a.created_at < v_to
                      and (v_proj is null and not v_noproj or a.lead_id in (select id from scoped))),
          'visits', (select count(*) from cur c where c.assigned_to = m.user_id
                       and c.status in ('site_visit_scheduled', 'site_visit_done', 'negotiation', 'booked')),
          'booked', (select count(*) from cur c where c.assigned_to = m.user_id and c.status = 'booked'),
          'first_contact_min', (select round(percentile_cont(0.5) within group (order by greatest(f.m, 0)))::int
                                  from ftm f where f.is_cur and f.assigned_to = m.user_id)
        ) t
        from workspace_members m left join profiles pf on pf.id = m.user_id
        where m.workspace_id = p_workspace
      ) z where (t->>'leads')::int > 0 or (t->>'calls')::int > 0
    ), '[]'::jsonb) end,
    'quality', (select jsonb_build_object(
        'hot', count(*) filter (where ai_score = 'hot'),
        'warm', count(*) filter (where ai_score = 'warm'),
        'cold', count(*) filter (where ai_score = 'cold'),
        'unscored', count(*) filter (where ai_score is null)) from cur)
  ) into r;
  return r;
end $$;

revoke all on function public.workspace_overview(uuid, text, text, uuid, date, date) from public, anon;
grant execute on function public.workspace_overview(uuid, text, text, uuid, date, date) to authenticated;
