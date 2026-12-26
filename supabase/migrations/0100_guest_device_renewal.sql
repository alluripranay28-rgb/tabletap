-- Per-device refresh credentials; the existing session-opening RPC remains
-- the authority for QR validation, idempotent table entry and scan analytics.
-- New device tokens are independent of the legacy rotating session hash.
create table app.guest_device_credentials (
  token_hash bytea primary key,
  session_id uuid not null references public.dining_sessions(id) on delete cascade,
  expires_at timestamptz not null default (now() + interval '6 hours'),
  revoked_at timestamptz
);
create index guest_device_session_idx on app.guest_device_credentials(session_id);
revoke all on app.guest_device_credentials from public, anon, authenticated;

create function public.open_guest_device(p_public_code text, p_guest_count smallint default null)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, public, app, extensions
as $$
declare
  entry jsonb;
  device_token text;
  sid uuid;
begin
  entry := public.open_table_session(p_public_code, p_guest_count);
  sid := (entry->>'session_id')::uuid;
  device_token := encode(gen_random_bytes(32), 'hex');
  delete from app.guest_device_credentials where session_id = sid and expires_at <= now();
  insert into app.guest_device_credentials(token_hash, session_id)
    values (digest(device_token, 'sha256'), sid);
  return (entry - 'session_token') || jsonb_build_object('session_token', device_token);
end
$$;

-- The server, not the browser, gets the current tenant/table binding.
-- Only a valid device token for this live session can renew. Neither a
-- subsequent scan nor a guest in another session can renew this credential.
create function public.renew_guest_device(p_session_id uuid, p_token text)
returns jsonb language sql stable security definer
set search_path = pg_catalog, public, app, extensions
as $$
  select jsonb_build_object('id', ds.id, 'restaurant_id', ds.restaurant_id,
    'branch_id', ds.branch_id, 'table_id', ds.table_id)
  from app.guest_device_credentials d
  join public.dining_sessions ds on ds.id = d.session_id
  join public.restaurants r on r.id = ds.restaurant_id
  where d.session_id = p_session_id and d.token_hash = digest(p_token, 'sha256')
    and d.expires_at > now() and d.revoked_at is null
    and ds.status in ('open','billing','settled') and r.is_active;
$$;

-- Closed parties no longer need any renewal credentials. The existing JWTs
-- retain their original expiry; no new credentials may be minted afterwards.
create function app.close_guest_device_credentials()
returns trigger language plpgsql security definer
set search_path = pg_catalog, app
as $$
begin
  if new.status in ('closed','abandoned') and old.status is distinct from new.status then
    delete from app.guest_device_credentials where session_id = new.id;
  end if;
  return null;
end
$$;
create trigger close_guest_device_credentials
after update of status on public.dining_sessions
for each row execute function app.close_guest_device_credentials();

revoke all on function public.open_guest_device(text, smallint),
  public.renew_guest_device(uuid, text) from public, anon, authenticated;
grant execute on function public.open_guest_device(text, smallint),
  public.renew_guest_device(uuid, text) to service_role;
revoke all on function app.close_guest_device_credentials() from public, anon, authenticated;
