-- Native voice uses the same eligibility and clip resolution as staff_voice_delivery.
-- The worker alone may ask about a claimed delivery; ordinary push remains unchanged.
create or replace function public.native_voice_delivery(p_delivery_id bigint)
returns jsonb language sql stable security definer set search_path = public, app as $$
  select jsonb_build_object(
    'staff_id',s.id,'notification_id',n.id,
    'expires_ms',floor(extract(epoch from least(n.created_at+interval '2 minutes',coalesce(n.expires_at,n.created_at+interval '2 minutes')))*1000),
    'language',s.sound_language,'volume',s.sound_volume,'event_key',n.event_key,'title',n.title,
    'table_label',coalesce(t.label,n.payload->>'table_number',n.payload->>'table_label',''),
    'clips',coalesce((select jsonb_agg(a.audio_url order by a.seq) from app.voice_announcement(n.event_key,coalesce(t.label,n.payload->>'table_number',n.payload->>'table_label',''),s.sound_language) a),'[]'::jsonb),
    'devices',eligible.ids)
  from notification_deliveries nd
  join notifications n on n.id=nd.notification_id
  join staff s on s.id=n.recipient_staff_id and s.is_active and s.restaurant_id=n.restaurant_id
    and (s.branch_id is null or s.branch_id=n.branch_id)
  left join restaurant_voice_settings r on r.restaurant_id=n.restaurant_id
  left join dining_sessions d on d.id=n.session_id and d.restaurant_id=n.restaurant_id and d.branch_id=n.branch_id
  left join restaurant_tables t on t.id=coalesce(n.table_id,d.table_id) and t.restaurant_id=n.restaurant_id and t.branch_id=n.branch_id
  cross join lateral (select jsonb_agg(ps.id) as ids from push_subscriptions ps
    where ps.staff_id=s.id and ps.restaurant_id=n.restaurant_id and ps.is_active
      and ps.platform='android' and ps.device_label='TableTap Business Voice v1'
      and ps.p256dh is null and ps.auth_secret is null
      and (ps.muted_until is null or ps.muted_until<=now())) eligible
  where nd.id=p_delivery_id and nd.channel='web_push' and nd.status='sending'
    and eligible.ids is not null and s.sound_enabled and s.sound_volume>0
    and coalesce(r.is_enabled,true)
    and coalesce((select c.is_enabled from voice_notification_configs c
      where c.restaurant_id=n.restaurant_id and c.event_key=n.event_key and c.target_role=s.role
        and (c.branch_id=n.branch_id or c.branch_id is null)
      order by (c.branch_id is not null) desc,c.updated_at desc,c.id limit 1),true)
    and n.read_at is null and n.acknowledged_at is null and n.dismissed_at is null
    and (n.expires_at is null or n.expires_at>now())
    and n.created_at between now()-interval '2 minutes' and now()+interval '30 seconds';
$$;
revoke all on function public.native_voice_delivery(bigint) from public,anon,authenticated;
grant execute on function public.native_voice_delivery(bigint) to service_role;
