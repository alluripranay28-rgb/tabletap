/**
 * Fills dish_images from Wikipedia and Wikimedia Commons.
 *
 * Why not a stock-photo site or a scrape: a photograph with no licence is a
 * liability that surfaces years later, on somebody else's terms. Commons
 * publishes the licence and the author as structured data, so every row here
 * records where its picture came from and on what terms — and anything whose
 * licence cannot be read is skipped rather than guessed at.
 *
 * Two API calls per batch, both by title, never by search: the search
 * endpoint is rate-limited and was returning "too busy" while this was
 * written, and title lookups are deterministic anyway — the catalogue says
 * which article it means, so nothing depends on a ranking that may change.
 *
 * Images are stored at 800px. A menu thumbnail is 80px and a dish card is
 * about 320px; the original files on Commons run to several megabytes, which
 * would be paid for on every scan by every guest on restaurant wifi.
 */
import { readFileSync } from 'node:fs';
import pg from 'pg';

const UA = 'tabletap-dish-importer/1.0 (restaurant menu images; contact via project)';
const BUCKET = 'dish-images';
const WIDTH = 800;

const dbUrl = process.env.SUPABASE_DB_URL;
const projectUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!dbUrl || !projectUrl || !serviceKey) {
  console.error('needs SUPABASE_DB_URL, NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY');
  process.exit(1);
}

const catalogue = JSON.parse(readFileSync('supabase/dish-catalogue.json', 'utf8'));

/** Wikimedia asks for backoff rather than hammering; this obliges. */
async function api(base, params, attempt = 0) {
  const url = new URL(base);
  for (const [k, v] of Object.entries({ format: 'json', ...params })) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { 'user-agent': UA } });
  const json = await res.json().catch(() => null);
  if (json?.error && attempt < 4) {
    await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    return api(base, params, attempt + 1);
  }
  return json;
}

const WIKI = 'https://en.wikipedia.org/w/api.php';
const COMMONS = 'https://commons.wikimedia.org/w/api.php';

/**
 * Article title -> the Commons file name of its lead image.
 *
 * Two details that cost a whole run when they were missing:
 *
 *   - pilimit. `pageimages` attaches the image to the first TEN pages of a
 *     query and quietly says nothing about the rest, so a batch of twenty
 *     came back with half the dishes looking like they had no photograph.
 *     There is no error for this; the pages are simply there without the
 *     property.
 *   - normalisation and redirects. The API answers under its own title, not
 *     the one asked for: "Dosa" may come back as "Dosa (food)" and
 *     "Panipuri" as "Pani puri". Keying the result by page.title then fails
 *     to match the catalogue. The normalized and redirects tables in the
 *     response say what became what, so the answer is mapped back.
 */
async function leadImages(titles) {
  const out = new Map();
  const data = await api(WIKI, {
    action: 'query', titles: titles.join('|'),
    prop: 'pageimages', piprop: 'original', pilicense: 'any',
    pilimit: '50', redirects: '1',
  });

  // final title -> the catalogue title that asked for it
  const askedFor = new Map(titles.map((t) => [t, t]));
  for (const n of data?.query?.normalized ?? []) {
    askedFor.set(n.to, askedFor.get(n.from) ?? n.from);
  }
  for (const r of data?.query?.redirects ?? []) {
    askedFor.set(r.to, askedFor.get(r.from) ?? r.from);
  }

  for (const page of Object.values(data?.query?.pages ?? {})) {
    const src = page.original?.source;
    if (!src) continue;
    // .../commons/4/41/Butter_Chicken_-_02.jpg -> "Butter Chicken - 02.jpg"
    //
    // Underscores become spaces. A MediaWiki title holds a space where the
    // URL holds an underscore, and the API answers under the title. Keying
    // this map by the URL spelling and then looking it up by the title
    // spelling silently matched only the dishes whose file name happened to
    // be a single word — eleven out of eighty, which looked like a patchy
    // upstream rather than a bug here.
    const file = decodeURIComponent(src.split('?')[0].split('/').pop()).replace(/_/g, ' ');
    out.set(askedFor.get(page.title) ?? page.title, file);
  }
  return out;
}

/** File name -> { thumb, licence, attribution, descriptionUrl }. */
async function fileInfo(files) {
  const out = new Map();
  const data = await api(COMMONS, {
    action: 'query', titles: files.map((f) => `File:${f}`).join('|'),
    prop: 'imageinfo', iiprop: 'url|extmetadata', iiurlwidth: String(WIDTH),
  });
  for (const page of Object.values(data?.query?.pages ?? {})) {
    const info = page.imageinfo?.[0];
    if (!info) continue;
    const meta = info.extmetadata ?? {};
    const strip = (html) =>
      html ? String(html).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, 200) : null;
    out.set(page.title.replace(/^File:/, '').replace(/_/g, ' '), {
      thumb: info.thumburl ?? info.url,
      licence: strip(meta.LicenseShortName?.value),
      attribution: strip(meta.Artist?.value),
      descriptionUrl: info.descriptionurl ?? null,
    });
  }
  return out;
}

