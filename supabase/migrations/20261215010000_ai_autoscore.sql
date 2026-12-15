-- Automatic AI scoring of new leads every 5 minutes (edge function "ai-autoscore").
alter table public.workspaces add column if not exists ai_autoscore boolean not null default true;

create extension if not exists pg_net;
create extension if not exists pg_cron;

-- Random secret shared by the scheduler and the function, kept in the vault.
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'autoscore_cron_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'autoscore_cron_secret', 'Header secret for the ai-autoscore cron job');
  end if;
end $$;

create or replace function public.check_cron_secret(p_secret text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from vault.decrypted_secrets where name = 'autoscore_cron_secret' and decrypted_secret = p_secret);
$$;
revoke execute on function public.check_cron_secret(text) from public, anon, authenticated;
grant execute on function public.check_cron_secret(text) to service_role;

select cron.unschedule('ai-autoscore') where exists (select 1 from cron.job where jobname = 'ai-autoscore');
select cron.schedule('ai-autoscore', '*/5 * * * *', $$
  select net.http_post(
    url := 'https://iwsqynaeiantomtfbbqo.supabase.co/functions/v1/ai-autoscore',
    headers := jsonb_build_object('content-type', 'application/json',
      'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'autoscore_cron_secret')),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  );
$$);
