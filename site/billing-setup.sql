-- ELEV8 Trading Journal: paid plans through Whop. Journal (monthly), or Journal + Premium Discord (monthly).
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run again.
-- Needs site/supabase-setup.sql to have been run first (it makes app_config and the trades table).
--
-- Who can add, edit and delete trades once billing is switched on:
--   * everyone who signed up before launch (founding members, free for good);
--   * new accounts for 7 days after sign-up (the free trial, no card);
--   * anyone with a journal plan on Whop that's paid up (or within 3 days of a failed payment);
--   * anyone you mark as comped in the billing table.
-- Everyone else is read-only: they can still sign in, see and export every trade.
-- While billing is switched off, nothing changes for anyone (except tester emails, below).

-- 1a. Hand-set overrides per account: free access (comped) or a different trial end. Only the server
--     and the SQL Editor write here. (Older versions of this file also kept Stripe columns here; unused now.)
create table if not exists public.billing (
  user_id uuid primary key references auth.users on delete cascade,
  comped boolean not null default false,   -- set true by hand to give someone free access
  trial_ends_at timestamptz,               -- optional override of "sign-up + 7 days" (handy for testing)
  updated_at timestamptz not null default now()
);
alter table public.billing enable row level security;
revoke all on public.billing from anon, authenticated;
grant usage on schema public to service_role;
grant select, insert, update, delete on public.billing to service_role;

-- 1b. One row per journal membership on Whop, written only by the whop-webhook function (service key).
--     user_id is set when the plan was bought from inside the app. Bought straight on Whop instead,
--     it's matched by email to a confirmed journal account with the same email, now or after they sign up.
create table if not exists public.whop_memberships (
  membership_id text primary key,          -- mem_...
  user_id uuid references auth.users on delete set null,
  whop_user_id text,
  email text,                              -- the buyer's Whop email, lower case
  plan text,                               -- journal, bundle (journal + Premium Discord), or mentorship (12 months)
  billing_interval text check (billing_interval in ('month', 'year')),
  status text,                             -- Whop: active, trialing, past_due, completed, canceled, expired...
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  manage_url text,                         -- the buyer's Whop billing page (card, payments, cancel)
  updated_at timestamptz not null default now()
);
alter table public.whop_memberships drop constraint if exists whop_memberships_plan_check;
alter table public.whop_memberships add constraint whop_memberships_plan_check check (plan in ('journal', 'bundle', 'mentorship'));
create index if not exists whop_memberships_user on public.whop_memberships (user_id);
create index if not exists whop_memberships_email on public.whop_memberships (email);
alter table public.whop_memberships enable row level security;
revoke all on public.whop_memberships from anon, authenticated;
grant select, insert, update, delete on public.whop_memberships to service_role;

-- The membership that counts for an account: a live one first, then the most recently changed.
create or replace function public.whop_membership_for(uid uuid)
returns table (membership_id text, plan text, billing_interval text, status text, current_period_end timestamptz,
               cancel_at_period_end boolean, manage_url text, live boolean)
language sql stable security definer set search_path = '' as $$
  with me as (select lower(u.email) as email, u.email_confirmed_at is not null as confirmed from auth.users u where u.id = uid)
  select w.membership_id, w.plan, w.billing_interval, w.status, w.current_period_end, w.cancel_at_period_end, w.manage_url,
         (w.status in ('active', 'trialing', 'past_due', 'completed')
          and (w.current_period_end is null or w.current_period_end > now() - interval '3 days')) as live
  from public.whop_memberships w, me
  where w.user_id = uid or (w.user_id is null and me.confirmed and w.email is not null and w.email = me.email)
  order by live desc, w.updated_at desc
  limit 1
$$;
revoke all on function public.whop_membership_for(uuid) from public, anon, authenticated;
grant execute on function public.whop_membership_for(uuid) to service_role;

