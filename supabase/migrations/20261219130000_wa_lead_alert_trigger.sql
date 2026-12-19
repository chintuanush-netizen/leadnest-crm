-- New/assigned lead -> WhatsApp alert (wa-lead-alert) for everyone with a saved number,
-- and the Android push (push-new-lead) when any phone has the app.
create or replace function public.notify_push(p_lead uuid, p_kind text, p_actor uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_secret text := (select decrypted_secret from vault.decrypted_secrets where name = 'autoscore_cron_secret');
  v_body jsonb := jsonb_build_object('lead_id', p_lead, 'kind', p_kind, 'actor', p_actor);
begin
  begin
    if exists (select 1 from profiles where whatsapp_new_leads and wa_alert_phone is not null) then
      perform net.http_post(
        url := 'https://iwsqynaeiantomtfbbqo.supabase.co/functions/v1/wa-lead-alert',
        headers := jsonb_build_object('content-type', 'application/json', 'x-cron-secret', v_secret),
        body := v_body, timeout_milliseconds := 10000);
    end if;
  exception when others then null;
  end;
  begin
    if exists (select 1 from push_tokens limit 1) then
      perform net.http_post(
        url := 'https://iwsqynaeiantomtfbbqo.supabase.co/functions/v1/push-new-lead',
        headers := jsonb_build_object('content-type', 'application/json', 'x-cron-secret', v_secret),
        body := v_body, timeout_milliseconds := 10000);
    end if;
  exception when others then null;
  end;
end $$;
revoke execute on function public.notify_push(uuid, text, uuid) from public, anon, authenticated;
