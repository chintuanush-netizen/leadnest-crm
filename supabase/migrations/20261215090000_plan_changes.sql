-- Plan changes: a downgrade / cycle switch / renewal bought while a plan is still paid
-- starts at the end of the paid period; it waits here until Razorpay starts charging it.
alter table public.workspaces add column if not exists pending_plan jsonb;
comment on column public.workspaces.pending_plan is
  '{tier, cycle, starts_at, subscription_id, amount} of a paid-for plan that starts when the current period ends';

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
          or new.pending_plan is distinct from old.pending_plan
          or new.extra_seats is distinct from old.extra_seats) then
    raise exception 'Plan and billing details can only be changed by Leadnest';
  end if;
  return new;
end $$;