async function storage(path, method, body, contentType) {
  return fetch(`${projectUrl}/storage/v1/${path}`, {
    method,
    headers: {
      authorization: `Bearer ${serviceKey}`,
      apikey: serviceKey,
      ...(contentType ? { 'content-type': contentType } : {}),
    },
    body,
  });
}

// --- the public bucket -------------------------------------------------
const made = await storage('bucket', 'POST',
  JSON.stringify({ id: BUCKET, name: BUCKET, public: true }), 'application/json');
/** jpg/jpeg/png/webp from a URL's path, defaulting to jpg. */
function extensionOf(url) {
  let pathname;
  try {
    pathname = new URL(url).pathname;
  } catch {
    pathname = String(url).split('?')[0];
  }
  const last = pathname.split('/').pop() ?? '';
  const guess = (last.includes('.') ? last.split('.').pop() : '').toLowerCase();
  return ['jpg', 'jpeg', 'png', 'webp'].includes(guess) ? guess : 'jpg';
}

console.log(made.ok ? `bucket ${BUCKET} created` : `bucket ${BUCKET}: ${(await made.text()).slice(0, 90)}`);

const client = new pg.Client({ connectionString: dbUrl });
await client.connect();

const report = { stored: 0, noImage: [], noLicence: [], failed: [] };

for (let i = 0; i < catalogue.length; i += 20) {
  const batch = catalogue.slice(i, i + 20);
  const leads = await leadImages(batch.map((d) => d.wiki));
  const files = [...new Set([...leads.values()])];
  const infos = files.length ? await fileInfo(files) : new Map();

  for (const dish of batch) {
    const file = leads.get(dish.wiki);
    if (!file) { report.noImage.push(dish.slug); continue; }
    const info = infos.get(file);
    if (!info?.thumb) { report.noImage.push(dish.slug); continue; }
    // No licence read, no photograph. Guessing one is how a platform ends up
    // serving somebody's copyrighted work to a hundred restaurants.
    if (!info.licence) { report.noLicence.push(dish.slug); continue; }

    try {
      const img = await fetch(info.thumb, { headers: { 'user-agent': UA } });
      if (!img.ok) { report.failed.push(`${dish.slug} (download ${img.status})`); continue; }
      const bytes = Buffer.from(await img.arrayBuffer());
      // The extension comes from the URL's PATH, never from the whole URL.
      // A Wikimedia thumb URL carries query parameters and more than one
      // dot, so splitting the whole string on '.' and stripping non-letters
      // produced names like "butter-chicken.orgutmcampaignimageinfo...".
      // They served — the content type was hard-coded to jpeg and every
      // source happened to be a JPEG — but the first PNG would have been
      // stored as image/jpeg under a nonsense name.
      const ext = extensionOf(info.thumb);
      const path = `${dish.slug}.${ext}`;

      const up = await storage(`object/${BUCKET}/${path}`, 'POST', bytes,
        ({ png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg' })[ext] ?? 'image/jpeg');
      if (!up.ok && up.status !== 409) {
        const again = await storage(`object/${BUCKET}/${path}`, 'PUT', bytes,
          ({ png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg' })[ext] ?? 'image/jpeg');
        if (!again.ok) { report.failed.push(`${dish.slug} (upload ${again.status})`); continue; }
      }

      const publicUrl = `${projectUrl}/storage/v1/object/public/${BUCKET}/${path}`;
      await client.query(
        `insert into dish_images
           (slug, display_name, keywords, cuisine, course, diet,
            image_url, source_url, licence, attribution)
         values ($1,$2,$3,'indian',$4,$5,$6,$7,$8,$9)
         on conflict (slug) do update set
           display_name = excluded.display_name,
           keywords     = excluded.keywords,
           course       = excluded.course,
           diet         = excluded.diet,
           image_url    = excluded.image_url,
           source_url   = excluded.source_url,
           licence      = excluded.licence,
           attribution  = excluded.attribution,
           updated_at   = now()`,
        [dish.slug, dish.name, dish.keywords, dish.course, dish.diet,
         publicUrl, info.descriptionUrl, info.licence, info.attribution]);
      report.stored += 1;
    } catch (e) {
      report.failed.push(`${dish.slug} (${e.message.slice(0, 60)})`);
    }
  }
  console.log(`  ...${Math.min(i + 20, catalogue.length)}/${catalogue.length}`);
}

console.log(`\nstored   : ${report.stored}`);
if (report.noImage.length)   console.log(`no image : ${report.noImage.join(', ')}`);
if (report.noLicence.length) console.log(`no licence: ${report.noLicence.join(', ')}`);
if (report.failed.length)    console.log(`failed   : ${report.failed.join(', ')}`);

const check = await client.query(
  `select count(*)::int as n, count(distinct licence)::int as licences from dish_images`);
console.log(`library  : ${check.rows[0].n} photographs, ${check.rows[0].licences} distinct licences`);
await client.end();
