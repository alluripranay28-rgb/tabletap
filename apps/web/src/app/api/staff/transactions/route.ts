import { getStaffIdentity } from '@/lib/auth';
import { createClient } from '@/lib/supabase/server';
import { apiLimit,apiReply,limited,isCrossOrigin } from '@/lib/api-protection';
import { canViewHistory,HISTORY_PAGE_SIZE,parseHistoryFilters } from '@/lib/transaction-history';
import type { ReceiptData } from '@/app/r/[token]/receipt';

export const dynamic='force-dynamic';
const invoiceEmbed='invoices!receipts_invoice_id_fkey!inner(invoice_number,table_label_snapshot,status,balance_paise)';
const branchEmbed='branches!receipts_branch_id_fkey(name,timezone)';
const listFields='id,receipt_number,branch_id,issued_at,total_paise,payment_methods,'+invoiceEmbed+','+branchEmbed;
type DetailRow={receipt_number:string;issued_at:string;total_paise:number;payment_methods:string[];thank_you_message:string|null;
  invoice_id:string;invoices:{invoice_number:string;table_label_snapshot:string;restaurant_name_snapshot:string;branch_address_snapshot:string|null;gstin_snapshot:string|null};
  branches:{name:string;timezone:string}|null};

export async function GET(request:Request){
  if(isCrossOrigin(request))return apiReply({error:'Cross-origin request refused.'},403);
  const identity=await getStaffIdentity();
  if(!identity)return apiReply({error:'Sign in to view transactions.'},401);
  if(!canViewHistory(identity))return apiReply({error:'Not authorised to view transaction history.'},403);
  const retry=apiLimit('staff-transaction-history',identity.staffId,120);
  if(retry)return limited(retry);
  const filters=parseHistoryFilters(new URL(request.url).searchParams);
  if(!filters)return apiReply({error:'Invalid transaction filters.'},400);
  // The caller's own JWT and RLS, never service role. The tenant is derived
  // from authenticated identity, not from a URL parameter.
  const db=await createClient();
  const fixedBranch=identity.branchId;
  if(fixedBranch&&filters.branch&&filters.branch!==fixedBranch)return apiReply({error:'Branch not available.'},403);
  const branch=fixedBranch||filters.branch;
  if(filters.receipt){
    let q=db.from('receipts').select('receipt_number,issued_at,total_paise,payment_methods,thank_you_message,invoice_id,invoices!receipts_invoice_id_fkey!inner(invoice_number,table_label_snapshot,status,balance_paise,restaurant_name_snapshot,branch_address_snapshot,gstin_snapshot),'+branchEmbed)
      .eq('restaurant_id',identity.restaurantId).eq('id',filters.receipt).eq('invoices.status','paid').eq('invoices.balance_paise',0);
    if(branch)q=q.eq('branch_id',branch);
    const {data,error}=await q.maybeSingle();
    if(error)return apiReply({error:'Could not load receipt.'},500);
    if(!data)return apiReply({error:'Receipt not available.'},404);
    const r=data as unknown as DetailRow;
    const lines=await db.from('invoice_lines').select('description,variant_description,addons_description,quantity,total_paise')
      .eq('restaurant_id',identity.restaurantId).eq('invoice_id',r.invoice_id).order('sort_order').order('id');
    if(lines.error)return apiReply({error:'Could not load receipt items.'},500);
    const receipt:ReceiptData={
      receipt_number:r.receipt_number,invoice_number:r.invoices.invoice_number,issued_at:r.issued_at,total_paise:r.total_paise,
      payment_methods:r.payment_methods,thank_you_message:r.thank_you_message,restaurant_name:r.invoices.restaurant_name_snapshot,
      branch_address:r.invoices.branch_address_snapshot,gstin:r.invoices.gstin_snapshot,table_label:r.invoices.table_label_snapshot,
      timezone:r.branches?.timezone,branch_name:r.branches?.name??null,branch_phone:null,logo_url:null,menu_theme_key:null,
      brand_primary:null,brand_accent:null,review_url:null,lines:(lines.data??[]).map(l=>({description:l.description,variant:l.variant_description,addons:l.addons_description,quantity:l.quantity,total_paise:l.total_paise})),
    };
    return apiReply({receipt});
  }
  let q=db.from('receipts').select(listFields).eq('restaurant_id',identity.restaurantId)
    .eq('invoices.status','paid').eq('invoices.balance_paise',0);
  if(branch)q=q.eq('branch_id',branch);
  if(filters.from)q=q.gte('issued_at',filters.from);
  if(filters.to)q=q.lt('issued_at',filters.to);
  if(filters.method)q=q.contains('payment_methods',[filters.method]);
  if(filters.search){
    const col=filters.field==='table'?'invoices.table_label_snapshot':filters.field==='receipt'?'receipt_number':'invoices.invoice_number';
    // Parameterised filter; escape user-authored LIKE wildcards.
    q=q.ilike(col,'%'+filters.search.replace(/[\\%_]/g,'\\$&')+'%');
  }
  const start=filters.page*HISTORY_PAGE_SIZE;
  let branches=db.from('branches').select('id,name').eq('restaurant_id',identity.restaurantId).order('name');
  if(fixedBranch)branches=branches.eq('id',fixedBranch);
  const [result,branchResult]=await Promise.all([
    q.order('issued_at',{ascending:false}).order('id',{ascending:false}).range(start,start+HISTORY_PAGE_SIZE),
    branches,
  ]);
  if(result.error||branchResult.error)return apiReply({error:'Could not load transactions.'},500);
  return apiReply({rows:(result.data??[]).slice(0,HISTORY_PAGE_SIZE),hasMore:(result.data??[]).length>HISTORY_PAGE_SIZE,branches:branchResult.data??[],fixedBranch});
}
