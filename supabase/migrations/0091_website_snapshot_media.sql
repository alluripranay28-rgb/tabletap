-- 0091 — a published picture needs its address, not its id
--
-- The snapshot carried media_id on solutions and showcase rows, which is
-- a key into a table the public has no right to read. So a picture could
-- be attached in the Media tab, published, and still not appear: the page
-- had its id and no way to turn that into a URL.
--
-- Resolved here, at publish time, rather than by granting the public a
-- read on the library. The address and the alt text are copied into the
-- snapshot alongside the row that uses them, which also means a picture
-- later replaced in the library does not silently change a page that was
-- published before it.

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
      select jsonb_agg(to_jsonb(f) - 'is_live' order by f.sort_order, f.created_at)
      from website_features f where f.is_live), '[]'::jsonb),
    'solutions', coalesce((
      select jsonb_agg(
               (to_jsonb(s) - 'is_live')
               || jsonb_build_object('media_url', m.url, 'media_alt', m.alt_text)
               order by s.sort_order, s.created_at)
      from website_solutions s
      left join website_media m on m.id = s.media_id and m.is_active
      where s.is_live), '[]'::jsonb),
    'testimonials', coalesce((
      -- The consent record stays out of the published snapshot: it is our
      -- evidence, not the visitor's business, and it may name a person.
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
    -- Prices come from the plans the platform actually sells. Copying
    -- them into the snapshot freezes what the page quoted on the day it
    -- was published, which is the honest thing for a price to do.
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
