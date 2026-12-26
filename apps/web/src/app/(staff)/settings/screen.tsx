'use client';

import { useRouter } from 'next/navigation';

import { useCallback, useMemo, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { AppearanceSection } from './appearance';
import { ReviewsSection } from './reviews';
import { HoursSection } from './hours';
import { Pos, type PosRow } from './pos';
import { Printers, type AgentRow, type PrinterRow } from './printers';
import { QrDesigner, type QrRow, type TemplateRow } from './qr-designer';
import { WhatsAppConnection } from './whatsapp-connection';
import { Card, Pill } from '@/components/ui';
import { LOCALES, WHATSAPP_EVENTS, type BranchRow, type BrandingRow, type UpiRow, type WhatsAppConnectionRow, type WhatsAppRow } from './types';

type Props = {
  allowed: { payments: boolean; whatsapp: boolean; branding: boolean; geofence: boolean;
    printers: boolean;
    qr: boolean;
    pos: boolean };
  restaurant: BrandingRow | null;
  branches: BranchRow[];
  upi: UpiRow[];
  whatsapp: WhatsAppRow | null;
  connections: WhatsAppConnectionRow[];
  agents: AgentRow[];
  printers: PrinterRow[];
  pos: PosRow[];
  qrCodes: QrRow[];
  qrTemplates: TemplateRow[];
  branchId: string | null;
  restaurantId: string;
};

export function SettingsScreen({ allowed, restaurant, branches, upi, whatsapp, restaurantId,
  connections, agents, printers, pos, qrCodes, qrTemplates, branchId,
}: Props) {
  const supabase = useMemo(() => createClient(), []);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const router = useRouter();

  const run = useCallback(
    async (success: string, work: () => PromiseLike<{ error: { message: string } | null }>) => {
      setBusy(true);
      setError(null);
      setSaved(null);
      const { error: failure } = await work();
      if (failure) {
        setError(failure.message);
      } else {
        setSaved(success);
        // Everything on this screen is rendered from props the server
        // fetched. Writing to the database without asking for those props
        // again leaves the page showing the old value under a green
        // "Saved." — which is the worst of both, because the save really
        // did happen and the screen says otherwise. Text inputs hid it by
        // keeping their own typed value; the theme picker, which draws its
        // selection from the prop, is what exposed it.
        router.refresh();
      }
      setBusy(false);
    },
    [router],
  );

  return (
    <div className="space-y-4">
      <h1 className="text-[22px] font-bold">Settings</h1>

      {saved ? (
        <p role="status" className="rounded-md bg-ok-tint px-3 py-2 text-sm text-ok">
          {saved}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="rounded-md bg-err-tint px-3 py-2 text-sm text-err">
          {error}
        </p>
      ) : null}

      {allowed.payments ? (
        <PaymentSection
          branches={branches}
          upi={upi}
          busy={busy}
          onRotate={(branchId, vpa, payee) =>
            run('Payment account updated.', async () => {
              const { data, error: failure } = await supabase.rpc('set_upi_account', {
                p_branch_id: branchId,
                p_upi_vpa: vpa,
                p_payee_name: payee,
              });
              if (!failure && data && (data as { changed?: boolean }).changed === false) {
                return { error: { message: String((data as { message?: string }).message) } };
              }
              return { error: failure };
            })
          }
          onToggle={(id, patch) =>
            run('Saved.', () => supabase.from('upi_configs').update(patch).eq('id', id))
          }
        />
      ) : null}

      {/* The account itself, before the switches that use it: a switch
          that cannot send is a switch that lies. */}
      {allowed.whatsapp ? (
        <WhatsAppConnection
          branches={branches}
          connections={connections}
          canEdit={allowed.whatsapp}
        />
      ) : null}

      {allowed.whatsapp ? (
        <WhatsAppSection
          settings={whatsapp}
          busy={busy}
          onPatch={(patch) =>
            run('WhatsApp settings saved.', () =>
              supabase
                .from('whatsapp_settings')
                .upsert({ restaurant_id: restaurantId, ...patch }, { onConflict: 'restaurant_id' }),
            )
          }
        />
      ) : null}

      {/* Appearance first: it is the part an owner actually comes here to
          change, and the part a guest sees. The details card below is
          paperwork — GSTIN, FSSAI, the legal name. */}
      {allowed.branding && restaurant ? (
        <AppearanceSection
          restaurant={restaurant}
          onPatch={(patch) =>
            run('Appearance saved.', () =>
              supabase.from('restaurants').update(patch).eq('id', restaurantId),
            )
          }
        />
      ) : null}

      {allowed.branding && restaurant ? (
        <BrandingSection
          restaurant={restaurant}
          busy={busy}
          onPatch={(patch) =>
            run('Branding saved.', () =>
              supabase.from('restaurants').update(patch).eq('id', restaurantId),
            )
          }
        />
      ) : null}

      {allowed.branding && branches.length > 0 ? (
        <Card title="Receipt address and GSTIN">
          <p className="mb-3 text-xs text-ink-500">These details appear on new receipts and invoices. Blank branch GSTIN uses the restaurant GSTIN. Existing bills keep their original details.</p>
          <div className="space-y-4">{branches.map(branch => (
            <ReceiptIdentityBranch key={branch.id} branch={branch} busy={busy}
              onPatch={(patch) => run('Receipt details saved.', () => supabase.from('branches').update(patch).eq('id', branch.id).eq('restaurant_id', restaurantId))} />
          ))}</div>
        </Card>
      ) : null}

      {allowed.branding && branches.length > 0 ? (
        <HoursSection branches={branches} onChanged={() => router.refresh()} />
      ) : null}

      {allowed.branding && branches.length > 0 ? (
        <ReviewsSection branches={branches} onChanged={() => router.refresh()} />
      ) : null}

      {allowed.qr ? (
        <QrDesigner
          codes={qrCodes}
          templates={qrTemplates}
          branches={branches}
          branchId={branchId}
          restaurantName={restaurant?.name ?? 'Your restaurant'}
          brandPrimary={restaurant?.brand_primary ?? null}
          brandAccent={restaurant?.brand_accent ?? null}
        />
      ) : null}

      {allowed.printers ? (
        <Printers
          agents={agents}
          printers={printers}
          branches={branches}
          branchId={branchId}
          restaurantId={restaurantId}
        />
      ) : null}

      {allowed.pos ? (
        <Pos integrations={pos} branches={branches} restaurantId={restaurantId} />
      ) : null}

      {allowed.geofence ? (
        <GeofenceSection
          branches={branches}
          busy={busy}
          onPatch={(id, patch) =>
            run('Location check saved.', () => supabase.from('branches').update(patch).eq('id', id))
          }
        />
      ) : null}
    </div>
  );
}

/**
 * Changing the UPI account is not an edit — it opens a new version and closes
 * the old one, so a payment taken last week still points at the account that
 * actually received it. The screen says so, because otherwise "change" reads
 * as "correct a typo" and someone will use it that way.
 */
function PaymentSection({
  branches,
  upi,
  busy,
  onRotate,
  onToggle,
}: {
  branches: BranchRow[];
  upi: UpiRow[];
  busy: boolean;
  onRotate: (branchId: string, vpa: string, payee: string) => void;
  onToggle: (id: string, patch: Partial<UpiRow>) => void;
}) {
  return (
    <Card title="Payments">
      <div className="space-y-4">
        {branches.map((branch) => {
          const current = upi.find((u) => u.branch_id === branch.id) ?? null;
          return <PaymentBranch key={branch.id} branch={branch} current={current} busy={busy} onRotate={onRotate} onToggle={onToggle} />;
        })}
      </div>
    </Card>
  );
}

function PaymentBranch({
  branch,
  current,
  busy,
  onRotate,
  onToggle,
}: {
  branch: BranchRow;
  current: UpiRow | null;
  busy: boolean;
  onRotate: (branchId: string, vpa: string, payee: string) => void;
  onToggle: (id: string, patch: Partial<UpiRow>) => void;
}) {
  const [vpa, setVpa] = useState(current?.upi_vpa ?? '');
  const [payee, setPayee] = useState(current?.payee_name ?? '');
  const [changing, setChanging] = useState(false);

  return (
    <div className="rounded-md border border-ink-200 p-3">
      <p className="mb-2 font-medium">{branch.name}</p>

      {current ? (
        <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
          <span className="font-mono">{current.upi_vpa}</span>
          <span className="text-ink-500">{current.payee_name}</span>
          <button
            type="button"
            disabled={busy}
            onClick={() => onToggle(current.id, { upi_enabled: !current.upi_enabled })}
            className={`rounded-md px-2 py-1 text-xs ${
              current.upi_enabled ? 'bg-ink-900 text-ink-50' : 'border border-ink-300'
            }`}
          >
            UPI {current.upi_enabled ? 'on' : 'off'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => onToggle(current.id, { cash_enabled: !current.cash_enabled })}
            className={`rounded-md px-2 py-1 text-xs ${
              current.cash_enabled ? 'bg-ink-900 text-ink-50' : 'border border-ink-300'
            }`}
          >
            Cash {current.cash_enabled ? 'on' : 'off'}
          </button>
        </div>
      ) : (
        <p className="mb-2 text-sm text-warn">
          No UPI account set — guests at this branch can only pay cash.
        </p>
      )}

      {changing || !current ? (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            onRotate(branch.id, vpa.trim(), payee.trim());
            setChanging(false);
          }}
        >
          <div className="flex flex-wrap gap-2">
            <input
              value={vpa}
              onChange={(e) => setVpa(e.target.value)}
              placeholder="restaurant@okaxis"
              className="min-w-0 flex-1 rounded-md border border-ink-300 px-2 py-1.5 font-mono text-sm"
            />
            <input
              value={payee}
              onChange={(e) => setPayee(e.target.value)}
              placeholder="Name the guest will see"
              className="min-w-0 flex-1 rounded-md border border-ink-300 px-2 py-1.5 text-sm"
            />
          </div>
          <p className="text-xs text-ink-500">
            This does not edit the current account — it keeps it, closed, so every payment it
            took still points at it. New collections go to the new one.
          </p>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={busy}
              className="pressable rounded-md bg-[var(--action)] px-3 py-1.5 text-sm text-[var(--on-action)] disabled:opacity-40"
            >
              {current ? 'Switch to this account' : 'Set the account'}
            </button>
            {current ? (
              <button
                type="button"
                onClick={() => setChanging(false)}
                className="rounded-md border border-ink-300 px-3 py-1.5 text-sm"
              >
                Cancel
              </button>
            ) : null}
          </div>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => setChanging(true)}
          className="rounded-md border border-ink-300 px-3 py-1.5 text-sm"
        >
          Change account
        </button>
      )}
    </div>
  );
}

