-- =====================================================================
-- 0014_whatsapp.sql
-- Per-restaurant WhatsApp Business API credentials, master and per-event
-- toggles, templates, the outbound message log and marketing campaigns.
-- Modules: 31, 32, 33, 34
-- =====================================================================

-- ---------------------------------------------------------------------
-- WhatsApp connections (module 31). One per branch, so a chain can run
-- separate sender identities per outlet.
--
-- Access tokens are NEVER stored in plaintext here. The column holds a
-- ciphertext produced by an external KMS/Vault key; the database has no
-- means of decrypting it, which is what module 61 means by "inaccessible
-- through ordinary administrative screens".
-- ---------------------------------------------------------------------
create table whatsapp_connections (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid references branches(id) on delete cascade,

  provider                text not null default 'meta_cloud'
                            check (provider in ('meta_cloud','bsp_manual')),
  waba_id                 text,
  phone_number_id         text,
  display_phone_number    text,
  business_name           text,

  access_token_ciphertext bytea,
  access_token_key_id     text,
  token_expires_at        timestamptz,
  -- Random per-connection secret used to authenticate Meta's webhook calls.
  webhook_verify_token    text,
  app_secret_ciphertext   bytea,

  connection_status       text not null default 'disconnected'
                            check (connection_status in
                              ('disconnected','pending','connected','error','token_expired','revoked')),
  last_verified_at        timestamptz,
  last_error_code         text,
  last_error_detail       text,
  quality_rating          text,                      -- as reported by Meta: GREEN/YELLOW/RED
  messaging_limit_tier    text,

  connected_by            uuid references staff(id) on delete set null,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  unique (restaurant_id, branch_id)
);
select app.attach_updated_at('whatsapp_connections');
create unique index whatsapp_connections_phone_idx
  on whatsapp_connections (phone_number_id) where phone_number_id is not null;

-- ---------------------------------------------------------------------
-- Activation controls (module 32). Separate from the connection so that
-- switching automation off never touches credentials — and so that nothing
-- here can affect ordering, kitchen, billing or payments.
-- ---------------------------------------------------------------------
create table whatsapp_settings (
  restaurant_id           uuid primary key references restaurants(id) on delete cascade,

  -- The master toggle. False stops every outbound message and prevents
  -- queued ones from going out.
  automation_enabled      boolean not null default false,

  send_order_confirmation boolean not null default true,
  send_prep_updates       boolean not null default false,
  send_bill_notification  boolean not null default true,
  send_payment_receipt    boolean not null default true,
  send_cancellation       boolean not null default true,
  send_refund_confirmation boolean not null default true,
  send_thank_you          boolean not null default true,
  send_review_request     boolean not null default true,
  send_promotions         boolean not null default false,

  -- Guard rails for marketing volume (module 34).
  max_promos_per_customer_per_week smallint not null default 2
                            check (max_promos_per_customer_per_week between 0 and 14),
  promo_quiet_hours_from  time not null default '21:00',
  promo_quiet_hours_to    time not null default '09:00',

  default_language        text not null default 'en',
  paused_by_admin         boolean not null default false,
  paused_reason           text,

  updated_at              timestamptz not null default now()
);
select app.attach_updated_at('whatsapp_settings');

-- Single authority for "may we send this right now?" (modules 32, 35, 60).
create or replace function app.whatsapp_can_send(
  p_restaurant_id uuid,
  p_event_key     text,
  p_is_marketing  boolean default false
)
returns boolean
language plpgsql
stable
security definer
set search_path = public, app
as $$
declare s record;
begin
  if not app.restaurant_has_feature(p_restaurant_id,
        case when p_is_marketing then 'whatsapp_marketing' else 'whatsapp_automation' end) then
    return false;
  end if;

  select * into s from whatsapp_settings where restaurant_id = p_restaurant_id;
  if not found or not s.automation_enabled or s.paused_by_admin then
    return false;
  end if;

  return case p_event_key
    when 'order.placed'        then s.send_order_confirmation
    when 'order.preparing'     then s.send_prep_updates
    when 'order.cancelled'     then s.send_cancellation
    when 'bill.requested'      then s.send_bill_notification
    when 'payment.verified'    then s.send_payment_receipt
    when 'refund.completed'    then s.send_refund_confirmation
    when 'session.thank_you'   then s.send_thank_you
    when 'review.request'      then s.send_review_request
    when 'marketing.campaign'  then s.send_promotions
    else false
  end;
end;
$$;

