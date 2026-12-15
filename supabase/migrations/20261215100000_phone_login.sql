-- Phone (OTP) login: accounts may have a phone and no email.

-- 1. Profiles: email optional, verified phone kept in sync from auth.users
alter table public.profiles alter column email drop not null;
alter table public.profiles add column if not exists phone text;
create index if not exists profiles_phone_idx on public.profiles (phone);

-- auth.users.phone is stored as digits without "+"; profiles keep "+<digits>"
create or replace function public.auth_phone(p text) returns text
language sql immutable as $$ select case when coalesce(p, '') = '' then null else '+' || regexp_replace(p, '\D', '', 'g') end $$;

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, phone, full_name)
  values (new.id, new.email,
          case when new.phone_confirmed_at is not null then public.auth_phone(new.phone) end,
          nullif(coalesce(new.raw_user_meta_data->>'full_name', split_part(coalesce(new.email, ''), '@', 1)), ''))
  on conflict (id) do nothing;
  return new;
end $$;

-- keep profiles in step when a user verifies a new phone or changes email
create or replace function public.handle_user_contact_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.profiles set
    email = new.email,
    phone = case when new.phone_confirmed_at is not null then public.auth_phone(new.phone) else null end
  where id = new.id;
  return new;
end $$;
drop trigger if exists on_auth_user_contact_change on auth.users;
create trigger on_auth_user_contact_change
  after update of email, phone, phone_confirmed_at on auth.users
  for each row execute function public.handle_user_contact_change();

-- users may edit their own name, but email/phone only change through verified sign-in
create or replace function public.profiles_protect_contact() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and (new.email is distinct from old.email or new.phone is distinct from old.phone) then
    new.email := old.email; new.phone := old.phone;
  end if;
  return new;
end $$;
drop trigger if exists profiles_protect_contact on public.profiles;
create trigger profiles_protect_contact before update on public.profiles
  for each row execute function public.profiles_protect_contact();

-- 2. Invites: by email or by mobile number
alter table public.workspace_invites alter column email drop not null;
alter table public.workspace_invites add column if not exists phone text;
alter table public.workspace_invites drop constraint if exists workspace_invites_contact_chk;
alter table public.workspace_invites add constraint workspace_invites_contact_chk
  check (coalesce(email, '') <> '' or coalesce(phone ~ '^\+[0-9]{8,15}$', false));

create or replace function public.accept_invite(p_token text) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_inv   workspace_invites;
  v_email text;
  v_phone text;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  select email, case when phone_confirmed_at is not null then public.auth_phone(phone) end
    into v_email, v_phone from auth.users where id = auth.uid();

  select * into v_inv from workspace_invites where token = p_token and accepted_at is null;
  if not found then raise exception 'Invite not found or already used'; end if;

  if not ((v_inv.email is not null and lower(v_inv.email) = lower(coalesce(v_email, '')))
       or (v_inv.phone is not null and v_inv.phone = coalesce(v_phone, ''))) then
    raise exception 'This invite was sent to %. Sign in with that %.',
      coalesce(v_inv.email, v_inv.phone), case when v_inv.email is not null then 'email' else 'mobile number' end;
  end if;

  insert into profiles (id, email, phone) values (auth.uid(), v_email, v_phone) on conflict (id) do nothing;
  insert into workspace_members (workspace_id, user_id, role)
  values (v_inv.workspace_id, auth.uid(), v_inv.role)
  on conflict (workspace_id, user_id) do update set role = excluded.role;
  update workspace_invites set accepted_at = now() where id = v_inv.id;
  return v_inv.workspace_id;
end $$;
