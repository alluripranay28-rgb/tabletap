import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { can, getStaffIdentity } from '@/lib/auth';
import { Offers, type OfferRow, type CouponRow, type ProgramRow, type BalanceRow } from './offers';
import { Campaigns, type CampaignRow } from './campaigns';

export const dynamic = 'force-dynamic';

/**
 * Offers, vouchers and points (modules 36 and the loyalty half of 34).
 *
 * One screen because they are one decision — what the restaurant gives away
 * and on what terms. An offer is the rule; a coupon is one voucher carrying
 * that rule to one guest; points are the standing version of the same idea.
 */
export default async function OffersPage() {
  const identity = await getStaffIdentity();
  if (!identity) redirect('/login');
  if (!can(identity, 'marketing.send')) redirect('/');

  const supabase = await createClient();
  const [offers, coupons, programs, balances, campaigns] = await Promise.all([
    supabase.from('offers').select('*').order('created_at', { ascending: false }),
    supabase
      .from('coupons')
      .select('id, code, offer_id, max_redemptions, redemption_count, valid_until, is_active')
      .order('created_at', { ascending: false })
      .limit(50),
    supabase.from('loyalty_programs').select('*').order('created_at'),
    // The balance is a view over the transactions, so it cannot drift from
    // the history it is made of.
    supabase
      .from('v_loyalty_balances')
      .select('*')
      .order('points_balance', { ascending: false })
      .limit(25),
    supabase.from('whatsapp_campaigns').select('*').order('created_at', { ascending: false }).limit(30),
  ]);

  return (
    <div className="space-y-4">
      <Offers
        initialOffers={(offers.data ?? []) as OfferRow[]}
        initialCoupons={(coupons.data ?? []) as CouponRow[]}
        program={((programs.data ?? []) as ProgramRow[])[0] ?? null}
        balances={(balances.data ?? []) as BalanceRow[]}
        restaurantId={identity.restaurantId}
      />
      <Campaigns
        initial={(campaigns.data ?? []) as CampaignRow[]}
        restaurantId={identity.restaurantId}
      />
    </div>
  );
}