function WhatsAppSection({
  settings,
  busy,
  onPatch,
}: {
  settings: WhatsAppRow | null;
  busy: boolean;
  onPatch: (patch: Partial<WhatsAppRow>) => void;
}) {
  const s = settings;

  return (
    <Card title="WhatsApp">
      {s?.paused_by_admin ? (
        <p className="mb-2 rounded-md bg-err-tint px-3 py-2 text-sm text-err">
          Paused by the platform{s.paused_reason ? `: ${s.paused_reason}` : ''}. Nothing will be
          sent until that is lifted, whatever is switched on below.
        </p>
      ) : null}

      <div className="mb-3 flex items-center gap-3">
        <button
          type="button"
          disabled={busy}
          onClick={() => onPatch({ automation_enabled: !(s?.automation_enabled ?? false) })}
          className={`rounded-md px-3 py-1.5 text-sm ${
            s?.automation_enabled ? 'bg-ink-900 text-ink-50' : 'border border-ink-300'
          }`}
        >
          {s?.automation_enabled ? 'Messages are on' : 'Messages are off'}
        </button>
        {!s?.automation_enabled ? (
          <span className="text-xs text-ink-500">
            The switches below do nothing until this is on.
          </span>
        ) : null}
      </div>

      <ul className="grid gap-1 sm:grid-cols-2">
        {WHATSAPP_EVENTS.map((event) => {
          const on = Boolean(s?.[event.key]);
          return (
            <li key={String(event.key)}>
              <button
                type="button"
                disabled={busy || !s?.automation_enabled}
                onClick={() => onPatch({ [event.key]: !on } as Partial<WhatsAppRow>)}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-ink-50 disabled:opacity-40"
              >
                <span
                  className={`h-4 w-4 shrink-0 rounded border ${
                    on ? 'border-ink-900 bg-ink-900' : 'border-ink-300'
                  }`}
                />
                {event.label}
              </button>
            </li>
          );
        })}
      </ul>

      <div className="mt-3 border-t border-ink-200 pt-3">
        <p className="mb-1 text-xs font-medium uppercase tracking-wide text-ink-400">
          Promotions
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={busy}
            onClick={() => onPatch({ send_promotions: !(s?.send_promotions ?? false) })}
            className={`rounded-md px-3 py-1.5 text-sm ${
              s?.send_promotions ? 'bg-ink-900 text-ink-50' : 'border border-ink-300'
            }`}
          >
            {s?.send_promotions ? 'Promotions on' : 'Promotions off'}
          </button>
          <label className="text-sm">
            <span className="mr-2 text-ink-500">Most per customer per week</span>
            <input
              type="number"
              min={0}
              max={14}
              defaultValue={s?.max_promos_per_customer_per_week ?? 2}
              onBlur={(e) => {
                const next = Number(e.target.value);
                if (Number.isFinite(next) && next !== s?.max_promos_per_customer_per_week) {
                  onPatch({ max_promos_per_customer_per_week: next });
                }
              }}
              className="w-16 rounded-md border border-ink-300 px-2 py-1 text-sm"
            />
          </label>
          <Pill tone="info">
            Quiet {s?.promo_quiet_hours_from ?? '21:00'}–{s?.promo_quiet_hours_to ?? '09:00'}
          </Pill>
        </div>
        <p className="mt-1 text-xs text-ink-500">
          Marketing goes only to customers who opted in, whatever is set here — consent is
          checked again when each message is queued.
        </p>
      </div>
    </Card>
  );
}

