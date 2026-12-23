-- =====================================================================
-- 0015_printing.sql
-- Thermal and universal printers, routing rules, print agents and the job
-- queue. Printing is strictly best-effort: nothing here may block ordering,
-- kitchen or billing (modules 29, 30).
-- Modules: 29, 30
-- =====================================================================

-- A desktop print agent or Android device that claims jobs for this branch.
create table print_agents (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,

  name                    text not null,
  platform                text not null check (platform in ('windows','macos','linux','android')),
  agent_version           text,
  -- Hash of the long-lived agent key; the raw key is shown once at pairing.
  api_key_hash            bytea not null,
  api_key_prefix          text not null,

  status                  text not null default 'offline'
                            check (status in ('online','offline','error')),
  last_heartbeat_at       timestamptz,
  last_error              text,
  is_active               boolean not null default true,

  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);
select app.attach_updated_at('print_agents');
create index print_agents_branch_idx on print_agents (branch_id) where is_active;
create unique index print_agents_key_prefix_idx on print_agents (api_key_prefix);

create table printers (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,
  agent_id                uuid references print_agents(id) on delete set null,

  name                    text not null,
  purpose                 text not null check (purpose in ('kitchen','billing','both','reports','qr')),
  technology              text not null default 'escpos'
                            check (technology in ('escpos','browser','system','pdf')),
  connection              text not null check (connection in
                            ('usb','bluetooth','wifi','lan','system','browser')),

  -- Addressing, by connection type.
  device_path             text,
  bluetooth_address       text,
  ip_address              inet,
  port                    integer check (port between 1 and 65535),
  system_printer_name     text,

  paper_width             text not null default 'mm80'
                            check (paper_width in ('mm58','mm80','a4','a5')),
  chars_per_line          smallint,
  copies                  smallint not null default 1 check (copies between 1 and 5),
  auto_cut                boolean not null default true,
  open_cash_drawer        boolean not null default false,
  codepage                text default 'CP437',

  -- Station/category routing (module 29).
  station_ids             uuid[] not null default '{}',
  category_ids            uuid[] not null default '{}',

  auto_print              boolean not null default true,
  is_active               boolean not null default true,
  -- Where jobs go when this printer fails (module 29).
  fallback_printer_id     uuid references printers(id) on delete set null,

  last_test_at            timestamptz,
  last_test_result        text,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  unique (branch_id, name),
  constraint printers_no_self_fallback check (fallback_printer_id is distinct from id)
);
select app.attach_updated_at('printers');
create index printers_branch_purpose_idx on printers (branch_id, purpose) where is_active;

-- ---------------------------------------------------------------------
-- Print job queue. Jobs are created optimistically and may fail forever
-- without any consequence to the dining session.
-- ---------------------------------------------------------------------
create table print_jobs (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  branch_id               uuid not null references branches(id) on delete cascade,
  printer_id              uuid references printers(id) on delete set null,
  agent_id                uuid references print_agents(id) on delete set null,

  document_kind           text not null check (document_kind in
                            ('kot','kot_additional','kot_cancellation','bill','receipt',
                             'report','qr_sticker','shift_summary')),
  -- What this job prints, for reprints and traceability.
  subject_table           text,
  subject_id              uuid,

  -- Rendered payload. ESC/POS jobs carry bytes; browser/PDF jobs carry a URL.
  payload                 bytea,
  payload_url             text,
  payload_format          text not null default 'escpos'
                            check (payload_format in ('escpos','pdf','html','png')),
  copies                  smallint not null default 1,

  status                  app.print_job_status not null default 'queued',
  attempt                 smallint not null default 0,
  max_attempts            smallint not null default 3,
  error_code              text,
  error_detail            text,
  -- Set when the job was rerouted to printers.fallback_printer_id.
  rerouted_from_printer_id uuid references printers(id) on delete set null,

  queued_at               timestamptz not null default now(),
  claimed_at              timestamptz,
  printed_at              timestamptz,
  failed_at               timestamptz,
  requested_by            uuid references staff(id) on delete set null,
  is_reprint              boolean not null default false
);
create index print_jobs_queue_idx
  on print_jobs (branch_id, queued_at) where status in ('queued','printing');
create index print_jobs_agent_idx
  on print_jobs (agent_id, queued_at) where status = 'queued';
create index print_jobs_subject_idx on print_jobs (subject_table, subject_id);

alter table kot_tickets
  add constraint kot_tickets_print_job_fkey
  foreign key (print_job_id) references print_jobs(id) on delete set null;
