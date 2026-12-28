-- Integration regression against a fully migrated database. Run as database administrator.
-- All synthetic auth records, orders, payments, receipts and print jobs are rolled back
-- via an exception subtransaction; no real payment or physical printer is used.
-- Use a disposable database for routine CI. Do not remove the rollback guards.

do $qa$
declare r uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); m uuid:=gen_random_uuid(); u uuid:=gen_random_uuid(); sample record; actual uuid;
begin
 begin
  select display_name,diet,id into sample from public.dish_images where is_active and display_name is not null limit 1;
  if sample.id is null then raise exception 'no active catalog image'; end if;
  insert into public.restaurants(id,name,slug) values(r,'QA rollback only','qa-billing-'||r);
  insert into public.branches(id,restaurant_id,name,code) values(b,r,'QA Branch','QA');
  insert into public.menu_categories(id,restaurant_id,branch_id,name) values(c,r,b,'QA menu');
  insert into public.upi_configs(id,restaurant_id,branch_id,upi_vpa,payee_name,upi_enabled,cash_enabled) values(u,r,b,'qa-test@invalid','QA only',false,true);
  set local role service_role;
  insert into public.menu_items(id,restaurant_id,branch_id,category_id,name,base_price_paise,diet) values(m,r,b,c,sample.display_name,12345,coalesce(sample.diet,'veg')) returning dish_image_id into actual;
  if actual is null then raise exception 'automatic matching did not attach an image'; end if;
  reset role;
  if not has_function_privilege('service_role','app.match_dish_image(text,text)','EXECUTE') or has_function_privilege('anon','app.match_dish_image(text,text)','EXECUTE') then raise exception 'unexpected permissions'; end if;
  delete from public.restaurants where id=r;
  if exists(select 1 from public.branches where id=b) or exists(select 1 from public.menu_items where id=m) then raise exception 'cascade incomplete'; end if;
  if not exists(select 1 from public.audit_logs where entity_table='upi_configs' and entity_id=u and action='upi_config.delete' and previous_value->>'restaurant_id'=r::text and previous_value->>'branch_id'=b::text and restaurant_id is null and branch_id is null) then raise exception 'cascade audit record missing'; end if;
  raise exception using errcode='ZX001', message='rollback verified QA fixture';
 exception when sqlstate 'ZX001' then null;
 end;
end $qa$;
select 'PASS: service-role image auto-match; anonymous restriction; audited UPI config cascade; rollback' as result;

do $qa$
declare
 r uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); u uuid:=gen_random_uuid(); st uuid:=gen_random_uuid(); c uuid:=gen_random_uuid(); k uuid:=gen_random_uuid(); m1 uuid:=gen_random_uuid(); m2 uuid:=gen_random_uuid(); t uuid:=gen_random_uuid(); code text:='QA'||left(replace(gen_random_uuid()::text,'-',''),16);
 sid uuid; oid uuid; iid uuid; sh uuid; p1 uuid; p2 uuid; p3 uuid; line1 uuid; line2 uuid; agent uuid; job uuid;
 v jsonb; pre jsonb; take_id uuid; take_total bigint; take_method text; takeaway_cash bigint:=0; takeaway_upi bigint:=0; takeaway_card bigint:=0; amt bigint; a1 bigint; a2 bigint; a3 bigint; cash_due bigint; x record; report text[]:=array[]::text[];
