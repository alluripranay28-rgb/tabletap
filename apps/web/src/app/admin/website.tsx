'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { MEDIA_ACCEPT, validateMedia, isVideo, compatibleAspect } from '@/lib/website-media';
import { createClient } from '@/lib/supabase/client';

/* ------------------------------------------------------------------ *
 * What each section holds
 * ------------------------------------------------------------------ */

type FieldKind = 'text' | 'long' | 'colour' | 'switch' | 'links' | 'columns';
type Field = { key: string; label: string; kind: FieldKind; hint?: string };

/**
 * The shape of every one-of-a-kind section, in one place.
 *
 * These live here rather than in the database because they change with
 * the copy, and a migration per field is a migration nobody writes. The
 * database holds the values and refuses anything dangerous; this decides
 * what the screen asks for.
 */
const SECTIONS: Record<string, Field[]> = {
  general: [
    { key: 'site_name', label: 'Site name', kind: 'text' },
    { key: 'tagline', label: 'One line about it', kind: 'text' },
    { key: 'launched', label: 'Announce the site as launched', kind: 'switch' },
  ],
  homepage: [
    { key: 'headline', label: 'Headline', kind: 'text',
      hint: 'The first line a visitor reads. Until this is filled in, the address shows the plain holding page instead of an empty website.' },
    { key: 'subhead', label: 'Under the headline', kind: 'long' },
    { key: 'cta_label', label: 'Button text', kind: 'text' },
    { key: 'cta_href', label: 'Button goes to', kind: 'text', hint: 'A full address, or #pricing to jump down the page.' },
    { key: 'hero_image', label: 'Picture beside the headline (address from Media library)', kind: 'text' },
    { key: 'cta_note', label: 'Small print under the button', kind: 'text' },
    { key: 'features_title', label: 'Heading above the features', kind: 'text' },
    { key: 'features_blurb', label: 'Line under that heading', kind: 'long' },
  ],
  branding: [
    { key: 'primary', label: 'Primary', kind: 'colour' },
    { key: 'accent', label: 'Accent', kind: 'colour' },
    { key: 'background', label: 'Background', kind: 'colour' },
    { key: 'ink', label: 'Text', kind: 'colour' },
  ],
  header: [{ key: 'links', label: 'Menu links', kind: 'links' }],
  footer: [
    { key: 'note', label: 'Line under the name', kind: 'long' },
    { key: 'columns', label: 'Footer columns', kind: 'columns' },
  ],
  contact: [
    { key: 'email', label: 'Email', kind: 'text' },
    { key: 'phone', label: 'Phone', kind: 'text' },
    { key: 'address', label: 'Address', kind: 'long' },
    { key: 'hours', label: 'When someone answers', kind: 'text' },
  ],
  social: [{ key: 'links', label: 'Social links', kind: 'links' }],
  seo: [
    { key: 'title', label: 'Title in the browser tab and in search results', kind: 'text' },
    { key: 'description', label: 'Description in search results', kind: 'long' },
    { key: 'index', label: 'Let search engines list this site', kind: 'switch',
      hint: 'Off until the site is ready. A half-written page that has been indexed is hard to take back.' },
  ],
  animations: [
    { key: 'enabled', label: 'Animate things as they come into view', kind: 'switch' },
    { key: 'respect_reduced_motion', label: 'Hold still for visitors who ask for less motion', kind: 'switch',
      hint: 'Some people get motion sickness from moving pages and set this in their device. Leave it on.' },
  ],
  domain: [
    { key: 'intended_domain', label: 'The address this site should answer on', kind: 'text',
      hint: 'Recorded here only. Nothing on this screen changes DNS — those records are changed by a person, deliberately, at the registrar.' },
  ],
  controls: [
    { key: 'maintenance_mode', label: 'Maintenance mode', kind: 'switch',
      hint: 'Shows a holding message instead of the site. Staff sign-in and the guest QR pages are untouched.' },
    { key: 'maintenance_message', label: 'What the holding page says', kind: 'long' },
    { key: 'public_registration', label: 'Let anyone sign themselves up', kind: 'switch',
      hint: 'Off. Restaurants are onboarded by hand from the Restaurants tab.' },
    { key: 'live_payments', label: 'Take live payments on the website', kind: 'switch',
      hint: 'Off. Nothing on the public site charges anybody.' },
    { key: 'show_whatsapp', label: 'Show WhatsApp on the website', kind: 'switch',
      hint: 'Off. WhatsApp is not part of the pilot.' },
  ],
};

type Collection = {
  table: string;
  label: string;
  fields: Array<{ key: string; label: string; kind: 'text' | 'long' | 'number' | 'date' }>;
  blank: Record<string, unknown>;
  title: (row: Row) => string;
};

type Row = Record<string, unknown>;

