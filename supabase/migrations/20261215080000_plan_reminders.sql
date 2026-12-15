-- Daily plan/trial reminder emails (edge function "plan-reminders", 10:00 IST)
create table if not exists public.plan_reminders (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null,              -- d3, d1, d0, ended
  end_date date not null,
  sent_at timestamptz not null default now(),
  recipients text[] not null default '{}',
  primary key (workspace_id, kind, end_date)
);
alter table public.plan_reminders enable row level security;

select cron.unschedule('plan-reminders') where exists (select 1 from cron.job where jobname = 'plan-reminders');
select cron.schedule('plan-reminders', '30 4 * * *', $$
  select net.http_post(
    url := 'https://iwsqynaeiantomtfbbqo.supabase.co/functions/v1/plan-reminders',
    headers := jsonb_build_object('content-type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'autoscore_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
$$);
