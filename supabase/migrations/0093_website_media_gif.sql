-- The website-media bucket takes GIFs now.
--
-- The allow-list exists so that an upload cannot smuggle in something the
-- browser will execute. GIF does not widen that hole: it is a raster format
-- with no script, no external references and no document to parse — strictly
-- less dangerous than the image/svg+xml already on the list, which is XML a
-- browser renders. What it adds that PNG and WebP do not is an animation
-- every browser plays in an ordinary <img>, which is what the recordings of
-- the order flow need.
--
-- The ten-megabyte ceiling is unchanged; the recordings are under one.
do $$
begin
  if not exists (select 1 from information_schema.schemata where schema_name = 'storage') then
    raise notice 'no storage schema here; skipping the website-media bucket';
    return;
  end if;

  update storage.buckets
     set allowed_mime_types =
           array['image/png','image/jpeg','image/webp','image/svg+xml','image/avif','image/gif']
   where id = 'website-media';
end $$;
