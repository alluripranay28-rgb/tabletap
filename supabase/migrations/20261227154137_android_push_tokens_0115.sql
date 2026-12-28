-- Preserve existing RPC permissions and web push compatibility.
create or replace function public.claim_push_batch(p_limit integer default 50)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare v_out jsonb;
begin
  update notification_deliveries d
     set status = 'skipped', error_code = 'seen',
         error_detail = 'read on the screen before the push went'
    from notifications n
   where n.id = d.notification_id
     and d.channel = 'web_push'
     and d.status = 'queued'
     and (n.read_at is not null or n.acknowledged_at is not null
          or n.dismissed_at is not null);

  with claimed as (
    select d.id
      from notification_deliveries d
     where d.channel = 'web_push' and d.status = 'queued'
     order by d.queued_at
     limit greatest(1, least(p_limit, 500))
     -- Two workers must not pick the same row. The lock is held for this
     -- statement only, which is enough because the update below moves the
     -- row out of 'queued' before the lock goes.
       for update skip locked
  ), moved as (
    update notification_deliveries d
       set status = 'sending', attempt = d.attempt + 1
      from claimed c where d.id = c.id
      returning d.id, d.notification_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'delivery_id', m.id,
           'title', n.title,
           'body', n.body,
           'priority', n.priority,
           'deep_link', n.deep_link,
           'event_key', n.event_key,
           'devices', (
             select coalesce(jsonb_agg(jsonb_build_object(
                      'id', s.id, 'endpoint', s.endpoint, 'platform', s.platform,
                      'p256dh', s.p256dh, 'auth', s.auth_secret)), '[]'::jsonb)
               from push_subscriptions s
              where s.staff_id = n.recipient_staff_id
                and s.is_active
                and s.restaurant_id = n.restaurant_id
                and ((s.platform = 'android' and s.p256dh is null and s.auth_secret is null) or (s.p256dh is not null and s.auth_secret is not null))
                and (s.muted_until is null or s.muted_until <= now())
           ))), '[]'::jsonb)
    into v_out
    from moved m join notifications n on n.id = m.notification_id;

  return v_out;
end;
$function$;

create or replace function public.save_push_subscription(
  p_endpoint     text,
  p_p256dh       text,
  p_auth         text,
  p_device_label text default null,
  p_platform     text default 'web'
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; v_id uuid;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null then
    raise exception 'only staff can register a device for notifications'
      using errcode = 'insufficient_privilege';
  end if;
  if p_endpoint is null or length(p_endpoint) = 0 or p_platform is null or p_platform not in ('web','android','ios') or ((p_p256dh is null or p_auth is null) and not (p_platform = 'android' and p_p256dh is null and p_auth is null)) then
    raise exception 'a subscription needs its endpoint and both keys'
      using errcode = 'invalid_parameter_value';
  end if;

  -- The endpoint is unique across the table, so the same browser
  -- re-subscribing updates its row rather than making a second one. It can
  -- also change hands: a shared tablet logged in as somebody else must end
  -- up pointing at that somebody, which is why staff_id is in the update.
  insert into push_subscriptions (restaurant_id, staff_id, platform, endpoint,
                                  p256dh, auth_secret, device_label)
  values (cs.restaurant_id, cs.staff_id, p_platform, p_endpoint,
          p_p256dh, p_auth, p_device_label)
  on conflict (endpoint) do update
     set staff_id = excluded.staff_id,
         restaurant_id = excluded.restaurant_id,
         platform = excluded.platform,
         muted_until = case when push_subscriptions.staff_id = excluded.staff_id then push_subscriptions.muted_until else null end,
         p256dh = excluded.p256dh,
         auth_secret = excluded.auth_secret,
         device_label = coalesce(excluded.device_label, push_subscriptions.device_label),
         is_active = true, failure_count = 0, updated_at = now()
  returning id into v_id;

  return jsonb_build_object('subscription_id', v_id);
end;
$function$;