const COLLECTIONS: Record<string, Collection> = {
  features: {
    table: 'website_features', label: 'Features',
    fields: [
      { key: 'icon', label: 'Icon (one character, or empty)', kind: 'text' },
      { key: 'title', label: 'Title', kind: 'text' },
      { key: 'body', label: 'Body', kind: 'long' },
      { key: 'category', label: 'Group', kind: 'text' },
      { key: 'sort_order', label: 'Order', kind: 'number' },
    ],
    blank: { icon: '', title: '', body: '', category: null, sort_order: 0, is_live: false },
    title: (r) => String(r.title || 'Untitled'),
  },
  solutions: {
    table: 'website_solutions', label: 'Solutions',
    fields: [
      { key: 'slug', label: 'Slug', kind: 'text' },
      { key: 'title', label: 'Title', kind: 'text' },
      { key: 'audience', label: 'Who it is for', kind: 'text' },
      { key: 'summary', label: 'Summary', kind: 'long' },
      { key: 'body', label: 'Body', kind: 'long' },
      { key: 'sort_order', label: 'Order', kind: 'number' },
    ],
    blank: { slug: '', title: '', audience: null, summary: '', body: '', sort_order: 0, is_live: false },
    title: (r) => String(r.title || 'Untitled'),
  },
  testimonials: {
    table: 'website_testimonials', label: 'Testimonials',
    fields: [
      { key: 'quote', label: 'What they said, in their words', kind: 'long' },
      { key: 'author_name', label: 'Who said it', kind: 'text' },
      { key: 'author_role', label: 'Their role', kind: 'text' },
      { key: 'business_name', label: 'Their restaurant', kind: 'text' },
      { key: 'consent_note', label: 'How they gave permission', kind: 'long' },
      { key: 'consent_on', label: 'When they gave it', kind: 'date' },
      { key: 'sort_order', label: 'Order', kind: 'number' },
    ],
    blank: { quote: '', author_name: '', author_role: null, business_name: null,
             consent_note: '', consent_on: '', sort_order: 0, is_live: false },
    title: (r) => String(r.author_name || 'Unnamed'),
  },
  faqs: {
    table: 'website_faqs', label: 'Questions',
    fields: [
      { key: 'question', label: 'Question', kind: 'text' },
      { key: 'answer', label: 'Answer', kind: 'long' },
      { key: 'category', label: 'Group', kind: 'text' },
      { key: 'sort_order', label: 'Order', kind: 'number' },
    ],
    blank: { question: '', answer: '', category: null, sort_order: 0, is_live: false },
    title: (r) => String(r.question || 'Untitled'),
  },
  legal: {
    table: 'website_legal_pages', label: 'Legal pages',
    fields: [
      { key: 'slug', label: 'Address (e.g. privacy)', kind: 'text' },
      { key: 'title', label: 'Title', kind: 'text' },
      { key: 'effective_from', label: 'In force from', kind: 'date' },
      { key: 'body', label: 'The page itself', kind: 'long' },
    ],
    blank: { slug: '', title: '', body: '', effective_from: null, is_live: false },
    title: (r) => String(r.title || 'Untitled'),
  },
  showcase: {
    table: 'website_showcase', label: 'Product showcase',
    fields: [
      { key: 'title', label: 'Title', kind: 'text' },
      { key: 'caption', label: 'Caption', kind: 'long' },
      { key: 'sort_order', label: 'Order', kind: 'number' },
    ],
    blank: { title: '', caption: '', kind: 'screenshot', sort_order: 0, is_live: false },
    title: (r) => String(r.title || 'Untitled'),
  },
};

const TABS: Array<{ key: string; label: string }> = [
  { key: 'overview', label: 'Overview' },
  { key: 'general', label: 'General' },
  { key: 'homepage', label: 'Homepage' },
  { key: 'branding', label: 'Branding' },
  { key: 'header', label: 'Header' },
  { key: 'footer', label: 'Footer' },
  { key: 'contact', label: 'Contact' },
  { key: 'social', label: 'Social' },
  { key: 'features', label: 'Features' },
  { key: 'solutions', label: 'Solutions' },
  { key: 'pricing', label: 'Pricing' },
  { key: 'showcase', label: 'Showcase' },
  { key: 'media', label: 'Media' },
  { key: 'testimonials', label: 'Testimonials' },
  { key: 'faqs', label: 'FAQs' },
  { key: 'legal', label: 'Legal' },
  { key: 'seo', label: 'SEO' },
  { key: 'animations', label: 'Animations' },
  { key: 'domain', label: 'Domain' },
  { key: 'controls', label: 'Controls' },
  { key: 'history', label: 'History' },
];

type Doc = { key: string; label: string; content: Record<string, unknown> };
type Publication = {
  version_no: number; note: string | null; published_at: string;
  is_current: boolean; rolled_back_from: number | null;
};
type MediaRevision = { version_no: number; storage_path: string | null; mime_type: string | null; alt_text: string; description: string | null; created_at: string };
type Media = { id: string; url: string; alt_text: string; title: string | null; created_at: string; mime_type: string | null; revisions: MediaRevision[] };
function latest(m: Media) { return [...(m.revisions ?? [])].sort((a, b) => b.version_no - a.version_no)[0]; }
function mediaSource(m: Media, rev = latest(m)) {
  return rev?.storage_path ? createClient().storage.from('website-media').getPublicUrl(rev.storage_path).data.publicUrl : m.url;
}

export type WebsiteData = {
  docs: Doc[];
  rows: Record<string, Row[]>;
  media: Media[];
  history: Publication[];
};

