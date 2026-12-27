import { redirect } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { Card, EmptyState, Money, Pill, Stat } from '@/components/ui';
import {
  AdminConsole,
  type HealthRow,
  type InvoiceRow,
  type JobRunRow,
  type OverviewRow,
  type PlanRow,
} from './console';
import { AdminTabs } from './tabs';
import type { FeatureFlagRow, PlanCatalogueRow } from './plan-builder';
import { SupportScreen } from '../(staff)/support/support';
import { WebsiteAdmin } from './website';
import { AppReleases, type ReleaseRow } from './app-releases';
import { VoiceLibrary, type ClipRow } from './voice-library';
import type { TicketRow } from '../(staff)/support/types';

export const dynamic = 'force-dynamic';

/**
 * Super Admin (module 54).
 *
 * The comment that stood here claimed the database was the whole boundary —
 * that a restaurant owner who navigated here would see an empty table. That
 * was not true, and driving the page proved it: v_platform_overview is
 * security_invoker over `restaurants`, and a tenant's own RLS policy lets an
 * owner read their own row. So an owner reached a console headed "Platform"
 * showing one restaurant, its monthly recurring revenue and its outstanding
 * invoices — all their own data, no cross-tenant leak, and still a screen
 * they have no business being on.
 *
 * adminRow was already being fetched and used for nothing but two props.
 * Now it is the gate as well. The database boundary still holds underneath
 * and is what keeps one tenant out of another's data; this stops the screen
 * rendering at all for somebody who is not the platform.
 */
