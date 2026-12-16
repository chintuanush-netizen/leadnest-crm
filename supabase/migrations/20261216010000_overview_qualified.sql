-- "Qualified" status: show it as a funnel step in Overview (patches workspace_overview in place)
do $do$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p
   where p.proname = 'workspace_overview' and p.pronamespace = 'public'::regnamespace;
  if position('''qualified''' in d) = 0 then
    d := replace(d, $x$'visit_scheduled', count(*) filter$x$,
      $x$'qualified', count(*) filter (where status in ('qualified', 'site_visit_scheduled', 'site_visit_done', 'negotiation', 'booked')),
        'visit_scheduled', count(*) filter$x$);
    execute d;
  end if;
end $do$;
