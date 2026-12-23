-- 0062 — WhatsApp campaigns.
--
-- whatsapp_campaigns has had a full schema, a status machine and six
-- counters, and nothing has ever written a row. The sending half already
-- exists: the worker drains whatsapp_messages and talks to Meta. A campaign
-- is therefore not a new delivery path — it is a way of putting many rows
-- into that same queue at once, which is why nothing in the worker changes.
--
-- Consent is the whole of the difficulty. A transactional message — your
-- order is ready, here is your bill — is sent because the guest asked for
-- something. A campaign is not: it is the restaurant deciding to write to
-- people. So every recipient is tested for *marketing* consent on this
-- channel, and anyone who has not given it is not quietly dropped. They are
-- written down as skipped_no_consent, which is both the honest record and
-- the number an owner needs to see: "we reached 60 of 400" is the answer to
-- "why was that campaign so small".

-- The counters, kept by the database rather than by whoever writes a message.
-- The worker, a webhook and a person in SQL all change message rows, and a
-- counter maintained by callers is a counter that drifts.
create or replace function app.sync_campaign_counts()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'app'
as $function$
declare v_campaign uuid := coalesce(new.campaign_id, old.campaign_id);
begin
  if v_campaign is null then return coalesce(new, old); end if;

  update whatsapp_campaigns c
     set queued_count    = m.queued,
         sent_count      = m.sent,
         delivered_count = m.delivered,
         read_count      = m.read,
         failed_count    = m.failed,
         skipped_no_consent_count = m.skipped,
         actual_cost_paise = m.cost,
         -- A campaign is finished when nothing of its own is still waiting.
         -- Derived, not announced, so a worker that dies mid-run does not
         -- leave a campaign claiming to be sending for ever.
         status = case
           when c.status in ('cancelled','paused','draft','scheduled') then c.status
           when m.queued = 0 and m.total > 0 then 'sent'
           else c.status end,
         completed_at = case
           when m.queued = 0 and m.total > 0 and c.completed_at is null then now()
           else c.completed_at end,
         updated_at = now()
    from (
      select count(*)                                                       as total,
             count(*) filter (where status = 'queued')                      as queued,
             count(*) filter (where status in ('sent','delivered','read'))  as sent,
             count(*) filter (where status in ('delivered','read'))         as delivered,
             count(*) filter (where status = 'read')                        as read,
             count(*) filter (where status in ('failed','skipped_disabled')) as failed,
             count(*) filter (where status = 'skipped_no_consent')          as skipped,
             coalesce(sum(cost_paise), 0)                                   as cost
        from whatsapp_messages where campaign_id = v_campaign
    ) m
   where c.id = v_campaign;

  return coalesce(new, old);
end;
$function$;

drop trigger if exists trg_campaign_counts on whatsapp_messages;
create trigger trg_campaign_counts
after insert or update of status, cost_paise or delete on whatsapp_messages
for each row execute function app.sync_campaign_counts();

-- Who a campaign would reach. A view so the screen can show the number
-- before anything is sent, using exactly the arithmetic the send uses.
create or replace function app.campaign_audience(p_campaign_id uuid)
returns table (customer_id uuid, phone text, name text, locale text, has_consent boolean)
language plpgsql
stable
security definer
set search_path to 'public', 'app'
as $function$
declare c record; seg jsonb;
begin
  select * into c from whatsapp_campaigns where id = p_campaign_id;
  if not found then return; end if;
  seg := coalesce(c.segment, '{}'::jsonb);

  return query
  select cu.id, cu.phone, cu.name, coalesce(cu.preferred_locale, 'en'),
         customer_has_consent(cu.id, 'marketing'::app.consent_kind, 'whatsapp')
    from customers cu
   where cu.restaurant_id = c.restaurant_id
     -- Somebody who asked to be forgotten is not an audience.
     and cu.anonymised_at is null
     and cu.deletion_requested_at is null
     and cu.phone is not null
     and (seg->>'min_visits'      is null or cu.visit_count       >= (seg->>'min_visits')::integer)
     and (seg->>'min_spend_paise' is null or cu.total_spend_paise >= (seg->>'min_spend_paise')::bigint)
     -- "not seen since" is the win-back case: last visit older than N days.
     and (seg->>'not_seen_days'   is null or cu.last_visit_at is null
          or cu.last_visit_at < now() - ((seg->>'not_seen_days')::integer * interval '1 day'))
     and (seg->>'segment'         is null or cu.segment = seg->>'segment')
     and (seg->>'birthday_month'  is null or extract(month from cu.birthday) = (seg->>'birthday_month')::integer);
end;
$function$;

