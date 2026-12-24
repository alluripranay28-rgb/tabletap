import { notFound } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { Receipt, type ReceiptData } from './receipt';

export const dynamic = 'force-dynamic';

/**
 * A guest's own receipt: /r/<public_token> (modules 27, 28).
 *
 * 0011 built the token for exactly this and said why it is unguessable:
 * the person holding it has already left and will never have an account.
 *
 * Read with the ordinary anon client, not the service role. receipt_by_token
 * is the boundary — it projects one receipt and nothing that leads to
 * another — so this page needs no privilege of its own, and the /t/[code]
 * page's reason for reaching for the service role (no principal exists yet
 * and the whole menu must be fetched) does not apply here.
 */
export default async function ReceiptPage({
  params,
}: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('receipt_by_token', { p_token: token });
  if (error || !data) notFound();

  return <Receipt token={token} data={data as ReceiptData} />;
}