function ReceiptIdentityBranch({ branch, busy, onPatch }: {
  branch: BranchRow; busy: boolean; onPatch: (patch: Partial<BranchRow>) => void;
}) {
  const [draft, setDraft] = useState(branch);
  const fields = [
    ['address_line1', 'Address line 1'], ['address_line2', 'Address line 2'],
    ['city', 'City'], ['state', 'State'], ['postal_code', 'Postal code'], ['gstin', 'Branch GSTIN (optional)'],
  ] as const;
  return (
    <form className="space-y-2 rounded-md border border-ink-200 p-3" onSubmit={e => {
      e.preventDefault();
      const patch = Object.fromEntries(fields.map(([key]) => [key, draft[key]?.trim() || null])) as Partial<BranchRow>;
      if (patch.gstin) patch.gstin = patch.gstin.toUpperCase();
      onPatch(patch);
    }}>
      <p className="font-medium">{branch.name}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        {fields.map(([key, label]) => <Text key={key} label={label} value={draft[key] ?? ''}
          onChange={value => setDraft({ ...draft, [key]: value })} />)}
      </div>
      <button type="submit" disabled={busy} className="rounded-md bg-[var(--action)] px-3 py-2 text-sm text-[var(--on-action)] disabled:opacity-40">Save receipt details</button>
    </form>
  );
}

