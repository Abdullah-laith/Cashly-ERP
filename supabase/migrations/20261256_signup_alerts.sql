-- An email to the system owner the moment a store signs up.
-- The database sends it itself: GitHub's timer only runs every few hours, so that path stays as a backup.
-- The Resend key lives in Vault under the name resend_api_key; it is never in this repository or in a log.
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

create table public.signup_alerts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  attempts int not null default 0,
  request_id bigint,
  requested_at timestamptz,
  sent_at timestamptz,
  last_error text
);
alter table public.signup_alerts enable row level security;
revoke all on public.signup_alerts from anon, authenticated;

-- Reads the answers to earlier requests, then sends whatever is still waiting. Safe to run at any time:
-- the idempotency key makes Resend ignore a repeat of the same alert.
create function public.push_signup_alerts() returns void
language plpgsql security definer set search_path = '' as $$
declare api_key text; inbox jsonb; alert record; person text; test boolean; title text; body text; request bigint;
begin
  update public.signup_alerts s set request_id = null,
    sent_at = case when r.status_code between 200 and 299 then now() end,
    last_error = case when r.status_code between 200 and 299 then null else coalesce(r.status_code::text, left(r.error_msg, 200), 'timeout') end
  from net._http_response r where r.id = s.request_id and s.sent_at is null;
  update public.signup_alerts set request_id = null, last_error = 'no answer'
  where sent_at is null and request_id is not null and requested_at < now() - interval '10 minutes';

  select decrypted_secret into api_key from vault.decrypted_secrets where name = 'resend_api_key';
  select jsonb_agg(u.email) into inbox from public.user_profiles p join auth.users u on u.id = p.id where p.is_super_admin;
  if nullif(trim(api_key), '') is null or inbox is null then return; end if;

  for alert in select s.user_id, s.created_at, u.raw_user_meta_data ->> 'full_name' full_name, coalesce(p.is_super_admin, false) own
    from public.signup_alerts s join auth.users u on u.id = s.user_id left join public.user_profiles p on p.id = s.user_id
    where s.sent_at is null and s.request_id is null and s.attempts < 30 and s.created_at > now() - interval '3 days'
    order by s.created_at limit 20 for update of s skip locked
  loop
    -- The name is typed by a stranger: no links, no markup, one short line.
    person := left(trim(regexp_replace(coalesce(alert.full_name, ''), '[[:cntrl:][:space:]<>&"/\\:.@]+', ' ', 'g')), 60);
    test := alert.own;
    title := case when test then 'تجربة إشعارات كاشلي' else 'حساب جديد في كاشلي' || coalesce(' · ' || nullif(person, ''), '') end;
    body := case when test then 'وصلتك هذه الرسالة، يعني إشعارات الحسابات الجديدة تعمل.'
      else 'انفتح حساب جديد في كاشلي.' || coalesce(' الاسم: ' || nullif(person, '') || '.', '') end;
    select net.http_post(
      url := 'https://api.resend.com/emails',
      headers := jsonb_build_object('Authorization', 'Bearer ' || trim(api_key), 'Content-Type', 'application/json',
        'Idempotency-Key', 'signup-' || alert.user_id || '-' || floor(extract(epoch from alert.created_at))),
      body := jsonb_build_object('from', 'Cashly <notifications@alerts.cashlyiq.com>', 'to', inbox, 'subject', title,
        'text', body || E'\n\n' || 'الوقت: ' || to_char(alert.created_at at time zone 'Asia/Baghdad', 'YYYY-MM-DD HH24:MI') || E'\n'
          || 'الهاتف وباقي التفاصيل في صفحة الاشتراكات:' || E'\n' || 'https://cashlyiq.com/dashboard/admin',
        'html', '<div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;font-size:16px;line-height:1.7;color:#18181b"><p style="margin:0 0 12px"><b>'
          || body || '</b></p><p style="margin:0 0 12px">الوقت: <bdi dir="ltr">' || to_char(alert.created_at at time zone 'Asia/Baghdad', 'YYYY-MM-DD HH24:MI')
          || '</bdi></p><p style="margin:0">الهاتف وباقي التفاصيل في <a href="https://cashlyiq.com/dashboard/admin">صفحة الاشتراكات</a>.</p></div>'),
      timeout_milliseconds := 15000) into request;
    update public.signup_alerts set request_id = request, requested_at = now(), attempts = attempts + 1 where user_id = alert.user_id;
  end loop;
end $$;

-- Runs after provision_new_account (triggers fire in name order). Nothing here may ever stop a sign-up.
create function public.queue_signup_alert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if 'true' in (coalesce(new.raw_app_meta_data ->> 'staff', ''), coalesce(new.raw_user_meta_data ->> 'staff', '')) then return new; end if;
  begin
    insert into public.signup_alerts(user_id) values (new.id) on conflict do nothing;
    begin
      perform public.push_signup_alerts();
    exception when others then raise warning 'signup alert waits for the next run: %', sqlerrm;
    end;
  exception when others then raise warning 'signup alert was not queued: %', sqlerrm;
  end;
  return new;
end $$;
create trigger queue_signup_alert after insert on auth.users for each row execute function public.queue_signup_alert();

-- For the subscriptions page: is the key in place, and did the last alert arrive?
create function public.signup_alert_status(p_test boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform public.assert_super_admin();
  if p_test then
    insert into public.signup_alerts(user_id) values (auth.uid())
    on conflict (user_id) do update set created_at = now(), attempts = 0, request_id = null, requested_at = null, sent_at = null, last_error = null
      where public.signup_alerts.created_at < now() - interval '30 seconds';
  end if;
  perform public.push_signup_alerts();
  return jsonb_build_object(
    'ready', exists (select from vault.decrypted_secrets where name = 'resend_api_key' and nullif(trim(decrypted_secret), '') is not null),
    'waiting', (select count(*) from public.signup_alerts where sent_at is null and created_at > now() - interval '3 days'),
    'last_sent', (select max(sent_at) from public.signup_alerts),
    'error', (select last_error from public.signup_alerts where sent_at is null and last_error is not null order by created_at desc limit 1));
end $$;

revoke all on function public.push_signup_alerts(), public.queue_signup_alert(), public.signup_alert_status(boolean) from public, anon, authenticated;
grant execute on function public.signup_alert_status(boolean) to authenticated;

select cron.schedule('signup-alerts', '*/5 * * * *',
  $$select public.push_signup_alerts(); delete from cron.job_run_details where end_time < now() - interval '7 days';$$);