-- 2. The switch. billing_enabled stays 'false' until launch day. Tester emails (comma-separated) get
--    the paid-plan experience early, as if billing were on, so you can try it with Whop sandbox test cards.
insert into public.app_config (key, value) values ('billing_enabled', 'false') on conflict (key) do nothing;
insert into public.app_config (key, value) values ('billing_testers', '') on conflict (key) do nothing;
-- billing_launch_at is set on launch day (see the bottom of this file). Accounts made before it keep access.

-- 3. Does this account have full access right now? Also says why, for the app's Plan & billing screen.
create or replace function public.billing_state(uid uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  enabled boolean; tester boolean; launch timestamptz; created timestamptz; email text;
  b public.billing%rowtype; w_plan text; w_int text; w_status text; w_end timestamptz; w_cancel boolean; w_url text; w_live boolean; trial_end timestamptz; paid boolean;
begin
  select u.created_at, lower(u.email) into created, email from auth.users u where u.id = uid;
  if created is null then return jsonb_build_object('access', false, 'reason', 'none', 'enabled', true); end if;
  select coalesce((select value from public.app_config where key = 'billing_enabled'), 'false') = 'true' into enabled;
  select email = any(string_to_array(replace(lower(coalesce((select value from public.app_config where key = 'billing_testers'), '')), ' ', ''), ','))
    into tester;
  select nullif((select value from public.app_config where key = 'billing_launch_at'), '')::timestamptz into launch;
  select * into b from public.billing where user_id = uid;
  select f.plan, f.billing_interval, f.status, f.current_period_end, f.cancel_at_period_end, f.manage_url, f.live
    into w_plan, w_int, w_status, w_end, w_cancel, w_url, w_live from public.whop_membership_for(uid) f;
  trial_end := coalesce(b.trial_ends_at, created + interval '7 days');
  paid := coalesce(w_live, false);
  return jsonb_build_object(
    'enabled', enabled or tester,
    'access', case
      when not (enabled or tester) then true
      when paid or coalesce(b.comped, false) then true
      when not tester and launch is not null and created < launch then true
      when now() < trial_end then true
      else false end,
    'reason', case
      when not (enabled or tester) then 'off'
      when paid then 'paid'
      when coalesce(b.comped, false) then 'comped'
      when not tester and launch is not null and created < launch then 'founder'
      when now() < trial_end then 'trial'
      else 'none' end,
    'trial_ends_at', trial_end,
    'plan', w_plan, 'interval', w_int, 'status', w_status,
    'period_end', w_end, 'cancel_at_period_end', coalesce(w_cancel, false),
    'has_customer', w_url is not null);
end $$;
revoke all on function public.billing_state(uuid) from public, anon, authenticated;

create or replace function public.has_access(uid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((public.billing_state(uid) ->> 'access')::boolean, false)
$$;
revoke all on function public.has_access(uuid) from public, anon;
grant execute on function public.has_access(uuid) to authenticated;

-- What the app calls to show the Plan & billing screen and the trial countdown.
create or replace function public.billing_status() returns jsonb
language sql stable security definer set search_path = '' as $$
  select public.billing_state(auth.uid())
$$;
revoke all on function public.billing_status() from public, anon;
grant execute on function public.billing_status() to authenticated;

-- 4. Read-only once access ends: reading (and so exporting) stays open, adding/editing/deleting trades
--    and uploading screenshots or certificates need access. Settings stay editable.
drop policy if exists "Own trades" on public.trades;
drop policy if exists "Own trades: read" on public.trades;
drop policy if exists "Own trades: add" on public.trades;
drop policy if exists "Own trades: edit" on public.trades;
drop policy if exists "Own trades: delete" on public.trades;
create policy "Own trades: read" on public.trades for select to authenticated using (auth.uid() = user_id);
create policy "Own trades: add" on public.trades for insert to authenticated
  with check (auth.uid() = user_id and public.has_access(auth.uid()));
create policy "Own trades: edit" on public.trades for update to authenticated
  using (auth.uid() = user_id and public.has_access(auth.uid())) with check (auth.uid() = user_id);
create policy "Own trades: delete" on public.trades for delete to authenticated
  using (auth.uid() = user_id and public.has_access(auth.uid()));

drop policy if exists "Own payout certificates: upload" on storage.objects;
create policy "Own payout certificates: upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'payout-certificates' and (storage.foldername(name))[1] = auth.uid()::text
              and public.has_access(auth.uid()));
drop policy if exists "Own payout certificates: replace" on storage.objects;
create policy "Own payout certificates: replace" on storage.objects for update to authenticated
  using (bucket_id = 'payout-certificates' and (storage.foldername(name))[1] = auth.uid()::text
         and public.has_access(auth.uid()))
  with check (bucket_id = 'payout-certificates' and (storage.foldername(name))[1] = auth.uid()::text);
-- Deleting your own files stays allowed (the app removes them when you delete your account).

-- 5. Deleting an account with a live plan would leave Whop charging for an account that's gone: stop and ask
--    the person to cancel first. (Same function as in supabase-setup.sql, with that one check added.)
create or replace function public.delete_my_account(really boolean default false)
returns boolean language plpgsql security definer set search_path = '' as $$
declare uid uuid := auth.uid();
begin
  if uid is null then raise exception 'Not signed in'; end if;
  if exists (select 1 from public.whop_membership_for(uid) w
             where w.live and w.status <> 'completed' and not w.cancel_at_period_end
               and w.plan <> 'mentorship') then -- paid once: nothing left to cancel
    raise exception 'You have a paid plan. Cancel it first in Settings › Plan & billing (Manage billing), then delete your account.';
  end if;
  if not really then return false; end if;
  delete from public.trades where user_id = uid;
  delete from public.journal_settings where user_id = uid;
  delete from public.bug_reports where user_id = uid;
  delete from auth.users where id = uid;
  return true;
end $$;
revoke all on function public.delete_my_account(boolean) from public, anon;
grant execute on function public.delete_my_account(boolean) to authenticated;

-- 6. Launch and switch-off in one step each, so the launch date and the switch can't get out of step.
--    Run from the SQL Editor only (nobody can call these through the app).
create or replace function public.launch_paid_plans() returns text
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.app_config (key, value) values ('billing_launch_at', now()::text) on conflict (key) do nothing;
  update public.app_config set value = 'true' where key = 'billing_enabled';
  return 'Paid plans are on. Accounts made before ' || (select value from public.app_config where key = 'billing_launch_at') || ' keep free access.';
end $$;
create or replace function public.pause_paid_plans() returns text
language plpgsql security definer set search_path = '' as $$
begin
  update public.app_config set value = 'false' where key = 'billing_enabled';
  return 'Paid plans are off: everyone has full access again. The launch date is kept.';
end $$;
revoke all on function public.launch_paid_plans() from public, anon, authenticated;
revoke all on function public.pause_paid_plans() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------
-- TESTING (before launch): put your test account's email in billing_testers, e.g.
--   update public.app_config set value = 'you+test@example.com' where key = 'billing_testers';
-- To see the read-only screen without waiting 7 days, end that account's trial now:
--   insert into public.billing (user_id, trial_ends_at)
--     select id, now() - interval '1 minute' from auth.users where email = 'you+test@example.com'
--   on conflict (user_id) do update set trial_ends_at = excluded.trial_ends_at;
--
-- LAUNCH DAY. Everyone who already has an account keeps access for good:
--   select public.launch_paid_plans();
--
-- Give someone free access:
--   insert into public.billing (user_id, comped) select id, true from auth.users where email = 'them@example.com'
--   on conflict (user_id) do update set comped = true;
-- Switch paid plans off again (everyone gets full access):  select public.pause_paid_plans();