-- ---------------------------------------------------------------------
-- Message templates (module 33). Meta requires pre-approved templates for
-- anything outside a 24-hour service window, so approval state is tracked.
-- ---------------------------------------------------------------------
create table whatsapp_templates (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  connection_id           uuid references whatsapp_connections(id) on delete cascade,

  event_key               text,
  template_name           text not null,             -- as registered with Meta
  language                text not null default 'en',
  category                text not null default 'UTILITY'
                            check (category in ('UTILITY','MARKETING','AUTHENTICATION')),
  body_text               text not null,
  header_text             text,
  footer_text             text,
  buttons                 jsonb not null default '[]'::jsonb,
  placeholders            text[] not null default '{}',
  has_pdf_attachment      boolean not null default false,

  approval_status         text not null default 'draft'
                            check (approval_status in ('draft','submitted','approved','rejected','paused')),
  rejection_reason        text,
  is_active               boolean not null default true,

  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  unique (restaurant_id, template_name, language)
);
select app.attach_updated_at('whatsapp_templates');

-- ---------------------------------------------------------------------
-- Campaigns (module 34)
-- ---------------------------------------------------------------------
create table whatsapp_campaigns (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid references branches(id) on delete cascade,
  template_id             uuid references whatsapp_templates(id) on delete set null,

  name                    text not null,
  objective               text check (objective in
                            ('festival','weekend','birthday','anniversary','new_menu',
                             'loyalty','winback','combo','announcement')),
  -- Segment definition, evaluated at send time against `customers`.
  segment                 jsonb not null default '{}'::jsonb,
  estimated_audience      integer,

  status                  text not null default 'draft'
                            check (status in ('draft','scheduled','sending','sent','paused','cancelled','failed')),
  scheduled_for           timestamptz,
  started_at              timestamptz,
  completed_at            timestamptz,

  -- Delivery counters, maintained by the sender.
  queued_count            integer not null default 0,
  sent_count              integer not null default 0,
  delivered_count         integer not null default 0,
  read_count              integer not null default 0,
  failed_count            integer not null default 0,
  skipped_no_consent_count integer not null default 0,
  -- Honest cost tracking: Meta bills per conversation, not per message.
  estimated_cost_paise    bigint not null default 0,
  actual_cost_paise       bigint not null default 0,

  coupon_prefix           text,
  created_by              uuid references staff(id) on delete set null,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);
select app.attach_updated_at('whatsapp_campaigns');
create index whatsapp_campaigns_due_idx
  on whatsapp_campaigns (scheduled_for) where status = 'scheduled';

alter table coupons
  add constraint coupons_campaign_fkey
  foreign key (campaign_id) references whatsapp_campaigns(id) on delete set null;

-- ---------------------------------------------------------------------
-- Outbound message log. Every send attempt, transactional or marketing.
-- ---------------------------------------------------------------------
create table whatsapp_messages (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid references branches(id) on delete cascade,
  connection_id           uuid references whatsapp_connections(id) on delete set null,
  campaign_id             uuid references whatsapp_campaigns(id) on delete set null,
  template_id             uuid references whatsapp_templates(id) on delete set null,

  customer_id             uuid references customers(id) on delete set null,
  to_phone                text not null,
  session_id              uuid references dining_sessions(id) on delete set null,
  invoice_id              uuid references invoices(id) on delete set null,

  event_key               text,
  kind                    app.consent_kind not null default 'transactional',
  language                text not null default 'en',
  body_preview            text,
  media_url               text,

  status                  text not null default 'queued'
                            check (status in ('queued','sent','delivered','read','failed',
                                              'skipped_no_consent','skipped_disabled','cancelled')),
  provider_message_id     text,
  error_code              text,
  error_detail            text,
  retry_count             smallint not null default 0,
  cost_paise              bigint not null default 0,

  -- Consent was re-checked at this moment, for the audit trail module 35 wants.
  consent_checked_at      timestamptz,
  queued_at               timestamptz not null default now(),
  sent_at                 timestamptz,
  delivered_at            timestamptz,
  read_at                 timestamptz,

  -- Duplicate prevention (module 33).
  dedupe_key              text
);
create index whatsapp_messages_customer_idx on whatsapp_messages (customer_id, queued_at desc);
create index whatsapp_messages_campaign_idx on whatsapp_messages (campaign_id);
create index whatsapp_messages_retry_idx
  on whatsapp_messages (status, queued_at) where status in ('queued','failed');
create unique index whatsapp_messages_dedupe_idx
  on whatsapp_messages (restaurant_id, dedupe_key) where dedupe_key is not null;
create unique index whatsapp_messages_provider_idx
  on whatsapp_messages (provider_message_id) where provider_message_id is not null;

-- Inbound messages, chiefly STOP/UNSUBSCRIBE handling (module 35).
create table whatsapp_inbound (
  id                      bigserial primary key,
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  connection_id           uuid references whatsapp_connections(id) on delete set null,
  from_phone              text not null,
  customer_id             uuid references customers(id) on delete set null,
  body                    text,
  intent                  text check (intent in ('stop','start','help','other')),
  provider_message_id     text unique,
  received_at             timestamptz not null default now(),
  processed_at            timestamptz
);
create index whatsapp_inbound_unprocessed_idx
  on whatsapp_inbound (received_at) where processed_at is null;
