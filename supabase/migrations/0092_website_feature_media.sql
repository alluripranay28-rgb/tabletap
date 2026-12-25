-- 0092 — a feature can carry a picture too
--
-- website_solutions, website_testimonials and website_showcase could each
-- point at the media library; website_features could not, which is the one
-- place on the page where a picture does the most work. A row of six
-- paragraphs is a row of six paragraphs.

alter table website_features
  add column if not exists media_id uuid references website_media(id) on delete set null;

comment on column website_features.media_id is
  'A picture from the media library, resolved to its address when the site is published.';

-- The snapshot has to carry the address, not the id: the public may not
-- read the library. Same join the other three collections already get.
create or replace function app.website_snapshot()
returns jsonb
language sql
stable
security definer
set search_path = public, app
as $$
  select jsonb_build_object(
    'documents', coalesce(
      (select jsonb_object_agg(key, content) from website_documents), '{}'::jsonb),
    'features', coalesce((
      select jsonb_agg(
               (to_jsonb(f) - 'is_live')
               || jsonb_build_object('media_url', m.url, 'media_alt', m.alt_text)
               order by f.sort_order, f.created_at)
      from website_features f
      left join website_media m on m.id = f.media_id and m.is_active
      where f.is_live), '[]'::jsonb),
    'solutions', coalesce((
      select jsonb_agg(
               (to_jsonb(s) - 'is_live')
               || jsonb_build_object('media_url', m.url, 'media_alt', m.alt_text)
               order by s.sort_order, s.created_at)
      from website_solutions s
      left join website_media m on m.id = s.media_id and m.is_active
      where s.is_live), '[]'::jsonb),
    'testimonials', coalesce((
      select jsonb_agg(
               (to_jsonb(t) - 'is_live' - 'consent_note' - 'consent_on')
               || jsonb_build_object('media_url', m.url, 'media_alt', m.alt_text)
               order by t.sort_order, t.created_at)
      from website_testimonials t
      left join website_media m on m.id = t.media_id and m.is_active
      where t.is_live), '[]'::jsonb),
    'faqs', coalesce((
      select jsonb_agg(to_jsonb(q) - 'is_live' order by q.sort_order, q.created_at)
      from website_faqs q where q.is_live), '[]'::jsonb),
    'legal_pages', coalesce((
      select jsonb_agg(to_jsonb(l) - 'is_live' order by l.title)
      from website_legal_pages l where l.is_live), '[]'::jsonb),
    'showcase', coalesce((
      select jsonb_agg(
               (to_jsonb(w) - 'is_live')
               || jsonb_build_object('media_url', m.url, 'media_alt', m.alt_text)
               order by w.sort_order, w.created_at)
      from website_showcase w
      left join website_media m on m.id = w.media_id and m.is_active
      where w.is_live), '[]'::jsonb),
    'plans', coalesce((
      select jsonb_agg(jsonb_build_object(
               'code', p.code, 'name', p.name, 'description', p.description,
               'price_monthly_paise', p.price_monthly_paise,
               'price_annual_paise', p.price_annual_paise,
               'gst_rate_bp', p.gst_rate_bp,
               'tagline', p.tagline,
               'trial_days', p.trial_days,
               'features', coalesce((
                 select jsonb_agg(ff.label order by ff.sort_order)
                 from plan_features pf join feature_flags ff on ff.key = pf.feature_key
                 where pf.plan_id = p.id), '[]'::jsonb))
             order by p.sort_order, p.price_monthly_paise)
      from plans p
      where p.is_active and p.visibility = 'public'), '[]'::jsonb),
    'captured_at', to_jsonb(now())
  );
$$;

revoke execute on function app.website_snapshot() from public;

-- 0090 revoked this from public to keep a signed-out visitor away from it,
-- and went one step too far: it is not an action, it is the predicate inside
-- the check constraints on every website table, so it runs as whoever is
-- writing the row. Revoked from public, a writer that is neither
-- `authenticated` nor the owner cannot insert at all — the constraint itself
-- is denied. anon still cannot reach it: anon has no grant on those tables.
grant execute on function app.website_text_is_safe(text) to authenticated, service_role;