function BrandingSection({
  restaurant,
  busy,
  onPatch,
}: {
  restaurant: BrandingRow;
  busy: boolean;
  onPatch: (patch: Partial<BrandingRow>) => void;
}) {
  const [draft, setDraft] = useState(restaurant);

  return (
    <Card title="Restaurant and branding">
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          onPatch({
            name: draft.name,
            tagline: draft.tagline?.trim() || null,
            legal_name: draft.legal_name || null,
            contact_phone: draft.contact_phone || null,
            contact_email: draft.contact_email || null,
            gstin: draft.gstin ? draft.gstin.toUpperCase() : null,
            fssai_licence_no: draft.fssai_licence_no || null,
            logo_url: draft.logo_url || null,
            banner_url: draft.banner_url || null,
            brand_primary: draft.brand_primary,
            brand_accent: draft.brand_accent,
            welcome_message: draft.welcome_message || null,
            default_locale: draft.default_locale,
            // Empty means "we have not said", which is not the same as a
            // rating of zero, so an empty box clears the column rather
            // than storing 0 and hiding it behind a rule.
            rating: draft.rating === null || String(draft.rating) === '' ? null : Number(draft.rating),
            rating_count:
              draft.rating_count === null || String(draft.rating_count) === ''
                ? null
                : Number(draft.rating_count),
          });
        }}
      >
        <div className="grid gap-2 sm:grid-cols-2">
          <Text label="Name guests see" value={draft.name} onChange={(v) => setDraft({ ...draft, name: v })} />
          <Text
            label="One line about the place"
            value={draft.tagline ?? ''}
            onChange={(v) => setDraft({ ...draft, tagline: v })}
            hint="Under the name on the welcome screen, e.g. “Hyderabadi kitchen and tandoor”. Up to 80 characters."
          />
          <Text label="Legal name" value={draft.legal_name ?? ''} onChange={(v) => setDraft({ ...draft, legal_name: v })} />
          <Text label="Phone" value={draft.contact_phone ?? ''} onChange={(v) => setDraft({ ...draft, contact_phone: v })} />
          <Text label="Email" value={draft.contact_email ?? ''} onChange={(v) => setDraft({ ...draft, contact_email: v })} />
          <Text
            label="GSTIN"
            value={draft.gstin ?? ''}
            onChange={(v) => setDraft({ ...draft, gstin: v })}
            hint="15 characters, printed on every invoice"
          />
          <Text label="FSSAI licence" value={draft.fssai_licence_no ?? ''} onChange={(v) => setDraft({ ...draft, fssai_licence_no: v })} />
          <Text
            label="Rating shown to guests"
            value={draft.rating === null || draft.rating === undefined ? '' : String(draft.rating)}
            onChange={(v) => setDraft({ ...draft, rating: v.trim() === '' ? null : (Number(v) as number) })}
            hint="0 to 5, on the welcome screen under your name. Leave it empty to show nothing. This is your own figure — TableTap does not read it from Google or anywhere else, so put down what you can stand behind."
          />
          <Text
            label="Number of ratings"
            value={draft.rating_count === null || draft.rating_count === undefined ? '' : String(draft.rating_count)}
            onChange={(v) => setDraft({ ...draft, rating_count: v.trim() === '' ? null : (Number(v) as number) })}
            hint="Shown beside the rating, so a guest can see what it stands for."
          />
          <Text label="Logo URL" value={draft.logo_url ?? ''} onChange={(v) => setDraft({ ...draft, logo_url: v })} />
          <Text
            label="Banner image URL"
            value={draft.banner_url ?? ''}
            onChange={(v) => setDraft({ ...draft, banner_url: v })}
            hint="Across the top of the welcome screen a guest sees after scanning. A photo of the room reads better than a close-up of one dish. Left empty, the welcome screen uses your brand colours instead."
          />
          <label className="block">
            <span className="mb-1 block text-xs text-ink-500">Default language</span>
            <select
              value={draft.default_locale}
              onChange={(e) => setDraft({ ...draft, default_locale: e.target.value })}
              className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm"
            >
              {LOCALES.map(([code, label]) => (
                <option key={code} value={code}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="flex flex-wrap gap-4">
          {(['brand_primary', 'brand_accent'] as const).map((key) => (
            <label key={key} className="flex items-center gap-2 text-sm">
              <input
                type="color"
                value={draft[key] ?? '#111827'}
                onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                className="h-8 w-12 rounded border border-ink-300"
              />
              {key === 'brand_primary' ? 'Primary' : 'Accent'}
            </label>
          ))}
        </div>

        <label className="block">
          <span className="mb-1 block text-xs text-ink-500">Welcome message on the menu</span>
          <textarea
            value={draft.welcome_message ?? ''}
            onChange={(e) => setDraft({ ...draft, welcome_message: e.target.value })}
            rows={2}
            className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm"
          />
        </label>

        <button
          type="submit"
          disabled={busy}
          className="pressable rounded-md bg-[var(--action)] px-3 py-1.5 text-sm text-[var(--on-action)] disabled:opacity-40"
        >
          Save
        </button>
      </form>
    </Card>
  );
}

/**
 * Fill a branch's coordinates from the device asking.
 *
 * Typing a latitude by hand means finding the place on a map, reading two
 * numbers off it and not transposing them — and a transposed pair does not
 * look wrong, it just quietly puts the restaurant in the sea and refuses
 * every guest. Standing in the dining room and pressing a button is the
 * same answer without that failure.
 *
 * The accuracy the browser reports is shown rather than hidden. A reading
 * good to 2000m, which is what a laptop on wi-fi usually gives, would set a
 * geofence centred up to two kilometres from the building; the owner should
 * see that and press it again on a phone rather than find out from guests
 * who cannot order.
 */
function DetectLocation({
  branchId,
  busy,
  onPatch,
}: {
  branchId: string;
  busy: boolean;
  onPatch: (id: string, patch: Partial<BranchRow>) => void;
}) {
  const [state, setState] = useState<'idle' | 'asking'>('idle');
  const [note, setNote] = useState<string | null>(null);

  function detect() {
    if (!('geolocation' in navigator)) {
      setNote('This device cannot report a position.');
      return;
    }
    setState('asking');
    setNote(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setState('idle');
        const accuracy = Math.round(pos.coords.accuracy);
        onPatch(branchId, {
          latitude: Number(pos.coords.latitude.toFixed(6)),
          longitude: Number(pos.coords.longitude.toFixed(6)),
        });
        setNote(
          accuracy > 100
            ? `Set, but this device is only sure to about ${accuracy} m. Try again on a phone standing inside the restaurant.`
            : `Set from this device, accurate to about ${accuracy} m.`,
        );
      },
      (err) => {
        setState('idle');
        setNote(
          err.code === err.PERMISSION_DENIED
            ? 'This device refused to share its position. Allow location for this site, or type the coordinates below.'
            : 'Could not get a position. Type the coordinates below instead.',
        );
      },
      // A geofence centre is worth waiting for, and a cached fix from
      // another part of town is exactly what must not be used here.
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 0 },
    );
  }

  return (
    <div className="mt-2">
      <button
        type="button"
        disabled={busy || state === 'asking'}
        onClick={detect}
        className="btn-s rounded-md border border-ink-300 px-3 text-xs"
      >
        {state === 'asking' ? 'Asking this device…' : 'Detect from this device'}
      </button>
      {note && <p className="mt-1 text-xs text-ink-600">{note}</p>}
    </div>
  );
}