export function WebsiteAdmin({ canWrite, initial }: { canWrite: boolean; initial: WebsiteData }) {
  const [tab, setTab] = useState('overview');
  // The server read all of this already, so the screen opens with the site
  // on it rather than blank. Reloading happens after a save, from the
  // handler that did the saving — never from an effect.
  const [docs, setDocs] = useState<Doc[]>(initial.docs);
  const [rows, setRows] = useState<Record<string, Row[]>>(initial.rows);
  const [media, setMedia] = useState<Media[]>(initial.media);
  const [history, setHistory] = useState<Publication[]>(initial.history);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const supabase = createClient();
    const [d, h, m, ...cols] = await Promise.all([
      supabase.from('website_documents').select('key, label, content'),
      supabase.from('website_publications')
        .select('version_no, note, published_at, is_current, rolled_back_from')
        .order('version_no', { ascending: false }).limit(50),
      supabase.from('website_media').select('id, url, alt_text, title, created_at, mime_type, revisions:website_media_revisions(version_no, storage_path, mime_type, alt_text, description, created_at)')
        .eq('is_active', true).order('created_at', { ascending: false }),
      ...Object.values(COLLECTIONS).map((c) =>
        supabase.from(c.table).select('*').order('sort_order').order('created_at')),
    ]);
    setDocs((d.data ?? []) as Doc[]);
    setHistory((h.data ?? []) as Publication[]);
    setMedia((m.data ?? []) as Media[]);
    const next: Record<string, Row[]> = {};
    Object.keys(COLLECTIONS).forEach((k, i) => { next[k] = (cols[i]?.data ?? []) as Row[]; });
    setRows(next);
  }, []);

  const run = useCallback(async (work: () => Promise<unknown>, said: string) => {
    setBusy(true); setError(null); setNote(null);
    try { await work(); await load(); setNote(said); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }, [load]);

  const live = history.find((h) => h.is_current) ?? null;
  const homepage = docs.find((d) => d.key === 'homepage')?.content ?? {};
  const homepageReady = typeof homepage.headline === 'string' && homepage.headline.trim() !== '';
  const [saveWasEmpty, setSaveWasEmpty] = useState(false);

  // Unsaved edits, per section, held here rather than inside the editor.
  // They used to live in the editor's own state, which meant wandering off
  // to another section and back threw away whatever had been typed — and
  // the Save button then wrote the empty section over the top, so the loss
  // looked like a successful save. A section absent from this map has not
  // been touched since it was last read.
  const [edits, setEdits] = useState<Record<string, Record<string, unknown>>>({});

  return (
    <div className="space-y-5">
      {/* This used to live on the Overview tab only. Somebody published four
          times from the other tabs, saw the address keep showing the holding
          page, and had nowhere on screen that said why. The reason belongs
          wherever you are standing when you press Publish. */}
      {!homepageReady && (
        <div className="rounded-xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm text-ink-700">
          <p className="font-medium text-ink-900">The public address is still showing the holding page.</p>
          <p className="mt-1">
            The homepage has no headline yet, and a site whose first line is blank would read as a
            page of empty headings. Open <strong>Homepage</strong>, write the headline, press
            <strong> Save draft</strong>, then publish. Publishing alone does not do it: it copies
            what has been saved, and nothing has been.
          </p>
        </div>
      )}

      {saveWasEmpty && (
        <div className="rounded-xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm text-ink-700">
          That section was saved with nothing in it. If you had typed something, it was lost when the
          section was changed — type it again and save before moving on.
        </div>
      )}

      {!canWrite && (
        <p className="rounded-xl border border-warn/40 bg-warn/10 px-4 py-3 text-sm text-ink-700">
          You can read the website here but not change it. Writing to the site is kept to platform
          super admins.
        </p>
      )}

      <nav role="tablist" aria-label="Website sections"
           className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {TABS.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={t.key === tab}
                  onClick={() => setTab(t.key)}
                  className={`pressable shrink-0 rounded-full px-3 py-1.5 text-sm font-medium ring-1 transition ${
                    t.key === tab ? 'bg-ink-900 text-ink-50 ring-ink-900'
                                  : 'surface text-ink-700 ring-ink-200 hover:bg-ink-50'}`}>
            {t.label}
          </button>
        ))}
      </nav>

      {error && <p className="rounded-lg bg-err/10 px-3 py-2 text-sm text-err">{error}</p>}
      {note && <p className="rounded-lg bg-ok/10 px-3 py-2 text-sm text-ink-700">{note}</p>}

      {tab === 'overview' && (
        <Overview live={live} docs={docs} rows={rows} canWrite={canWrite} busy={busy}
                  onPublish={(n) => run(async () => {
                    const { error: e } = await createClient().rpc('publish_website', { p_note: n });
                    if (e) throw new Error(e.message);
                  }, 'Published. The public site now shows what is live.')} />
      )}

      {SECTIONS[tab] && (
        <DocEditor
          fields={SECTIONS[tab]!}
          doc={docs.find((d) => d.key === tab) ?? { key: tab, label: tab, content: {} }}
          draft={edits[tab]}
          onEdit={(content) => setEdits((e) => ({ ...e, [tab]: content }))}
          canWrite={canWrite} busy={busy}
          onSave={(content) => {
            // A save that carried nothing is the failure that looks like a
            // success, so it is said out loud rather than answered "Saved".
            const filled = Object.values(content)
              .filter((v) => v !== null && v !== '' && !(Array.isArray(v) && v.length === 0)).length;
            setSaveWasEmpty(filled === 0);
            return run(async () => {
              const { error: e } = await createClient()
                .from('website_documents').update({ content, updated_at: new Date().toISOString() })
                .eq('key', tab);
              if (e) throw new Error(e.message);
              setEdits((x) => Object.fromEntries(
                Object.entries(x).filter(([k]) => k !== tab)));
            }, filled === 0
              ? 'Saved — but this section is empty.'
              : `Saved ${filled} field${filled === 1 ? '' : 's'} as a draft. It reaches the public site when you publish.`);
          }}
        />
      )}

      {COLLECTIONS[tab] && (
        <CollectionEditor
          key={tab}
          spec={COLLECTIONS[tab]!} rows={rows[tab] ?? []} canWrite={canWrite} busy={busy}
          onSave={(id, patch) => run(async () => {
            const supabase = createClient();
            const { error: e } = id
              ? await supabase.from(COLLECTIONS[tab]!.table).update(patch).eq('id', id)
              : await supabase.from(COLLECTIONS[tab]!.table).insert(patch);
            if (e) throw new Error(e.message);
          }, 'Saved as a draft.')}
          onDelete={(id) => run(async () => {
            const { error: e } = await createClient().from(COLLECTIONS[tab]!.table).delete().eq('id', id);
            if (e) throw new Error(e.message);
          }, 'Removed.')}
        />
      )}

      {tab === 'pricing' && <Pricing />}
      {tab === 'media' && <MediaLibrary media={media} canWrite={canWrite} busy={busy} onChanged={load}
                                        onError={setError} />}
      {tab === 'history' && (
        <History history={history} canWrite={canWrite} busy={busy}
                 onRollback={(v, n) => run(async () => {
                   const { error: e } = await createClient()
                     .rpc('rollback_website', { p_version_no: v, p_note: n });
                   if (e) throw new Error(e.message);
                 }, 'Rolled back. That is a new version, so nothing was erased.')} />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */

function Panel({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="surface rounded-2xl border border-ink-200 p-5">
      <h3 className="font-semibold text-ink-900">{title}</h3>
      {hint && <p className="mt-1 text-sm text-ink-500">{hint}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Button({ children, onClick, disabled, tone = 'plain', type = 'button' }: {
  children: React.ReactNode; onClick?: () => void; disabled?: boolean;
  tone?: 'plain' | 'strong' | 'danger'; type?: 'button' | 'submit';
}) {
  const look = tone === 'strong' ? 'bg-ink-900 text-ink-50 hover:bg-ink-700'
             : tone === 'danger' ? 'bg-err/10 text-err hover:bg-err/20'
             : 'surface text-ink-700 ring-1 ring-ink-200 hover:bg-ink-50';
  return (
    <button type={type} onClick={onClick} disabled={disabled}
            className={`pressable rounded-lg px-3 py-1.5 text-sm font-medium transition disabled:opacity-50 ${look}`}>
      {children}
    </button>
  );
}

function Overview({ live, docs, rows, canWrite, busy, onPublish }: {
  live: Publication | null; docs: Doc[]; rows: Record<string, Row[]>;
  canWrite: boolean; busy: boolean; onPublish: (note: string) => void;
}) {
  const [note, setNote] = useState('');
  const controls = docs.find((d) => d.key === 'controls')?.content ?? {};
  const homepage = docs.find((d) => d.key === 'homepage')?.content ?? {};
  const counts = Object.entries(COLLECTIONS).map(([k, c]) => ({
    label: c.label,
    live: (rows[k] ?? []).filter((r) => r.is_live).length,
    total: (rows[k] ?? []).length,
  }));

  return (
    <div className="space-y-5">
      <Panel title="What the public sees"
             hint={live
               ? `Version ${live.version_no}, published ${new Date(live.published_at).toLocaleString('en-IN')}${
                   live.rolled_back_from ? ` — a rollback to version ${live.rolled_back_from}` : ''}`
               : 'Nothing has been published yet, so the address shows the plain holding page.'}>
        <div className="grid gap-3 sm:grid-cols-3">
          {counts.map((c) => (
            <div key={c.label} className="rounded-xl bg-ink-50 px-4 py-3">
              <p className="text-xs uppercase tracking-wide text-ink-500">{c.label}</p>
              <p className="mt-0.5 text-lg font-semibold text-ink-900">{c.live} <span className="text-sm font-normal text-ink-500">live of {c.total}</span></p>
            </div>
          ))}
        </div>

        {!String(homepage.headline ?? '') && (
          <p className="mt-4 rounded-lg bg-warn/10 px-3 py-2 text-sm text-ink-700">
            The homepage has no headline yet. Until it does, the address keeps showing the holding
            page rather than an empty website.
          </p>
        )}
        {controls.maintenance_mode === true && (
          <p className="mt-3 rounded-lg bg-warn/10 px-3 py-2 text-sm text-ink-700">
            Maintenance mode is on: visitors see the holding message, not the site.
          </p>
        )}
      </Panel>

      <Panel title="Publish"
             hint="Takes everything marked live and makes it what the public reads. Drafts stay behind.">
        <label className="block">
          <span className="mb-1 block text-xs text-ink-500">What changed (optional, kept in the history)</span>
          <input value={note} onChange={(e) => setNote(e.target.value)}
                 className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm"
                 placeholder="New pricing copy" />
        </label>
        <div className="mt-3">
          <Button tone="strong" disabled={!canWrite || busy} onClick={() => onPublish(note)}>
            {busy ? 'Publishing…' : 'Publish the site'}
          </Button>
        </div>
      </Panel>
    </div>
  );
}

function DocEditor({ fields, doc, draft: edited, onEdit, canWrite, busy, onSave }: {
  fields: Field[]; doc: Doc; draft: Record<string, unknown> | undefined;
  onEdit: (content: Record<string, unknown>) => void;
  canWrite: boolean; busy: boolean;
  onSave: (content: Record<string, unknown>) => void;
}) {
  // What is on screen: the unsaved edits if there are any, else what the
  // database holds. No state of its own, so nothing is lost by unmounting.
  const draft = edited ?? doc.content;
  const dirty = edited !== undefined;

  const set = (k: string, v: unknown) => onEdit({ ...draft, [k]: v });
  const str = (k: string) => (typeof draft[k] === 'string' ? (draft[k] as string) : '');

  return (
    <Panel title={doc.label}
           hint="Saving keeps this as a draft. It reaches the public site when you publish.">
      <div className="grid gap-4">
        {fields.map((f) => (
          <div key={f.key}>
            {f.kind === 'switch' ? (
              <label className="flex items-start gap-3">
                <input type="checkbox" checked={draft[f.key] === true} disabled={!canWrite}
                       onChange={(e) => set(f.key, e.target.checked)} className="mt-1" />
                <span>
                  <span className="text-sm font-medium text-ink-800">{f.label}</span>
                  {f.hint && <span className="mt-0.5 block text-xs text-ink-500">{f.hint}</span>}
                </span>
              </label>
            ) : f.kind === 'links' ? (
              <LinkRows label={f.label} value={draft[f.key]} canWrite={canWrite}
                        onChange={(v) => set(f.key, v)} />
            ) : f.kind === 'columns' ? (
              <ColumnRows label={f.label} value={draft[f.key]} canWrite={canWrite}
                          onChange={(v) => set(f.key, v)} />
            ) : (
              <label className="block">
                <span className="mb-1 block text-xs text-ink-500">{f.label}</span>
                {f.kind === 'long' ? (
                  <textarea rows={3} value={str(f.key)} disabled={!canWrite}
                            onChange={(e) => set(f.key, e.target.value)}
                            className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm" />
                ) : f.kind === 'colour' ? (
                  <span className="flex items-center gap-2">
                    <input type="color" value={str(f.key) || '#000000'} disabled={!canWrite}
                           onChange={(e) => set(f.key, e.target.value)}
                           className="h-9 w-12 rounded border border-ink-300" />
                    <input value={str(f.key)} disabled={!canWrite}
                           onChange={(e) => set(f.key, e.target.value)}
                           className="w-32 rounded-md border border-ink-300 px-2 py-1.5 font-mono text-sm" />
                  </span>
                ) : (
                  <input value={str(f.key)} disabled={!canWrite}
                         onChange={(e) => set(f.key, e.target.value)}
                         className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm" />
                )}
                {f.hint && <span className="mt-1 block text-xs text-ink-500">{f.hint}</span>}
              </label>
            )}
          </div>
        ))}
      </div>

      <div className="mt-5 flex items-center gap-3">
        <Button tone="strong" disabled={!canWrite || busy} onClick={() => onSave(draft)}>
          {busy ? 'Saving…' : 'Save draft'}
        </Button>
        {dirty && <span className="text-sm text-warn">Not saved yet</span>}
      </div>
    </Panel>
  );
}

type LinkRow = { label?: string; href?: string };

function LinkRows({ label, value, canWrite, onChange }: {
  label: string; value: unknown; canWrite: boolean; onChange: (v: LinkRow[]) => void;
}) {
  const rows: LinkRow[] = Array.isArray(value) ? (value as LinkRow[]) : [];
  const edit = (i: number, patch: LinkRow) =>
    onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <div>
      <span className="mb-1 block text-xs text-ink-500">{label}</span>
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={i} className="flex gap-2">
            <input value={r.label ?? ''} placeholder="Text" disabled={!canWrite}
                   onChange={(e) => edit(i, { label: e.target.value })}
                   className="w-1/3 rounded-md border border-ink-300 px-2 py-1.5 text-sm" />
            <input value={r.href ?? ''} placeholder="Goes to" disabled={!canWrite}
                   onChange={(e) => edit(i, { href: e.target.value })}
                   className="flex-1 rounded-md border border-ink-300 px-2 py-1.5 text-sm" />
            <Button tone="danger" disabled={!canWrite}
                    onClick={() => onChange(rows.filter((_, j) => j !== i))}>Remove</Button>
          </div>
        ))}
      </div>
      <div className="mt-2">
        <Button disabled={!canWrite} onClick={() => onChange([...rows, { label: '', href: '' }])}>
          Add a link
        </Button>
      </div>
    </div>
  );
}

type Column = { heading?: string; links?: LinkRow[] };

function ColumnRows({ label, value, canWrite, onChange }: {
  label: string; value: unknown; canWrite: boolean; onChange: (v: Column[]) => void;
}) {
  const cols: Column[] = Array.isArray(value) ? (value as Column[]) : [];
  return (
    <div>
      <span className="mb-1 block text-xs text-ink-500">{label}</span>
      <div className="space-y-4">
        {cols.map((c, i) => (
          <div key={i} className="rounded-xl border border-ink-200 p-3">
            <div className="flex gap-2">
              <input value={c.heading ?? ''} placeholder="Heading" disabled={!canWrite}
                     onChange={(e) => onChange(cols.map((x, j) => j === i ? { ...x, heading: e.target.value } : x))}
                     className="flex-1 rounded-md border border-ink-300 px-2 py-1.5 text-sm font-medium" />
              <Button tone="danger" disabled={!canWrite}
                      onClick={() => onChange(cols.filter((_, j) => j !== i))}>Remove</Button>
            </div>
            <div className="mt-2">
              <LinkRows label="Links" value={c.links ?? []} canWrite={canWrite}
                        onChange={(links) => onChange(cols.map((x, j) => j === i ? { ...x, links } : x))} />
            </div>
          </div>
        ))}
      </div>
      <div className="mt-2">
        <Button disabled={!canWrite} onClick={() => onChange([...cols, { heading: '', links: [] }])}>
          Add a column
        </Button>
      </div>
    </div>
  );
}

function CollectionEditor({ spec, rows, canWrite, busy, onSave, onDelete }: {
  spec: Collection; rows: Row[]; canWrite: boolean; busy: boolean;
  onSave: (id: string | null, patch: Row) => void; onDelete: (id: string) => void;
}) {
  const [open, setOpen] = useState<string | 'new' | null>(null);
  const [draft, setDraft] = useState<Row>({});

  const start = (row: Row | null) => {
    setOpen(row ? String(row.id) : 'new');
    setDraft(row ? { ...row } : { ...spec.blank });
  };

  return (
    <Panel title={spec.label}
           hint="A piece reaches the public site only when it is marked live AND the site is published.">
      <div className="space-y-2">
        {rows.length === 0 && <p className="text-sm text-ink-500">Nothing here yet.</p>}
        {rows.map((r) => (
          <div key={String(r.id)} className="flex items-center gap-3 rounded-xl border border-ink-200 px-3 py-2">
            <span className={`h-2 w-2 shrink-0 rounded-full ${r.is_live ? 'bg-ok' : 'bg-ink-300'}`}
                  aria-hidden />
            <span className="min-w-0 flex-1 truncate text-sm text-ink-800">{spec.title(r)}</span>
            <span className="shrink-0 text-xs text-ink-500">{r.is_live ? 'Live' : 'Draft'}</span>
            <Button disabled={!canWrite || busy}
                    onClick={() => onSave(String(r.id), { is_live: !r.is_live })}>
              {r.is_live ? 'Take down' : 'Mark live'}
            </Button>
            <Button disabled={!canWrite} onClick={() => start(r)}>Edit</Button>
          </div>
        ))}
      </div>

      <div className="mt-4">
        <Button disabled={!canWrite} onClick={() => start(null)}>Add</Button>
      </div>

      {open && (
        <div className="mt-5 rounded-xl border border-ink-200 p-4">
          <div className="grid gap-3">
            {spec.fields.map((f) => (
              <label key={f.key} className="block">
                <span className="mb-1 block text-xs text-ink-500">{f.label}</span>
                {f.kind === 'long' ? (
                  <textarea rows={3} value={String(draft[f.key] ?? '')} disabled={!canWrite}
                            onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
                            className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm" />
                ) : (
                  <input type={f.kind === 'number' ? 'number' : f.kind === 'date' ? 'date' : 'text'}
                         value={String(draft[f.key] ?? '')} disabled={!canWrite}
                         onChange={(e) => setDraft({
                           ...draft,
                           [f.key]: f.kind === 'number' ? Number(e.target.value)
                                  : e.target.value === '' ? null : e.target.value,
                         })}
                         className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm" />
                )}
              </label>
            ))}
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            <Button tone="strong" disabled={!canWrite || busy}
                    onClick={() => { const { id, created_at, updated_at, ...patch } = draft;
                                     void created_at; void updated_at;
                                     onSave(open === 'new' ? null : String(id), patch);
                                     setOpen(null); }}>
              Save draft
            </Button>
            <Button onClick={() => setOpen(null)}>Cancel</Button>
            {open !== 'new' && (
              <Button tone="danger" disabled={!canWrite || busy}
                      onClick={() => { onDelete(String(draft.id)); setOpen(null); }}>
                Delete
              </Button>
            )}
          </div>
        </div>
      )}
    </Panel>
  );
}

function Pricing() {
  return (
    <Panel title="Pricing and plans"
           hint="The website quotes the plans themselves, so there is nothing to type here.">
      <p className="text-sm leading-relaxed text-ink-700">
        Prices on the public site come straight from the plans you sell, on the{' '}
        <strong className="font-medium">Plans &amp; billing</strong> tab. A plan whose visibility is
        <em> public</em> and which is active appears on the site; the rest do not.
      </p>
      <p className="mt-3 text-sm leading-relaxed text-ink-700">
        They are kept in one place on purpose. A second price typed into a second screen is a wrong
        price waiting to be quoted at somebody — and the one on the website is the one a restaurant
        will hold you to. Publishing copies the prices as they stand that day, so the page keeps
        showing what it quoted until you publish again.
      </p>
    </Panel>
  );
}

function MediaLibrary({ media, canWrite, busy, onChanged, onError }: {
  media: Media[]; canWrite: boolean; busy: boolean;
  onChanged: () => Promise<void>; onError: (m: string) => void;
}) {
  const [uploading, setUploading] = useState(false);
  const [editing, setEditing] = useState<Media | null>(null);

  async function upload(file: File, alt: string) {
    setUploading(true);
    try {
      const supabase = createClient();
      const ext = file.name.split('.').pop()?.toLowerCase() ?? 'png';
      const path = `site/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
      const up = await supabase.storage.from('website-media').upload(path, file, { upsert: false });
      if (up.error) throw new Error(up.error.message);
      const { data } = supabase.storage.from('website-media').getPublicUrl(path);
      const ins = await supabase.from('website_media').insert({
        url: data.publicUrl, storage_path: path, alt_text: alt,
        title: file.name, mime_type: file.type, bytes: file.size,
      });
      if (ins.error) throw new Error(ins.error.message);
      await onChanged();
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    } finally {
      setUploading(false);
    }
  }

  return (
    <Panel title="Media"
           hint="Edit an asset in place to update the public homepage. Its original address and placement stay the same.">
      {canWrite && (
        <form className="flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                const form = e.currentTarget;
                const file = (form.elements.namedItem('file') as HTMLInputElement).files?.[0];
                const alt = (form.elements.namedItem('alt') as HTMLInputElement).value;
                if (!file) return;
                void upload(file, alt).then(() => form.reset());
              }}>
          <label className="block">
            <span className="mb-1 block text-xs text-ink-500">Picture</span>
            <input name="file" type="file" accept="image/*" required className="text-sm" />
          </label>
          <label className="block flex-1">
            <span className="mb-1 block text-xs text-ink-500">What it shows</span>
            <input name="alt" required
                   className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm"
                   placeholder="A waiter reading an order on a phone" />
          </label>
          <Button type="submit" tone="strong" disabled={busy || uploading}>
            {uploading ? 'Uploading…' : 'Upload'}
          </Button>
        </form>
      )}

      <div className="mt-5 grid gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {media.length === 0 && <p className="text-sm text-ink-500">No pictures yet.</p>}
        {media.map((m) => (
          <figure key={m.id} className="overflow-hidden rounded-xl border border-ink-200">
            <MediaPreview url={mediaSource(m)} mime={latest(m)?.mime_type ?? m.mime_type}
                          alt={latest(m)?.alt_text ?? m.alt_text} className="h-28 w-full object-cover" />
            <figcaption className="px-2 py-1.5 text-xs text-ink-600">
              <span className="block truncate">{latest(m)?.alt_text || latest(m)?.description || m.alt_text || m.title}</span>
              {canWrite && <div className="mt-2"><Button disabled={busy || uploading} onClick={() => setEditing(m)}>Edit</Button></div>}
              <input readOnly value={m.url} onFocus={(e) => e.currentTarget.select()}
                     className="mt-1 w-full rounded border border-ink-200 px-1 py-0.5 font-mono text-[10px] text-ink-500" />
            </figcaption>
          </figure>
        ))}
      </div>
      {editing && canWrite && <MediaEdit key={editing.id} media={editing} onClose={() => setEditing(null)}
        onSaved={async () => { setEditing(null); await onChanged(); }} />}
    </Panel>
  );
}

type Dimensions = { w: number; h: number };
function MediaPreview({ url, mime, alt, className, onDimensions }: {
  url: string; mime: string | null; alt: string; className: string; onDimensions?: (d: Dimensions) => void;
}) {
  if (isVideo(mime, url)) return <video src={url} aria-label={alt || 'Media preview'} muted playsInline controls
    preload="metadata" className={className} onLoadedMetadata={e => onDimensions?.({w:e.currentTarget.videoWidth,h:e.currentTarget.videoHeight})} />;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={url} alt={alt} className={className}
    onLoad={e => onDimensions?.({w:e.currentTarget.naturalWidth,h:e.currentTarget.naturalHeight})} />;
}

function MediaEdit({ media, onClose, onSaved }: {
  media: Media; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const rev = latest(media);
  const [alt, setAlt] = useState(rev?.alt_text ?? media.alt_text);
  const [description, setDescription] = useState(rev ? rev.description ?? '' : media.title ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState('');
  const [originalDimensions, setOriginalDimensions] = useState<Dimensions | null>(null);
  const [newDimensions, setNewDimensions] = useState<Dimensions | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [restore, setRestore] = useState<number | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  const history = [...(media.revisions ?? [])].sort((a, b) => b.version_no - a.version_no);
  const selectedRevision = history.find(r => r.version_no === restore);
  const badRatio = Boolean(file && originalDimensions && newDimensions && !compatibleAspect(originalDimensions, newDimensions));
  const valid = !file || (!!originalDimensions && !!newDimensions && !badRatio);
  async function save() {
    if (saving || !valid) return;
    setSaving(true); setError('');
    try {
      const form = new FormData();
      form.set('id', media.id); form.set('expected', String(rev?.version_no ?? 0));
      form.set('alt', alt); form.set('description', description);
      if (file) form.set('file', file);
      if (restore !== null) form.set('restore', String(restore));
      const result = await fetch('/api/admin/website-media', { method: 'POST', body: form });
      const body = await result.json();
      if (!result.ok) throw new Error(body.error || 'Media could not be saved.');
      await onSaved();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setSaving(false); }
  }
  function chooseRestore(version: number) {
    const old = history.find(r => r.version_no === version);
    setRestore(version); setFile(null); setPreview(''); setNewDimensions(null); setError('');
    setAlt(version === 0 ? media.alt_text : old?.alt_text ?? '');
    setDescription(version === 0 ? media.title ?? '' : old?.description ?? '');
    if (input.current) input.current.value = '';
  }
  const previewUrl = file ? preview : restore !== null ? (restore === 0 ? media.url : mediaSource(media, selectedRevision)) : mediaSource(media);
  const previewMime = file?.type ?? (restore !== null ? (restore === 0 ? media.mime_type : selectedRevision?.mime_type) : rev?.mime_type ?? media.mime_type) ?? null;
  return <dialog ref={dialog} onCancel={e => { e.preventDefault(); if (!saving) onClose(); }}
    className="surface m-auto max-h-[90dvh] w-[min(94vw,46rem)] overflow-y-auto rounded-2xl border border-ink-200 p-5 text-ink-900 shadow-xl backdrop:bg-black/40"
    aria-labelledby="website-media-edit-title">
    <form className="space-y-4" onSubmit={e => { e.preventDefault(); void save(); }}>
      <h3 id="website-media-edit-title" className="text-lg font-semibold">Edit media</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <div><p className="mb-1 text-xs text-ink-500">Current media</p>
          <MediaPreview url={mediaSource(media)} mime={rev?.mime_type ?? media.mime_type}
            alt={rev?.alt_text ?? media.alt_text} className="h-40 w-full rounded-lg border border-ink-200 object-contain"
            onDimensions={setOriginalDimensions}/></div>
        <div><p className="mb-1 text-xs text-ink-500">New preview</p>
          {previewUrl && <MediaPreview key={previewUrl} url={previewUrl} mime={previewMime} alt={alt}
            className="h-40 w-full rounded-lg border border-ink-200 object-contain" onDimensions={setNewDimensions}/>}</div>
      </div>
      <label className="block text-sm">Replace media
        <input ref={input} type="file" accept={MEDIA_ACCEPT} disabled={saving} className="mt-1 block w-full text-sm"
          onChange={e => {
            const f = e.currentTarget.files?.[0]; setError(''); setRestore(null); setFile(null); setPreview(''); setNewDimensions(null);
            if (!f) return;
            const problem = validateMedia(f);
            if (problem) { setError(problem); e.currentTarget.value = ''; return; }
            setPreview(URL.createObjectURL(f)); setFile(f);
          }}/>
      </label>
      <p className="text-xs text-ink-500">JPEG, PNG, WebP, GIF, AVIF, MP4 or WebM · Maximum 10 MiB. Use the same aspect ratio to preserve placement.</p>
      {file && !valid && <p className="text-sm text-err">{badRatio ? 'The replacement must have the same aspect ratio as the current media.' : 'Waiting for valid current and replacement previews.'}</p>}
      <label className="block text-sm">Alt text
        <input maxLength={500} disabled={saving || restore !== null} value={alt} onChange={e => setAlt(e.target.value)} className="mt-1 w-full rounded-md border border-ink-300 px-2 py-2"/>
      </label>
      <label className="block text-sm">Media description
        <textarea maxLength={1000} disabled={saving || restore !== null} value={description} onChange={e => setDescription(e.target.value)} className="mt-1 w-full rounded-md border border-ink-300 px-2 py-2" rows={3}/>
      </label>
      {history.length > 0 && <label className="block text-sm">Restore previous version
        <select disabled={saving} value={restore === null ? '' : String(restore)}
          onChange={e => { if (e.target.value === '') { setRestore(null); setAlt(rev?.alt_text ?? media.alt_text); setDescription(rev?.description ?? media.title ?? ''); } else chooseRestore(Number(e.target.value)); }}
          className="mt-1 w-full rounded-md border border-ink-300 px-2 py-2">
          <option value="">Choose a version</option>
          <option value="0">Original</option>
          {history.map(v => <option key={v.version_no} value={v.version_no}>Version {v.version_no} · {new Date(v.created_at).toLocaleString('en-IN')}</option>)}
        </select>
      </label>}
      {error && <p role="alert" className="text-sm text-err">{error}</p>}
      <p className="text-xs text-ink-500">Saving updates the referenced media on the public homepage, without publishing other drafts. Restore is applied only after saving.</p>
      <div className="flex flex-wrap gap-2">
        <Button disabled={saving} onClick={() => chooseRestore(0)}>Restore Original</Button>
        <Button disabled={saving} onClick={onClose}>Cancel</Button>
        <Button type="submit" tone="strong" disabled={saving || !valid}>{saving ? 'Saving…' : 'Save Changes'}</Button>
      </div>
    </form>
  </dialog>;
}

function History({ history, canWrite, busy, onRollback }: {
  history: Publication[]; canWrite: boolean; busy: boolean;
  onRollback: (version: number, note: string) => void;
}) {
  return (
    <Panel title="Publishing history"
           hint="Rolling back publishes an older version again as a new one. Nothing is erased, so the record stays true to what the public actually saw.">
      {history.length === 0 ? (
        <p className="text-sm text-ink-500">The site has never been published.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-ink-200 text-left text-xs uppercase tracking-wide text-ink-500">
                <th className="py-2 pr-4 font-medium">Version</th>
                <th className="py-2 pr-4 font-medium">Published</th>
                <th className="py-2 pr-4 font-medium">Note</th>
                <th className="py-2 pr-4 font-medium" />
              </tr>
            </thead>
            <tbody>
              {history.map((h) => (
                <tr key={h.version_no} className="border-b border-ink-100">
                  <td className="py-2 pr-4 font-medium text-ink-900">
                    {h.version_no}
                    {h.is_current && <span className="ml-2 rounded-full bg-ok/15 px-2 py-0.5 text-xs text-ink-700">Live</span>}
                  </td>
                  <td className="py-2 pr-4 text-ink-600">
                    {new Date(h.published_at).toLocaleString('en-IN')}
                  </td>
                  <td className="py-2 pr-4 text-ink-600">
                    {h.note ?? '—'}
                    {h.rolled_back_from !== null && (
                      <span className="block text-xs text-ink-500">rolled back to version {h.rolled_back_from}</span>
                    )}
                  </td>
                  <td className="py-2 pr-4">
                    {!h.is_current && (
                      <Button disabled={!canWrite || busy}
                              onClick={() => onRollback(h.version_no, `back to version ${h.version_no}`)}>
                        Put this back
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
