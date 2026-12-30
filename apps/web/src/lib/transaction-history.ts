export function canViewHistory(identity: {role:string; permissions:ReadonlySet<string>} | null) {
  return !!identity && (identity.role === 'owner' || (
    (identity.role === 'manager' || identity.role === 'cashier') &&
    (identity.permissions.has('bill.generate') || identity.permissions.has('reports.view'))
  ));
}
export const HISTORY_PAGE_SIZE = 50;
export function parseHistoryFilters(params:URLSearchParams) {
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const branch=params.get('branch')||'';
  const receipt=params.get('receipt')||'';
  const from=params.get('from')||'';
  const to=params.get('to')||'';
  const pageText=params.get('page')||'0';
  const search=(params.get('search')||'').trim();
  const field=params.get('field')||'bill';
  const method=params.get('method')||'';
  const date=(s:string)=>!s||(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s)&&Number.isFinite(Date.parse(s)));
  if((branch&&!uuid.test(branch))||(receipt&&!uuid.test(receipt))||!date(from)||!date(to)||
    (from&&to&&from>=to)||!/^\d{1,4}$/.test(pageText)||Number(pageText)>2000||
    search.length>80||!['bill','table','receipt'].includes(field)||!['','cash','upi','card','external'].includes(method)) return null;
  return {branch,receipt,from,to,page:Number(pageText),search,field,method};
}
export function paymentLabel(method:string) {
  return method==='upi'?'UPI':method==='external'?'Settled at counter':method.charAt(0).toUpperCase()+method.slice(1);
}
export type TransactionRow = {
  id:string; receipt_number:string; branch_id:string; issued_at:string; total_paise:number;
  payment_methods:string[]; invoices:{invoice_number:string;table_label_snapshot:string};
  branches:{name:string;timezone:string}|null;
};
