-- A single authorized read per event. Keep both previous RPCs for compatibility
-- with staff tabs that were open before the release and for rollback.
create function staff_voice_delivery(p_notification uuid)
returns table(language text, volume numeric, table_label text, event_key text, title text, clips jsonb)
language sql stable security definer set search_path = public, app as $$
  select c.language,c.volume,c.table_label,n.event_key,n.title,
    coalesce((select jsonb_agg(jsonb_build_object('seq',a.seq,'audio_url',a.audio_url) order by a.seq)
      from app.voice_announcement(n.event_key,c.table_label,c.language) a),'[]'::jsonb)
  from staff_voice_context(p_notification) c
  join notifications n on n.id=p_notification;
$$;
revoke all on function staff_voice_delivery(uuid) from public,anon;
grant execute on function staff_voice_delivery(uuid) to authenticated;
