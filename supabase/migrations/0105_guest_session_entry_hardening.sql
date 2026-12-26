-- The current QR app already opens through POST /api/session -> open_guest_device.
-- Remove the old direct PostgREST entry so clients cannot bypass admission checks.
-- Legacy explicit-token renewal remains available through the server endpoint.
-- Apply only once any independently deployed old direct-RPC clients are verified
-- or migrated. Do not alter QR codes, existing sessions, or ordering functions.
revoke execute on function public.open_table_session(text, smallint)
  from public, anon, authenticated;
grant execute on function public.open_table_session(text, smallint) to service_role;
