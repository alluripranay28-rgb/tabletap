import { redirect } from 'next/navigation';
import { getStaffIdentity } from '@/lib/auth';
import { canViewHistory } from '@/lib/transaction-history';
import { TransactionHistory } from '@/components/transaction-history';

export const dynamic='force-dynamic';
export default async function HistoryPage(){
  const identity=await getStaffIdentity();
  if(!identity)redirect('/login');
  if(!canViewHistory(identity))redirect('/');
  return <TransactionHistory initialBranch={identity.branchId??''}/>;
}