/**
 * The geofence (requirement 4). The screen states the limit rather than
 * implying the check is airtight: a determined phone can report any position
 * it likes, so this stops the accidental order from the car park, not fraud.
 */
function GeofenceSection({
  branches,
  busy,
  onPatch,
}: {
  branches: BranchRow[];
  busy: boolean;
  onPatch: (id: string, patch: Partial<BranchRow>) => void;
}) {
  return (
    <Card title="Ordering from inside the restaurant">
      <p className="mb-3 text-sm text-ink-500">
        Stops a guest ordering from the car park or from home after sharing a QR photo. It is not
        proof of presence — a phone can be told to report any position — so treat it as a nudge,
        not a lock.
      </p>
      <div className="space-y-3">
        {branches.map((branch) => (
          <div key={branch.id} className="rounded-md border border-ink-200 p-3">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <span className="flex-1 font-medium">{branch.name}</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => onPatch(branch.id, { geofence_enabled: !branch.geofence_enabled })}
                className={`rounded-md px-3 py-1.5 text-sm ${
                  branch.geofence_enabled ? 'bg-ink-900 text-ink-50' : 'border border-ink-300'
                }`}
              >
                {branch.geofence_enabled ? 'Checking location' : 'Not checking'}
              </button>
            </div>

            {branch.latitude === null || branch.longitude === null ? (
              <p className="text-sm text-warn">
                No coordinates set, so the check cannot run whatever the switch says.
              </p>
            ) : (
              <p className="text-xs text-ink-500">
                {branch.latitude.toFixed(5)}, {branch.longitude.toFixed(5)}
              </p>
            )}

            <DetectLocation branchId={branch.id} busy={busy} onPatch={onPatch} />

            <div className="mt-2 grid gap-2 sm:grid-cols-3">
              <label className="block">
                <span className="mb-1 block text-xs text-ink-500">Latitude</span>
                <input
                  // Keyed on the value: these are uncontrolled, so a
                  // coordinate written by Detect would not reach the box
                  // without remounting it, and the owner would be told it
                  // was set while reading the old number.
                  key={String(branch.latitude)}
                  defaultValue={branch.latitude ?? ''}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    const next = v === '' ? null : Number(v);
                    if (next === null || Number.isFinite(next)) {
                      if (next !== branch.latitude) onPatch(branch.id, { latitude: next });
                    }
                  }}
                  inputMode="decimal"
                  className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm"
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs text-ink-500">Longitude</span>
                <input
                  key={String(branch.longitude)}
                  defaultValue={branch.longitude ?? ''}
                  onBlur={(e) => {
                    const v = e.target.value.trim();
                    const next = v === '' ? null : Number(v);
                    if (next === null || Number.isFinite(next)) {
                      if (next !== branch.longitude) onPatch(branch.id, { longitude: next });
                    }
                  }}
                  inputMode="decimal"
                  className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm"
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs text-ink-500">Radius (m)</span>
                <input
                  type="number"
                  min={20}
                  max={5000}
                  defaultValue={branch.geofence_radius_m}
                  onBlur={(e) => {
                    const next = Number(e.target.value);
                    if (Number.isFinite(next) && next !== branch.geofence_radius_m) {
                      onPatch(branch.id, { geofence_radius_m: next });
                    }
                  }}
                  className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm"
                />
              </label>
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

function Text({
  label,
  value,
  onChange,
  hint,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: string;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-ink-500">{label}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm"
      />
      {hint ? <span className="mt-0.5 block text-xs text-ink-400">{hint}</span> : null}
    </label>
  );
}