create or replace function public.preview_campaign(p_campaign_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; c record; v_total integer; v_ok integer;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('marketing.send') then
    raise exception 'you are not allowed to send marketing'
      using errcode = 'insufficient_privilege';
  end if;
  select * into c from whatsapp_campaigns
   where id = p_campaign_id and restaurant_id = cs.restaurant_id;
  if not found then
    raise exception 'no such campaign' using errcode = 'no_data_found';
  end if;

  select count(*), count(*) filter (where has_consent)
    into v_total, v_ok
    from app.campaign_audience(p_campaign_id);

  return jsonb_build_object('matched', v_total, 'will_send', v_ok,
                            'no_consent', v_total - v_ok);
end;
$function$;

-- launch_campaign — turn the segment into queued messages. The worker does
-- the rest; this function sends nothing itself.
create or replace function public.launch_campaign(p_campaign_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare
  cs       record;
  c        record;
  conn     uuid;
  r        record;
  v_queued integer := 0;
  v_skipped integer := 0;
  v_body   text;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('marketing.send') then
    raise exception 'you are not allowed to send marketing'
      using errcode = 'insufficient_privilege';
  end if;

  select * into c from whatsapp_campaigns
   where id = p_campaign_id and restaurant_id = cs.restaurant_id
   for update;
  if not found then
    raise exception 'no such campaign' using errcode = 'no_data_found';
  end if;
  if c.status not in ('draft', 'scheduled') then
    return jsonb_build_object('launched', false,
      'reason', format('That campaign is already %s.', c.status));
  end if;

  -- A campaign with no connected WhatsApp account would queue a few hundred
  -- rows for the worker to mark undeliverable one at a time. Better to say so
  -- before anything is written.
  -- The same test the worker makes before it will send anything:
  -- connection_status = 'connected' and a phone number to send from. There
  -- is no is_active column; a connection that exists is not a connection
  -- that works.
  select id into conn from whatsapp_connections
   where restaurant_id = cs.restaurant_id
     and connection_status = 'connected'
     and phone_number_id is not null
     and (branch_id is null or branch_id = c.branch_id)
   order by (branch_id is not null) desc limit 1;
  if conn is null then
    return jsonb_build_object('launched', false,
      'reason', 'No WhatsApp account is connected. Connect one in Settings first.');
  end if;

  -- The preview text on the queued row. The message Meta actually sends is
  -- the approved template named by template_id; this is what the owner sees
  -- in the log, so it is the campaign's own name.
  v_body := c.name;

  for r in select * from app.campaign_audience(p_campaign_id) loop
    insert into whatsapp_messages (restaurant_id, branch_id, connection_id, campaign_id,
                                   template_id, customer_id, to_phone, kind, language,
                                   body_preview, status, consent_checked_at, dedupe_key)
    values (c.restaurant_id, c.branch_id, conn, c.id, c.template_id, r.customer_id,
            r.phone, 'marketing', r.locale, v_body,
            -- Not dropped: written down. "We reached 60 of 400" is the
            -- answer to "why was that campaign so small".
            case when r.has_consent then 'queued' else 'skipped_no_consent' end,
            now(),
            'campaign:' || c.id || ':' || r.customer_id)
    on conflict do nothing;

    if r.has_consent then v_queued := v_queued + 1; else v_skipped := v_skipped + 1; end if;
  end loop;

  update whatsapp_campaigns
     set status = case when v_queued > 0 then 'sending' else 'sent' end,
         started_at = now(),
         completed_at = case when v_queued = 0 then now() end,
         estimated_audience = v_queued + v_skipped,
         updated_at = now()
   where id = p_campaign_id;

  return jsonb_build_object('launched', true, 'queued', v_queued,
                            'skipped_no_consent', v_skipped);
end;
$function$;

create or replace function public.cancel_campaign(p_campaign_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; c record; v_stopped integer;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('marketing.send') then
    raise exception 'you are not allowed to send marketing'
      using errcode = 'insufficient_privilege';
  end if;
  select * into c from whatsapp_campaigns
   where id = p_campaign_id and restaurant_id = cs.restaurant_id for update;
  if not found then
    raise exception 'no such campaign' using errcode = 'no_data_found';
  end if;

  -- Only what has not gone yet. A message already handed to Meta cannot be
  -- recalled, and pretending otherwise in the counters would be a lie.
  update whatsapp_messages set status = 'cancelled'
   where campaign_id = p_campaign_id and status = 'queued';
  get diagnostics v_stopped = row_count;

  update whatsapp_campaigns
     set status = 'cancelled', completed_at = now(), updated_at = now()
   where id = p_campaign_id;

  return jsonb_build_object('cancelled', true, 'stopped', v_stopped);
end;
$function$;

revoke all on function app.sync_campaign_counts() from public;
revoke all on function app.campaign_audience(uuid) from public;
revoke all on function public.preview_campaign(uuid) from public;
revoke all on function public.launch_campaign(uuid) from public;
revoke all on function public.cancel_campaign(uuid) from public;
grant execute on function public.preview_campaign(uuid) to authenticated;
grant execute on function public.launch_campaign(uuid) to authenticated;
grant execute on function public.cancel_campaign(uuid) to authenticated;
