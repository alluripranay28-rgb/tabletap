-- Preserve queue claiming, delivery deduplication and subscription isolation.
-- Use recipient's real staff dashboard instead of unimplemented detail routes.
-- Add only the existing operational notification fields to the push preview.
CREATE OR REPLACE FUNCTION public.claim_push_batch(p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'app', 'extensions'
AS $function$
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
           'body', left(coalesce(nullif(concat_ws(' · ',
  case when nullif(btrim(coalesce(n.payload->>'table_number',n.payload->>'table_label')), '') is not null then 'Table ' || coalesce(n.payload->>'table_number',n.payload->>'table_label') end,
  (case n.event_key
  when 'order.placed' then coalesce(nullif(concat_ws(' · ',
    case when nullif(btrim(n.payload->>'order_number'),'') is not null then 'Order ' || (n.payload->>'order_number') end,
    case when nullif(btrim(n.payload->>'item_count'),'') is not null then 'Items: ' || (n.payload->>'item_count') end),''),n.body)
  when 'order.additional' then coalesce(nullif(concat_ws(' · ',
    case when nullif(btrim(n.payload->>'order_number'),'') is not null then 'Order ' || (n.payload->>'order_number') end,
    case when nullif(btrim(n.payload->>'item_count'),'') is not null then 'Additional items: ' || (n.payload->>'item_count') end),''),n.body)
  when 'item.ready' then coalesce(nullif(btrim(n.payload->>'food_item'),''), n.body, 'Food ready for pickup')
  when 'service.requested' then coalesce(nullif(replace(btrim(n.payload->>'request_type'),'_',' '),''), nullif(btrim(n.body),''), 'Customer requested assistance')
  when 'bill.requested' then coalesce(nullif(btrim(n.body),''), 'Customer requested the bill')
  when 'table.cleaning' then coalesce(nullif(btrim(n.body),''), 'Please clean the table')
  when 'payment.verified' then coalesce(nullif(btrim(n.body),''), 'Payment verified')
  else n.body end)),''),n.body),500),
           'priority', n.priority,
           'deep_link', case
 when n.event_key in ('order.placed','order.additional','order.cancelled','item.ready','service.requested','service.unattended','bill.requested','payment.verify_upi','payment.cash_requested','payment.verified','table.cleaning','table.assigned','approval.requested')
      or nullif(btrim(n.deep_link),'') is null
      or n.deep_link ~ '^/(kitchen/orders|waiter/(pickup|requests|tables)|cashier/(payments|cash|sessions)|owner/approvals)/'
 then case recipient.role::text when 'owner' then '/owner' when 'manager' then '/manager' when 'cashier' then '/cashier' when 'kitchen' then '/kitchen' when 'waiter' then '/waiter' else '/' end
 else n.deep_link end,
           'event_key', n.event_key,
           'devices', (
             select coalesce(jsonb_agg(jsonb_build_object(
                      'id', s.id, 'endpoint', s.endpoint, 'platform', s.platform,
                      'p256dh', s.p256dh, 'auth', s.auth_secret)), '[]'::jsonb)
               from push_subscriptions s
              where s.staff_id = n.recipient_staff_id
                and s.restaurant_id = n.restaurant_id
                and s.is_active
                and (s.muted_until is null or s.muted_until <= now())
                and ((s.platform = 'android' and s.p256dh is null and s.auth_secret is null)
                  or (s.platform in ('web','ios') and s.p256dh is not null and s.auth_secret is not null))
           ))), '[]'::jsonb)
    into v_out
    from moved m join notifications n on n.id = m.notification_id
    left join public.staff recipient on recipient.id = n.recipient_staff_id
      and recipient.restaurant_id = n.restaurant_id;

  return v_out;
end;
$function$
;
revoke all on function public.claim_push_batch(integer) from public, authenticated, anon;
grant execute on function public.claim_push_batch(integer) to service_role;