export default async function AdminPage() {
  const supabase = await createClient();

  const { data: me } = await supabase.auth.getUser();
  const { data: adminRow } = me.user
    ? await supabase.from('platform_admins').select('id, admin_role').eq('auth_user_id', me.user.id).maybeSingle()
    : { data: null };
  if (!adminRow) redirect('/');

  const [
    { data: restaurants },
    plans,
    invoices,
    jobRuns,
    health,
    catalogue,
    features,
    tickets,
    releases,
    clips,
    siteDocs,
    sitePublications,
    siteMedia,
    siteFeatures,
    siteSolutions,
    siteTestimonials,
    siteFaqs,
    siteLegal,
    siteShowcase,
  ] = await Promise.all([
    supabase.from('v_platform_overview').select('*').order('onboarded_at', { ascending: false }),
    supabase
      .from('plans')
      .select('id, code, name, price_monthly_paise, price_annual_paise, trial_days, max_branches, max_tables, max_staff, visibility, is_active, sort_order')
      .order('sort_order'),
    supabase
      .from('subscription_invoices')
      .select('id, restaurant_id, invoice_number, due_on, period_start, period_end, total_paise, amount_paid_paise, status')
      .in('status', ['issued', 'partially_paid'])
      .order('due_on'),
    // The runner's history, which is the only place a sweep that stopped
    // running looks different from a sweep with nothing to do.
    supabase
      .from('job_runs')
      .select('id, job_name, started_at, outcome, affected, error_message')
      .order('started_at', { ascending: false })
      .limit(50),
    // The latest answer per integration across every tenant. The admin policy
    // on the table underneath is what makes this one query rather than one
    // per restaurant.
    supabase
      .from('v_integration_health')
      .select('restaurant_id, integration_kind, subject_id, status, detail, checked_at')
      .order('status'),
    // Across every restaurant: the admin policy on support_tickets is what
    // makes this one query rather than one per tenant.
    supabase
      .from('v_plan_catalogue')
      .select('*')
      .order('sort_order'),
    supabase
      .from('feature_flags')
      .select('key, label, category, is_core')
      .order('sort_order'),
    supabase
      .from('v_support_tickets')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100),
    // Every build ever uploaded, newest first: the published one and the
    // ones it replaced. Unpublishing is how a bad build is withdrawn, so
    // the history has to stay visible.
    supabase
      .from('app_releases')
      .select('id, platform, version_name, version_code, file_url, file_size_bytes, release_notes, is_published, published_at, created_at')
      .eq('platform', 'android')
      .order('version_code', { ascending: false }),
    // The shared clip library. Ordered so a language's clips sit together
    // and the list reads the way somebody recording them thinks.
    supabase
      .from('voice_clips')
      .select('id, kind, language, clip_key, audio_url, transcript, is_active')
      .order('language')
      .order('kind')
      .order('clip_key'),
    // The website's own content, read here with everything else so the
    // Website tab opens with the site on it rather than blank.
    supabase.from('website_documents').select('key, label, content').order('key'),
    supabase.from('website_publications')
      .select('version_no, note, published_at, is_current, rolled_back_from')
      .order('version_no', { ascending: false }).limit(50),
    supabase.from('website_media').select('id, url, alt_text, title, created_at, mime_type, revisions:website_media_revisions(version_no, storage_path, mime_type, alt_text, description, created_at)')
      .eq('is_active', true).order('created_at', { ascending: false }),
    supabase.from('website_features').select('*').order('sort_order').order('created_at'),
    supabase.from('website_solutions').select('*').order('sort_order').order('created_at'),
    supabase.from('website_testimonials').select('*').order('sort_order').order('created_at'),
    supabase.from('website_faqs').select('*').order('sort_order').order('created_at'),
    supabase.from('website_legal_pages').select('*').order('sort_order').order('created_at'),
    supabase.from('website_showcase').select('*').order('sort_order').order('created_at'),
  ]);

  const rows = restaurants ?? [];
  const active = rows.filter((r) => r.subscription_status === 'active').length;
  const trialing = rows.filter((r) => r.subscription_status === 'trialing').length;
  const mrr = rows
    .filter((r) => r.subscription_status === 'active' && r.billing_period === 'monthly')
    .reduce((s, r) => s + Number(r.period_price_paise ?? 0), 0);
  const outstanding = rows.reduce((s, r) => s + Number(r.outstanding_saas_paise ?? 0), 0);

  return (
    <main className="mx-auto max-w-7xl px-4 py-6">
      <div className="flex items-baseline justify-between gap-3">
        <h1 className="text-[22px] font-bold text-ink-900">Platform</h1>
        {/* The console has no header of its own, and an administrator needs
            the same account page as everyone else — not least to change a
            password nobody else in this system is allowed to change for
            them. */}
        <Link
          href="/account"
          className="rounded-lg px-2 py-1 text-sm text-ink-500 transition-colors hover:bg-ink-50 hover:text-ink-900"
        >
          Your account
        </Link>
      </div>

      {/* The prototype's super admin is a row of tabs, not one page, and
          it is right: these are separate errands, not steps in one piece of
          work. Reaching the support tickets used to mean scrolling past
          every restaurant, every plan, every release and the whole voice
          library.

          The console appears in three of them. Its cards belong to three
          different errands but share one busy flag, one message line and
          one call() into the database, so it is mounted once per tab and
          told which cards that tab is for, rather than torn into three
          components that would each need a copy of all that. */}
      <AdminTabs
        tabs={[
          {
            key: 'overview',
            label: 'Overview',
            content: (
              <div className="space-y-6">
      <div className="mt-4 grid gap-3 sm:grid-cols-4">
        <Stat label="Restaurants" value={rows.length} hint={`${active} active · ${trialing} on trial`} />
        <Stat label="Monthly recurring" value={<Money paise={mrr} />} hint="Monthly plans only" />
        <Stat label="Outstanding" value={<Money paise={outstanding} />} hint="Unpaid subscription invoices" />
        <Stat label="Orders (30d)" value={rows.reduce((s, r) => s + Number(r.orders_last_30d ?? 0), 0)} />
      </div>

      <Card className="mt-6" title="Restaurants">
        {!rows.length ? (
          <EmptyState title="No restaurants visible" body="This view is restricted to platform administrators." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-ink-200 text-left text-xs uppercase tracking-wide text-ink-500">
                  <th className="py-2 pr-4 font-medium">Restaurant</th>
                  <th className="py-2 pr-4 font-medium">Plan</th>
                  <th className="py-2 pr-4 font-medium">Status</th>
                  <th className="py-2 pr-4 text-right font-medium">Branches</th>
                  <th className="py-2 pr-4 text-right font-medium">Tables</th>
                  <th className="py-2 pr-4 text-right font-medium">Orders 30d</th>
                  <th className="py-2 text-right font-medium">Renews</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {rows.map((r) => (
                  <tr key={r.restaurant_id}>
                    <td className="py-2 pr-4 font-medium text-ink-900">{r.name}</td>
                    <td className="py-2 pr-4 text-ink-600">{r.plan_name ?? '—'}</td>
                    <td className="py-2 pr-4">
                      <Pill tone={r.subscription_status === 'active' ? 'success' : 'warn'}>
                        {r.subscription_status ?? 'none'}
                      </Pill>
                    </td>
                    <td className="py-2 pr-4 text-right tabular text-ink-600">{r.branch_count}</td>
                    <td className="py-2 pr-4 text-right tabular text-ink-600">{r.table_count}</td>
                    <td className="py-2 pr-4 text-right tabular text-ink-600">{r.orders_last_30d}</td>
                    <td className="py-2 text-right tabular text-ink-500">
                      {r.current_period_end ? new Date(r.current_period_end).toLocaleDateString() : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
              </div>
            ),
          },
          {
            key: 'restaurants',
            label: 'Restaurants',
            content: (
              <AdminConsole
                show="restaurants"
                overview={rows as OverviewRow[]}
                plans={(plans.data ?? []) as PlanRow[]}
                planCatalogue={(catalogue.data ?? []) as PlanCatalogueRow[]}
                features={(features.data ?? []) as FeatureFlagRow[]}
                invoices={(invoices.data ?? []) as InvoiceRow[]}
                jobRuns={(jobRuns.data ?? []) as JobRunRow[]}
                health={(health.data ?? []) as HealthRow[]}
              />
            ),
          },
          {
            key: 'billing',
            label: 'Plans & billing',
            content: (
              <AdminConsole
                show="billing"
                overview={rows as OverviewRow[]}
                plans={(plans.data ?? []) as PlanRow[]}
                planCatalogue={(catalogue.data ?? []) as PlanCatalogueRow[]}
                features={(features.data ?? []) as FeatureFlagRow[]}
                invoices={(invoices.data ?? []) as InvoiceRow[]}
                jobRuns={(jobRuns.data ?? []) as JobRunRow[]}
                health={(health.data ?? []) as HealthRow[]}
              />
            ),
          },
          {
            key: 'website',
            label: 'Website',
            // Writing the public site is kept to super admins, as the brief
            // asks. A support admin still sees the tab: being told what the
            // website says is part of answering for it.
            content: (
              <WebsiteAdmin
                canWrite={adminRow.admin_role === 'super_admin'}
                initial={{
                  docs: siteDocs.data ?? [],
                  history: sitePublications.data ?? [],
                  media: siteMedia.data ?? [],
                  rows: {
                    features: siteFeatures.data ?? [],
                    solutions: siteSolutions.data ?? [],
                    testimonials: siteTestimonials.data ?? [],
                    faqs: siteFaqs.data ?? [],
                    legal: siteLegal.data ?? [],
                    showcase: siteShowcase.data ?? [],
                  },
                }}
              />
            ),
          },
          {
            key: 'app',
            label: 'App download',
            content: <AppReleases releases={(releases.data ?? []) as ReleaseRow[]} adminId={adminRow?.id ?? null} />,
          },
          {
            key: 'sound',
            label: 'Sound alerts',
            content: <VoiceLibrary clips={(clips.data ?? []) as ClipRow[]} adminId={adminRow.admin_role === 'super_admin' ? adminRow.id : null} />,
          },
          {
            key: 'support',
            label: 'Support',
            content: <SupportScreen initialTickets={(tickets.data ?? []) as TicketRow[]} canRaise={false} asPlatform />,
          },
          {
            key: 'health',
            label: 'Health & audit',
            content: (
              <AdminConsole
                show="health"
                overview={rows as OverviewRow[]}
                plans={(plans.data ?? []) as PlanRow[]}
                planCatalogue={(catalogue.data ?? []) as PlanCatalogueRow[]}
                features={(features.data ?? []) as FeatureFlagRow[]}
                invoices={(invoices.data ?? []) as InvoiceRow[]}
                jobRuns={(jobRuns.data ?? []) as JobRunRow[]}
                health={(health.data ?? []) as HealthRow[]}
              />
            ),
          },
        ]}
      />
    </main>
  );
}
