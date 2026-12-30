'use client';
import { openBrowserPrintDocument } from '@/lib/native-printer';

import dynamic from 'next/dynamic';
import { useCallback, useMemo, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { Card, EmptyState, Pill } from '@/components/ui';
import { posterSvg, posterDimensions } from '@/lib/qr-poster';

/**
 * Client-only: it reads the browser's own origin, which the server does not
 * have. See the note in poster-preview.tsx.
 */
const PosterPreview = dynamic(() => import('./poster-preview'), {
  ssr: false,
  loading: () => <div className="aspect-[600/849] w-full animate-pulse rounded-xl bg-ink-100" />,
});

/** Client-only for the same reason: each tile draws a real code. */
const TemplatePicker = dynamic(() => import('./template-picker'), {
  ssr: false,
  loading: () => <div className="h-24 w-full animate-pulse rounded-lg bg-ink-100" />,
});

export type QrRow = {
  id: string; branch_id: string; table_id: string; public_code: string;
  template_key: string; design: Record<string, string>; custom_caption: string | null;
  scan_count: number; last_scanned_at: string | null; printed_at: string | null;
  table_label: string; zone: string | null; seats: number; needs_printing: boolean;
};
export type TemplateRow = { key: string; name: string; description: string | null };

const field =
  'rounded-lg border border-ink-300 surface px-3 py-2 text-sm text-ink-900 outline-none focus:border-ink-500';

/**
 * The QR designer (module 3).
 *
 * The one thing this screen must never do is change a code. A sticker is
 * glued to a table; the restaurant has forty of them and no record of which
 * table got which. Everything here is presentation — template, caption,
 * colours — and the only control that issues a new code asks for a reason
 * and says plainly what it costs.
 *
 * The design each row carries is a SNAPSHOT of the branding at the moment it
 * was generated, not a live read of the restaurant's current colours. That
 * matters at exactly one moment, and it is the moment that matters: a
 * sticker peels off in June and the replacement has to match the thirty
 * around it, not the brand that changed in May. Restyling is therefore an
 * explicit act, and the screen says when it has made a sticker out of date.
 */
export function QrDesigner({
  codes: initial,
  templates,
  branches,
  branchId,
  restaurantName,
  brandPrimary,
  brandAccent,
}: {
  codes: QrRow[];
  templates: TemplateRow[];
  branches: { id: string; name: string }[];
  branchId: string | null;
  restaurantName: string;
  brandPrimary: string | null;
  brandAccent: string | null;
}) {
  const [supabase] = useState(createClient);
  const [codes, setCodes] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(initial[0]?.id ?? null);

  const [branch, setBranch] = useState(branchId ?? (branches.length === 1 ? branches[0]!.id : ''));
  const mustPick = !branchId && branches.length > 1;

  // Replacing a code is the one destructive control here, so it asks in the
  // page rather than through window.prompt: a native prompt cannot say what
  // is at stake in more than one line, cannot be styled to look as serious
  // as it is, and is refused outright by some browsers.
  const [rotating, setRotating] = useState<string | null>(null);
  const [rotateReason, setRotateReason] = useState('');

  const [bulkTemplate, setBulkTemplate] = useState(templates[0]?.key ?? 'standee_a5');
  const [bulkCaption, setBulkCaption] = useState('');
  const [includePrinted, setIncludePrinted] = useState(false);

  const visible = useMemo(
    () => codes.filter((c) => !branch || c.branch_id === branch),
    [codes, branch],
  );
  const current = visible.find((c) => c.id === selected) ?? visible[0] ?? null;
  // Whatever code is in front, for drawing the design tiles. Falls back to
  // any code at all, because a branch whose tables are all printed still
  // filters down to nothing visible and the tiles should not vanish.
  const sample = current ?? codes[0] ?? null;
  const unprinted = visible.filter((c) => c.needs_printing).length;

  const refresh = useCallback(async () => {
    const { data } = await supabase.from('v_table_qr_codes').select('*').order('table_label');
    if (data) setCodes(data as QrRow[]);
  }, [supabase]);

  const run = useCallback(
    // PromiseLike, not Promise: a Supabase query builder is thenable but is not
    // a Promise, and awaiting it is what runs it.
    async (fn: () => PromiseLike<{ error: { message: string } | null }>, ok: string) => {
      setBusy(true); setError(null); setNote(null);
      const { error: e } = await fn();
      if (e) setError(e.message);
      else { setNote(ok); await refresh(); }
      setBusy(false);
    },
    [refresh],
  );

  /**
   * The artefact for one row, for downloading and printing. Both are event
   * handlers, so `window` is always there by the time this runs — only the
   * render path needed the client-only treatment above.
   */
  const svgFor = useCallback(
    (c: QrRow) =>
      posterSvg({
        url: `${window.location.origin}/t/${c.public_code}`,
        tableLabel: c.table_label,
        restaurantName: c.design.name ?? restaurantName,
        primary: c.design.primary ?? brandPrimary ?? '#ec5a45',
        accent: c.design.accent ?? brandAccent ?? '#e3a13c',
        caption: c.custom_caption,
        template: c.template_key,
      }),
    [restaurantName, brandPrimary, brandAccent],
  );

  const download = useCallback(
    async (c: QrRow, as: 'svg' | 'png') => {
      const svg = svgFor(c);
      const name = `table-${c.table_label}-${c.public_code}`;
      if (as === 'svg') {
        const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
        const a = document.createElement('a');
        a.href = url; a.download = `${name}.svg`; a.click();
        URL.revokeObjectURL(url);
        return;
      }
      // PNG at 3× so it survives being enlarged by a print shop. A 1×
      // screenshot of the preview is what people reach for otherwise, and it
      // prints as a blur at sticker size.
      const { w, h } = posterDimensions(c.template_key);
      const scale = 3;
      const img = new Image();
      const svgUrl = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      await new Promise<void>((done, fail) => {
        img.onload = () => done();
        img.onerror = () => fail(new Error('could not rasterise the design'));
        img.src = svgUrl;
      });
      const canvas = document.createElement('canvas');
      canvas.width = w * scale; canvas.height = h * scale;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(svgUrl);
      canvas.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = `${name}.png`; a.click();
        URL.revokeObjectURL(url);
      }, 'image/png');
    },
    [svgFor],
  );

  /**
   * Every unprinted code on one sheet, opened in a same-tab preview the browser can
   * print or save as PDF. Generating real PDF bytes would mean carrying a
   * PDF library to produce something the browser already makes from the same
   * SVG — and the owner wants paper, not a file.
   */
  const printSheet = useCallback(() => {
    const rows = visible.filter((c) => includePrinted || c.needs_printing);
    if (rows.length === 0) { setError('nothing is waiting to be printed'); return; }
    const {doc,finish}=openBrowserPrintDocument('QR codes');
    const style=doc.createElement('style');
    style.textContent=`
      @page { size: A4; margin: 10mm; }
      body { margin: 0; font-family: system-ui, sans-serif; }
      .sheet { display: flex; flex-wrap: wrap; gap: 8mm; align-items: flex-start; }
      .cell { break-inside: avoid; max-width: 100%; }
      .cell svg { display: block; width: 88mm; max-width: 100%; height: auto; }
      .cap { font-size: 9pt; color: #555; margin-top: 2mm; }
    `;
    doc.head.append(style);
    const sheet=doc.createElement('div');sheet.className='sheet';
    for(const c of rows){
      const cell=doc.createElement('div');cell.className='cell';
      const svg=new DOMParser().parseFromString(svgFor(c),'image/svg+xml').documentElement;
      if(svg.localName!=='svg'){setError('Could not generate a QR code.');return;}
      const cap=doc.createElement('div');cap.className='cap';
      cap.textContent=`Table ${c.table_label}${c.zone ? ` · ${c.zone}` : ''} · ${c.public_code}`;
      cell.append(doc.importNode(svg,true),cap);sheet.append(cell);
    }
    doc.body.append(sheet);
    void finish().catch(e=>setError(e instanceof Error?e.message:'Print preview unavailable.'));
  }, [visible, includePrinted, svgFor]);

  return (
    <Card title="Table QR codes">
      <p className="mb-4 text-sm text-ink-600">
        The sticker a guest scans. Restyling never changes the code behind it,
        so the stickers already on your tables keep working.
      </p>
      {mustPick && (
        <label className="mb-4 flex flex-col gap-1 text-sm">
          <span className="text-ink-600">Branch</span>
          <select className={field} value={branch} onChange={(e) => setBranch(e.target.value)}>
            <option value="">Choose a branch</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
      )}

      {error && <p className="mb-3 rounded-lg bg-err-tint px-3 py-2 text-sm text-err">{error}</p>}
      {note && <p className="mb-3 rounded-lg bg-ok-tint px-3 py-2 text-sm text-ok">{note}</p>}

      {visible.length === 0 ? (
        <div>
          <EmptyState
            title="No QR codes yet"
            body="Create one for every table that does not have one."
          />
          <button
            type="button"
            disabled={busy || !branch}
            className="mt-3 rounded-lg bg-ink-900 px-4 py-2 text-sm font-medium text-ink-50 disabled:opacity-50"
            onClick={() =>
              run(() => supabase.rpc('ensure_table_qr_codes', { p_branch_id: branch }),
                'Created a code for every table that was missing one.')}
          >
            Create them
          </button>
        </div>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
            <Pill tone={unprinted > 0 ? 'warn' : 'success'}>
              {unprinted === 0
                ? 'Every sticker is up to date'
                : `${unprinted} ${unprinted === 1 ? 'sticker needs' : 'stickers need'} printing`}
            </Pill>
            <button
              type="button"
              disabled={busy || !branch}
              className="rounded-lg border border-ink-300 px-3 py-1.5 text-sm"
              onClick={() =>
                run(() => supabase.rpc('ensure_table_qr_codes', { p_branch_id: branch }),
                  'Any table without a code now has one.')}
            >
              Add codes for new tables
            </button>
            <button
              type="button"
              className="rounded-lg border border-ink-300 px-3 py-1.5 text-sm"
              onClick={printSheet}
            >
              Print sheet
            </button>
            <label className="flex items-center gap-1.5 text-ink-600">
              <input type="checkbox" checked={includePrinted}
                onChange={(e) => setIncludePrinted(e.target.checked)} />
              include ones already printed
            </label>
          </div>

          <div className="grid gap-5 lg:grid-cols-[1fr_320px]">
            <div>
              {current && (
                <>
                  {/* The preview is the artefact, not a picture of it: the
                      same generator the download and the print sheet use. */}
                  <PosterPreview
                    code={current.public_code}
                    tableLabel={current.table_label}
                    restaurantName={current.design.name ?? restaurantName}
                    primary={current.design.primary ?? brandPrimary ?? '#ec5a45'}
                    accent={current.design.accent ?? brandAccent ?? '#e3a13c'}
                    caption={current.custom_caption}
                    template={current.template_key}
                  />
                  <div className="mt-3 flex flex-wrap gap-2 text-sm">
                    <button type="button" className="rounded-lg border border-ink-300 px-3 py-1.5"
                      onClick={() => download(current, 'png')}>Download PNG</button>
                    <button type="button" className="rounded-lg border border-ink-300 px-3 py-1.5"
                      onClick={() => download(current, 'svg')}>Download SVG</button>
                    {current.needs_printing && (
                      <button
                        type="button"
                        disabled={busy}
                        className="rounded-lg bg-ink-900 px-3 py-1.5 text-ink-50 disabled:opacity-50"
                        onClick={() =>
                          run(() => supabase.rpc('mark_qr_printed', { p_qr_ids: [current.id] }),
                            `Table ${current.table_label} is marked as printed.`)}
                      >
                        Mark as printed
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>

            <div className="flex flex-col gap-4">
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-ink-600">Table</span>
                <select className={field} value={current?.id ?? ''}
                  onChange={(e) => setSelected(e.target.value)}>
                  {visible.map((c) => (
                    <option key={c.id} value={c.id}>
                      Table {c.table_label}{c.zone ? ` · ${c.zone}` : ''}
                      {c.needs_printing ? ' · needs printing' : ''}
                    </option>
                  ))}
                </select>
              </label>

              {current && (
                <>
                  <TemplatePicker
                    templates={templates}
                    chosen={current.template_key}
                    code={current.public_code}
                    tableLabel={current.table_label}
                    restaurantName={current.design.name ?? restaurantName}
                    primary={current.design.primary ?? brandPrimary ?? '#ec5a45'}
                    accent={current.design.accent ?? brandAccent ?? '#e3a13c'}
                    caption={current.custom_caption}
                    disabled={busy}
                    onChoose={(key) =>
                      run(() => supabase.rpc('set_qr_design', {
                        p_qr_id: current.id, p_template_key: key,
                      }), 'Design changed — this sticker needs reprinting.')}
                  />

                  <label className="flex flex-col gap-1 text-sm">
                    <span className="text-ink-600">Wording</span>
                    <input
                      className={field}
                      defaultValue={current.custom_caption ?? ''}
                      placeholder="Scan to place order"
                      disabled={busy}
                      onBlur={(e) => {
                        if (e.target.value === (current.custom_caption ?? '')) return;
                        run(() => supabase.rpc('set_qr_design', {
                          p_qr_id: current.id, p_caption: e.target.value,
                        }), 'Wording saved.');
                      }}
                    />
                  </label>

                  <div className="rounded-lg border border-ink-200 p-3 text-sm">
                    <p className="font-medium text-ink-800">Code {current.public_code}</p>
                    <p className="mt-1 text-xs text-ink-500">
                      Scanned {current.scan_count}{' '}
                      {current.scan_count === 1 ? 'time' : 'times'}
                      {current.printed_at
                        ? ` · printed ${new Date(current.printed_at).toLocaleDateString()}`
                        : ' · not printed yet'}
                    </p>
                    {rotating === current.id ? (
                      <div className="mt-3 rounded-lg border border-err-soft bg-err-tint p-3">
                        <p className="text-xs text-err">
                          The sticker on table {current.table_label} stops working the
                          moment you do this. Anyone who scans it gets an error
                          until you print and stick the new one.
                        </p>
                        <textarea
                          className={`${field} mt-2 w-full text-xs`}
                          rows={2}
                          placeholder="Why are you replacing it?"
                          value={rotateReason}
                          onChange={(e) => setRotateReason(e.target.value)}
                        />
                        <div className="mt-2 flex gap-2">
                          <button
                            type="button"
                            disabled={busy || !rotateReason.trim()}
                            className="btn-s rounded-lg bg-err px-3 py-1.5 text-xs text-ink-50 disabled:opacity-50"
                            onClick={async () => {
                              const reason = rotateReason;
                              setRotating(null);
                              setRotateReason('');
                              setBusy(true); setError(null); setNote(null);
                              const { data, error: e } = await supabase.rpc('rotate_qr_code', {
                                p_qr_id: current.id, p_reason: reason,
                              });
                              if (e) setError(e.message);
                              else {
                                // Follow the table, not the row. Rotating
                                // retires this row and inserts another, so
                                // the id being tracked stops existing and the
                                // panel fell back to the first table in the
                                // list — leaving whoever just replaced table
                                // 7's code looking at table 1, with the new
                                // sticker they need to print now off screen.
                                const next = (data as { qr_id?: string } | null)?.qr_id;
                                if (next) setSelected(next);
                                setNote('A new code was issued. Print and stick the new sticker.');
                                await refresh();
                              }
                              setBusy(false);
                            }}
                          >
                            Replace it
                          </button>
                          <button
                            type="button"
                            className="btn-s rounded-lg border border-ink-300 px-3 py-1.5 text-xs"
                            onClick={() => { setRotating(null); setRotateReason(''); }}
                          >
                            Keep it
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={busy}
                        className="btn-s mt-3 rounded-lg border border-err-soft px-3 py-1.5 text-xs text-err disabled:opacity-50"
                        onClick={() => setRotating(current.id)}
                      >
                        Replace this code
                      </button>
                    )}
                  </div>
                </>
              )}

              <div className="rounded-lg border border-ink-200 p-3">
                <p className="text-sm font-medium text-ink-800">Apply to every table</p>
                <p className="mt-1 text-xs text-ink-500">
                  Uses your branding as it stands today.
                </p>
                {/* The same tiles, drawn with whichever table is in front,
                    so "apply to every table" is not chosen from a list of
                    words either. */}
                {sample && (
                  <div className="mt-2">
                    <TemplatePicker
                      templates={templates}
                      chosen={bulkTemplate}
                      code={sample.public_code}
                      tableLabel={sample.table_label}
                      restaurantName={restaurantName}
                      primary={brandPrimary ?? '#ec5a45'}
                      accent={brandAccent ?? '#e3a13c'}
                      caption={bulkCaption || null}
                      disabled={busy}
                      onChoose={setBulkTemplate}
                    />
                  </div>
                )}
                <input className={`${field} mt-2 w-full`} placeholder="Wording (optional)"
                  value={bulkCaption} onChange={(e) => setBulkCaption(e.target.value)} />
                <button
                  type="button"
                  disabled={busy || !branch}
                  className="mt-2 w-full rounded-lg bg-ink-900 px-3 py-2 text-sm text-ink-50 disabled:opacity-50"
                  onClick={() =>
                    run(() => supabase.rpc('apply_qr_design', {
                      p_branch_id: branch,
                      p_template_key: bulkTemplate,
                      p_caption: bulkCaption || null,
                      p_only_unprinted: true,
                    }), 'Restyled every code that has not been printed yet.')}
                >
                  Restyle the ones not yet printed
                </button>
                <p className="mt-2 text-xs text-ink-500">
                  Stickers already on tables are left alone, so the room stays
                  consistent. To change those too, restyle them one at a time
                  and reprint the lot.
                </p>
              </div>
            </div>
          </div>
        </>
      )}
    </Card>
  );
}
