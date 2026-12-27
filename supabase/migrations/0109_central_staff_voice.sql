-- Platform-owned recordings; tenant-owned routing switches; personal playback.
alter table staff add column sound_volume numeric(3,2) not null default 1 check (sound_volume between 0 and 1);
grant update (sound_volume) on staff to authenticated;

-- Existing self-update and management policies still govern other staff fields.
create function app.guard_personal_sound() returns trigger language plpgsql set search_path = public, app as $$
begin
  if auth.uid() is not null and auth.uid() is distinct from old.auth_user_id
    and (new.sound_enabled,new.sound_language,new.sound_volume) is distinct from
        (old.sound_enabled,old.sound_language,old.sound_volume) then
    raise exception 'Only the staff member can change personal sound preferences';
  end if;
  return new;
end $$;
create trigger staff_personal_sound before update on staff for each row execute function app.guard_personal_sound();

drop policy voice_clips_admin_write on voice_clips;
create policy voice_clips_admin_write on voice_clips for all to authenticated
  using (app.is_super_admin()) with check (app.is_super_admin());
grant insert, update, delete on voice_clips to authenticated;
do $storage$ begin
  if exists (select 1 from information_schema.schemata where schema_name = 'storage') then
    drop policy if exists voice_clip_admin_write on storage.objects;
    create policy voice_clip_admin_write on storage.objects for all to authenticated
      using (bucket_id = 'voice-clips' and app.is_super_admin())
      with check (bucket_id = 'voice-clips' and app.is_super_admin());
  end if;
end $storage$;

create table restaurant_voice_settings (
  restaurant_id uuid primary key references restaurants(id) on delete cascade,
  is_enabled boolean not null default true
);
alter table restaurant_voice_settings enable row level security;
grant select on restaurant_voice_settings to authenticated;
create policy restaurant_voice_settings_read on restaurant_voice_settings for select to authenticated
  using (restaurant_id = app.current_restaurant_id() or app.is_super_admin());

-- Keep legacy values for rollback, but browser clients can no longer set
-- custom text, volume, language or audio URLs at restaurant level.
revoke insert, update, delete on voice_notification_configs from anon, authenticated;
create function set_restaurant_voice_enabled(p_enabled boolean) returns void
language plpgsql security definer set search_path = public, app as $$
declare v_restaurant uuid;
begin
  select restaurant_id into v_restaurant from app.current_staff() where role = 'owner';
  if v_restaurant is null or p_enabled is null then raise exception 'Owner required'; end if;
  insert into restaurant_voice_settings(restaurant_id,is_enabled) values(v_restaurant,p_enabled)
  on conflict(restaurant_id) do update set is_enabled=excluded.is_enabled;
end $$;
create function set_staff_voice_event(p_branch uuid,p_event text,p_role app.staff_role,p_enabled boolean)
returns uuid language plpgsql security definer set search_path = public, app as $$
declare v_restaurant uuid; v_id uuid;
begin
  select restaurant_id into v_restaurant from app.current_staff() where role = 'owner';
  if v_restaurant is null or p_enabled is null then raise exception 'Owner required'; end if;
  if not exists(select 1 from branches where id=p_branch and restaurant_id=v_restaurant)
     or not exists(select 1 from notification_events where key=p_event and p_role=any(target_roles)) then
    raise exception 'Invalid branch, event or role';
  end if;
  insert into voice_notification_configs(restaurant_id,branch_id,event_key,target_role,is_enabled,message_template)
  values(v_restaurant,p_branch,p_event,p_role,p_enabled,'')
  on conflict(restaurant_id,branch_id,event_key,target_role) do update set is_enabled=excluded.is_enabled
  returning id into v_id;
  return v_id;
end $$;
revoke all on function set_restaurant_voice_enabled(boolean),set_staff_voice_event(uuid,text,app.staff_role,boolean) from public,anon;
grant execute on function set_restaurant_voice_enabled(boolean),set_staff_voice_event(uuid,text,app.staff_role,boolean) to authenticated;

-- Recheck the recipient, current preference, owner switches and freshness
-- immediately before playback. Resolve the table from trusted tenant data.
create function staff_voice_context(p_notification uuid)
returns table(language text,volume numeric,table_label text)
language sql stable security definer set search_path = public, app as $$
  select s.sound_language,s.sound_volume,
    coalesce(t.label, n.payload->>'table_number',n.payload->>'table_label','')
  from notifications n
  join staff s on s.id=n.recipient_staff_id and s.auth_user_id=auth.uid()
    and s.is_active and s.restaurant_id=n.restaurant_id
    and (s.branch_id is null or s.branch_id=n.branch_id)
  left join restaurant_voice_settings r on r.restaurant_id=n.restaurant_id
  left join dining_sessions d on d.id=n.session_id and d.restaurant_id=n.restaurant_id and d.branch_id=n.branch_id
  left join restaurant_tables t on t.id=coalesce(n.table_id,d.table_id)
    and t.restaurant_id=n.restaurant_id and t.branch_id=n.branch_id
  where n.id=p_notification and s.sound_enabled and s.sound_volume>0
    and coalesce(r.is_enabled,true)
    and coalesce((select c.is_enabled from voice_notification_configs c
      where c.restaurant_id=n.restaurant_id and c.event_key=n.event_key and c.target_role=s.role
        and (c.branch_id=n.branch_id or c.branch_id is null)
      order by (c.branch_id is not null) desc,c.updated_at desc,c.id limit 1),true)
    and n.read_at is null and n.acknowledged_at is null and n.dismissed_at is null
    and (n.expires_at is null or n.expires_at>now())
    and n.created_at between now()-interval '2 minutes' and now()+interval '30 seconds';
$$;
revoke all on function staff_voice_context(uuid) from public,anon;
grant execute on function staff_voice_context(uuid) to authenticated;

-- Non-table alerts (stock, approvals) can play event-only recordings.
-- A supplied table label still requires a complete table + event pair.
create or replace function app.voice_announcement(p_event_key text,p_table_label text,p_language text default 'en')
returns table(seq smallint,kind text,audio_url text,transcript text)
language sql stable security definer set search_path = public, app as $$
  with wanted(seq,kind,key,required) as (
    values (1::smallint,'prefix','default',false),
           (2::smallint,'table',nullif(p_table_label,''),true),
           (3::smallint,'event',p_event_key,true),
           (4::smallint,'suffix','default',false)
  ), found as (
    select w.seq,w.kind,w.required,c.audio_url,c.transcript from wanted w
    left join voice_clips c on c.kind=w.kind and c.language=p_language and c.clip_key=w.key and c.is_active
    where w.kind<>'table' or w.key is not null
  )
  select f.seq,f.kind,f.audio_url,f.transcript from found f
  where f.audio_url is not null and not exists(select 1 from found g where g.required and g.audio_url is null)
  order by f.seq;
$$;
