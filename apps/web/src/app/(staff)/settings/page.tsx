import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { can, getStaffIdentity } from '@/lib/auth';
import { type PosRow } from './pos';
import { type AgentRow, type PrinterRow } from './printers';
import { type QrRow, type TemplateRow } from './qr-designer';
import { VoiceSettings } from './voice-settings';
import { SettingsScreen } from './screen';
import type { BrandingRow, BranchRow, UpiRow, WhatsAppConnectionRow, WhatsAppRow } from './types';

export const dynamic = 'force-dynamic';

/**
 * Settings (requirements 23, 31, 32, 67, and the geofence of 4).
 *
 * One screen with sections rather than several routes, because these are all
 * "set up once, touch rarely" and splitting them would mean five places to
 * look for the thing you half-remember.
 *
 * Each section is gated on its own `config.*` permission — a manager who may
 * change printers but not where the money goes sees one and not the other.
 * The database enforces that too; this only decides what is drawn.
 */
export default async function SettingsPage() {
  const identity = await getStaffIdentity();
  if (!identity) redirect('/login');

  const allowed = {
    payments: can(identity, 'config.payments'),
    whatsapp: can(identity, 'config.whatsapp'),
    branding: can(identity, 'config.branding'),
    geofence: can(identity, 'config.geofence'),
    printers: can(identity, 'config.printers'),
    pos: can(identity, 'config.integrations'),
    // Not a config.* key: the QR code belongs to the table, and whoever is
    // trusted to configure tables is who prints their stickers.
    qr: can(identity, 'table.manage'),
  };
  const voiceAllowed = identity.role === 'owner';
  if (!voiceAllowed && !Object.values(allowed).some(Boolean)) redirect('/');

  const supabase = await createClient();
  const [restaurant, branches, upi, whatsapp, connections, agents, printers, pos,
         qrCodes, qrTemplates] =
    await Promise.all([
    supabase
      .from('restaurants')
      .select('id, name, tagline, legal_name, contact_phone, contact_email, gstin, fssai_licence_no, logo_url, banner_url, brand_primary, brand_accent, menu_theme_key, welcome_message, default_locale, rating, rating_count')
      .eq('id', identity.restaurantId)
      .maybeSingle(),
    supabase
      .from('branches')
      .select('id, name, address_line1, address_line2, city, state, postal_code, gstin, latitude, longitude, geofence_radius_m, geofence_enabled, geofence_max_accuracy_m, google_review_url, google_review_enabled, operating_hours, timezone')
      .order('name'),
    supabase.from('upi_configs').select('*').eq('is_current', true),
    supabase.from('whatsapp_settings').select('*').eq('restaurant_id', identity.restaurantId).maybeSingle(),
    supabase
      .from('v_whatsapp_status')
      .select('id, branch_id, display_phone_number, business_name, connection_status, last_verified_at, last_error_code, has_token, failed_last_24h')
      .eq('restaurant_id', identity.restaurantId),
    allowed.printers
      ? supabase.from('v_print_agents').select('*').order('name')
      : Promise.resolve({ data: [] }),
    allowed.printers
      ? supabase.from('printers').select('*').order('name')
      : Promise.resolve({ data: [] }),
    allowed.pos
      ? supabase.from('v_pos_integrations').select('*').order('vendor')
      : Promise.resolve({ data: [] }),
    allowed.qr
      ? supabase.from('v_table_qr_codes').select('*').order('table_label')
      : Promise.resolve({ data: [] }),
    allowed.qr
      ? supabase.from('qr_templates').select('key, name, description')
          .eq('is_active', true).order('sort_order')
      : Promise.resolve({ data: [] }),
  ]);

  const [voiceEvents, voiceConfigs, voiceMaster] = voiceAllowed ? await Promise.all([
    supabase.from('notification_events').select('key,label,target_roles').order('label'),
    supabase.from('voice_notification_configs').select('id,branch_id,event_key,target_role,is_enabled').eq('restaurant_id', identity.restaurantId),
    supabase.from('restaurant_voice_settings').select('is_enabled').eq('restaurant_id', identity.restaurantId).maybeSingle(),
  ]) : [{ data: [] }, { data: [] }, { data: null }];

  return (
    <>
    <SettingsScreen
      allowed={allowed}
      restaurant={(restaurant.data ?? null) as BrandingRow | null}
      branches={(branches.data ?? []) as BranchRow[]}
      upi={(upi.data ?? []) as UpiRow[]}
      whatsapp={(whatsapp.data ?? null) as WhatsAppRow | null}
      connections={(connections.data ?? []) as WhatsAppConnectionRow[]}
      agents={(agents.data ?? []) as AgentRow[]}
      printers={(printers.data ?? []) as PrinterRow[]}
      pos={(pos.data ?? []) as PosRow[]}
      qrCodes={(qrCodes.data ?? []) as QrRow[]}
      qrTemplates={(qrTemplates.data ?? []) as TemplateRow[]}
      branchId={identity.branchId}
      restaurantId={identity.restaurantId}
    />
    {voiceAllowed && <div className="mt-4"><VoiceSettings initialMaster={voiceMaster.data?.is_enabled ?? true}
      branches={(branches.data ?? []) as BranchRow[]} events={voiceEvents.data ?? []} initial={voiceConfigs.data ?? []} /></div>}
    </>
  );
}