begin
 begin
 insert into public.restaurants(id,name,slug) values(r,'QA rollback only','qa-billing-'||r);
 insert into public.branches(id,restaurant_id,name,code,prices_include_tax,default_tax_rate_bp,latitude,longitude,geofence_radius_m) values(b,r,'QA Branch','QA',true,500,17.4,78.4,150);
 insert into public.subscriptions(restaurant_id,plan_id,status,billing_period,current_period_start,current_period_end) values(r,'11111111-0000-0000-0000-000000000002','active','monthly',now(),now()+interval '1 day');
 insert into public.upi_configs(restaurant_id,branch_id,upi_vpa,payee_name,upi_enabled,cash_enabled) values(r,b,'qa-test@invalid','QA only no real payment',true,true);
 insert into auth.users(id,aud,role,email) values(u,'authenticated','authenticated','qa-billing-'||r||'@example.invalid');
 insert into public.staff(id,restaurant_id,branch_id,role,full_name,auth_user_id,is_active,is_on_duty) values(st,r,b,'owner','QA owner',u,true,true);
 insert into public.menu_categories(id,restaurant_id,branch_id,name) values(c,r,b,'QA menu');
 insert into public.kitchen_stations(id,restaurant_id,branch_id,name,code) values(k,r,b,'QA kitchen','QA');
 insert into public.menu_items(id,restaurant_id,branch_id,category_id,station_id,name,base_price_paise,tax_rate_bp) values(m1,r,b,c,k,'QA first item',12345,500),(m2,r,b,c,k,'QA second item',6789,500);
 insert into public.restaurant_tables(id,restaurant_id,branch_id,label) values(t,r,b,'QA table');
 insert into public.table_qr_codes(restaurant_id,branch_id,table_id,public_code) values(r,b,t,code);
 sid:=(public.open_table_session(code)->>'session_id')::uuid;
 perform set_config('request.jwt.claims',jsonb_build_object('sub',u,'role','authenticated')::text,true);
 perform set_config('request.jwt.claim.sub',u::text,true);
 set local role authenticated;
 sh:=(public.open_shift(b,'QA shift',10000)->>'shift_id')::uuid;
 oid:=(public.place_order(sid,gen_random_uuid()::text,jsonb_build_array(jsonb_build_object('item_id',m1,'quantity',1),jsonb_build_object('item_id',m2,'quantity',1)))->>'order_id')::uuid;
 for x in select id from public.order_items where order_id=oid loop
  perform public.update_kitchen_item_status(x.id,'preparing'); perform public.update_kitchen_item_status(x.id,'ready'); perform public.mark_item_served(x.id);
 end loop;
 iid:=(public.issue_invoice(sid)->>'invoice_id')::uuid;
 select total_paise into amt from public.invoices where id=iid;
 if amt is null or amt<=0 then raise exception 'no invoice total'; end if;
 report:=array_append(report,'order, prepare, ready, served, invoice: PASS');
 perform public.split_invoice(iid,'equal',3);
 if (select count(*) from public.invoice_splits where invoice_id=iid)<>3 or (select sum(amount_paise) from public.invoice_splits where invoice_id=iid)<>amt then raise exception 'equal split did not balance'; end if;
 report:=array_append(report,'equal split exact paise: PASS');
 perform public.clear_invoice_splits(iid);
 if exists(select 1 from public.invoice_splits where invoice_id=iid and status<>'cancelled') then raise exception 'clear split failed'; end if;
 report:=array_append(report,'undo split: PASS');
 begin
  perform public.split_invoice(iid,'custom',null,'[{"amount_paise":1},{"amount_paise":2}]'::jsonb);
  raise exception 'invalid custom split accepted';
 exception when invalid_parameter_value then null; end;
 perform public.split_invoice(iid,'custom',null,jsonb_build_array(jsonb_build_object('amount_paise',1000),jsonb_build_object('amount_paise',amt-1000)));
 if (select sum(amount_paise) from public.invoice_splits where invoice_id=iid)<>amt then raise exception 'custom split not balanced'; end if;
 report:=array_append(report,'custom split valid and invalid totals: PASS');
 select id into line1 from public.invoice_lines where invoice_id=iid order by sort_order,id limit 1;
 select id into line2 from public.invoice_lines where invoice_id=iid and id<>line1 order by sort_order,id limit 1;
 perform public.split_invoice(iid,'by_items',null,jsonb_build_array(jsonb_build_object('lines',jsonb_build_array(jsonb_build_object('line_id',line1))),jsonb_build_object('lines',jsonb_build_array(jsonb_build_object('line_id',line2)))));
 if (select sum(amount_paise) from public.invoice_splits where invoice_id=iid)<>amt then raise exception 'item split not balanced'; end if;
 report:=array_append(report,'by-item split exact total: PASS');
 perform public.split_invoice(iid,'equal',3);
 select id,amount_paise into p1,a1 from public.invoice_splits where invoice_id=iid and split_number=1;
 select id,amount_paise into p2,a2 from public.invoice_splits where invoice_id=iid and split_number=2;
 select id,amount_paise into p3,a3 from public.invoice_splits where invoice_id=iid and split_number=3;
 v:=public.request_cash_payment(iid,p1);
 perform public.confirm_cash_collection((v->>'cash_collection_id')::uuid,a1);
 begin perform public.clear_invoice_splits(iid); raise exception 'paid split cleared'; exception when invalid_parameter_value then null; end;
 v:=public.create_upi_payment_request(iid,p2);
 perform public.claim_upi_payment((v->>'payment_id')::uuid,'QA-TEST-ONLY');
 perform public.verify_payment((v->>'payment_id')::uuid,true,'QA-TEST-ONLY');
 perform public.record_card_payment(iid,a3,'QA-CARD-0001',p3);
 perform public.record_card_payment(iid,a3,'QA-CARD-0001',p3);
 if not exists(select 1 from public.invoices where id=iid and status='paid' and balance_paise=0) then raise exception 'split settlement failed'; end if;
 if (select count(*) from public.payments where invoice_id=iid and status='verified')<>3 then raise exception 'wrong payment count'; end if;
 if (select count(*) from public.receipts where invoice_id=iid)<>1 then raise exception 'receipt count not one'; end if;
 report:=array_append(report,'cash + UPI + card split; duplicate-card protection; one receipt: PASS');
 -- Add three paid takeaway tickets and one rejected ticket; no actual funds.
 foreach take_method in array array['cash','upi','card'] loop
  v:=public.create_takeaway_order(b,gen_random_uuid(),jsonb_build_array(jsonb_build_object('item_id',m1,'quantity',1)));
  take_id:=(v->>'id')::uuid;take_total:=(v->>'total_paise')::bigint;
  perform public.transition_takeaway(take_id,'preparing');
  perform public.transition_takeaway(take_id,'ready');
  perform public.pay_takeaway(take_id,take_total,take_method,case when take_method='cash' then null else 'QA-TAKE-'||take_method end,case when take_method='cash' then take_total else null end);
  perform public.transition_takeaway(take_id,'picked_up');
  if take_method='cash' then takeaway_cash:=take_total; elsif take_method='upi' then takeaway_upi:=take_total; else takeaway_card:=take_total; end if;
 end loop;
 v:=public.create_takeaway_order(b,gen_random_uuid(),jsonb_build_array(jsonb_build_object('item_id',m1,'quantity',1)));
 take_id:=(v->>'id')::uuid;
 perform public.transition_takeaway(take_id,'rejected','QA rejection');
 report:=array_append(report,'takeaway cash, UPI, card pick-up and rejected order: PASS');
 -- Isolated virtual printer registration/routing, never a real device.
 v:=public.register_print_agent(b,'QA virtual printer','linux'); agent:=(v->>'agent_id')::uuid;
 reset role;
 insert into public.printers(restaurant_id,branch_id,agent_id,name,purpose,technology,connection) values(r,b,agent,'QA virtual printer','both','escpos','system');
 set local role authenticated;
 v:=public.queue_print_job(b,'receipt','QA TEST RECEIPT NO ACTUAL PRINTER','invoices',iid,null,false);
 if (v->>'queued')::boolean is distinct from true then raise exception 'receipt queue failed'; end if;
 job:=(v->>'job_id')::uuid;
 v:=public.queue_print_job(b,'kot','QA TEST KOT NO ACTUAL PRINTER','orders',oid,null,false);
 if (v->>'queued')::boolean is distinct from true then raise exception 'KOT queue failed'; end if;
 reset role;
 set local role service_role;
 if (select count(*) from public.claim_print_jobs(agent,10))<>2 then raise exception 'print claim count mismatch'; end if;
 perform public.report_print_job(job,true);
 reset role;
 if not exists(select 1 from public.print_jobs where id=job and status='printed') then raise exception 'print acknowledgment failed'; end if;
 report:=array_append(report,'receipt + KOT virtual print queue, agent claim, acknowledgement: PASS');
 set local role authenticated;
 pre:=public.day_close_preview(b,null);
 begin perform public.close_day(b,null,null,null); raise exception 'closing allowed with open shift'; exception when invalid_parameter_value then null; end;
 select expected_cash_paise into cash_due from public.v_shift_cash where shift_id=sh;
 if cash_due is distinct from (10000+a1+takeaway_cash) then raise exception 'shift totals mismatch: expected %, actual %',10000+a1+takeaway_cash,cash_due; end if;
 begin perform public.close_shift(sh,cash_due+100,null); raise exception 'unexplained discrepancy accepted'; exception when invalid_parameter_value then null; end;
 v:=public.close_shift(sh,cash_due,null);
 if (v->>'variance_paise')::bigint<>0 then raise exception 'shift variance mismatch'; end if;
 v:=public.create_takeaway_order(b,gen_random_uuid(),jsonb_build_array(jsonb_build_object('item_id',m2,'quantity',1)));
 take_id:=(v->>'id')::uuid;
 pre:=public.day_close_preview(b,null);
 if (pre->'blockers'->>'unpaid_invoices')::int < 1 then raise exception 'unpaid takeaway not counted'; end if;
 begin perform public.close_day(b,null,null,null); raise exception 'unpaid takeaway allowed end of day'; exception when invalid_parameter_value then null; end;
 perform public.transition_takeaway(take_id,'rejected','QA cancellation before close');
 pre:=public.day_close_preview(b,null);
 v:=public.close_day(b,null,null,'QA only');
 if not exists(select 1 from public.daily_closings where branch_id=b and net_sales_paise=amt+takeaway_cash+takeaway_upi+takeaway_card and cash_collected_paise=a1+takeaway_cash and upi_collected_paise=a2+takeaway_upi and other_collected_paise=a3+takeaway_card) then raise exception 'daily closing reconciliation mismatch: %',pre; end if;
 begin perform public.close_day(b,null,null,null); raise exception 'duplicate day close accepted'; exception when unique_violation then null; end;
 report:=array_append(report,'shift cash reconciliation, variance reason, unpaid takeaway/open-shift guards, day close totals, duplicate guard: PASS');
 reset role;
 raise exception using errcode='ZX001',message='rollback QA';
 exception when sqlstate 'ZX001' then null;
 when others then raise exception 'test stage after %: % [%]',report,sqlerrm,sqlstate;
 end;
 perform set_config('qa.billing_regression_result',to_jsonb(report)::text,false);
end $qa$;
select current_setting('qa.billing_regression_result',true)::jsonb as results;
