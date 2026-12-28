export type StaffNotification = {
  id: string;
  restaurant_id?: string;
  branch_id?: string;
  recipient_staff_id: string | null;
  event_key: string;
  title: string;
  payload: Record<string, unknown> | null;
  created_at: string;
  read_at: string | null;
  acknowledged_at: string | null;
  dismissed_at: string | null;
  expires_at: string | null;
};

export const VOICE_MAX_AGE_MS = 120_000;
export function isFreshForStaff(row: StaffNotification, staffId: string, now: number) {
  const age = now - Date.parse(row.created_at);
  return row.recipient_staff_id === staffId && !row.read_at && !row.acknowledged_at &&
    !row.dismissed_at && (!row.expires_at || Date.parse(row.expires_at) > now) &&
    age >= -30_000 && age <= VOICE_MAX_AGE_MS;
}
export function tableLabel(row: Pick<StaffNotification, 'payload'>): string {
  const label = row.payload?.table_number ?? row.payload?.table_label;
  return typeof label === 'string' || typeof label === 'number' ? String(label).trim() : '';
}

const phrases: Record<string, Record<string, string>> = {
  en: {
    'order.placed': 'New order received.',
    'order.additional': 'Additional order received.',
    'order.modified': 'Order updated. Please check.',
    'order.cancelled': 'Order cancelled.',
    'order.delayed': 'Order is delayed. Please check.',
    'item.ready': 'Food is ready. Please serve.',
    'service.requested': 'Customer needs assistance.',
    'service.unattended': 'Customer request is still waiting. Please check.',
    'bill.requested': 'Bill requested.',
    'payment.verify_upi': 'Please verify UPI payment.',
    'payment.cash_requested': 'Cash payment requested.',
    'payment.verified': 'Payment successful.',
    'payment.disputed': 'Payment issue. Please check.',
    'table.cleaning': 'Please clean the table.',
    'table.transferred': 'Table transferred. Please check.',
    'complaint.raised': 'Customer complaint. Please check.',
    'approval.requested': 'Approval required.',
    'duty.handover_required': 'Staff handover required.',
    'stock.low': 'Stock is running low.',
    'reservation.due': 'Reservation arriving soon.',
  },
  te: {
    'order.modified': 'ఆర్డర్ మార్చబడింది. దయచేసి చూడండి.',
    'order.cancelled': 'ఆర్డర్ రద్దయింది.',
    'payment.disputed': 'చెల్లింపులో సమస్య. దయచేసి చూడండి.',
    'table.transferred': 'టేబుల్ మారింది. దయచేసి చూడండి.',
    'complaint.raised': 'కస్టమర్ ఫిర్యాదు. దయచేసి చూడండి.',
    'approval.requested': 'అనుమతి అవసరం.',
    'duty.handover_required': 'డ్యూటీ అప్పగించాలి.',
    'stock.low': 'స్టాక్ తక్కువగా ఉంది.',
    'reservation.due': 'రిజర్వేషన్ సమయం దగ్గరపడింది.',
    'order.placed': 'కొత్త ఆర్డర్ వచ్చింది.',
    'order.additional': 'అదనపు ఆర్డర్ వచ్చింది.',
    'item.ready': 'భోజనం సిద్ధంగా ఉంది. దయచేసి సర్వ్ చేయండి.',
    'service.requested': 'కస్టమర్‌కు సహాయం కావాలి.',
    'service.unattended': 'కస్టమర్ ఇంకా వేచి ఉన్నారు. దయచేసి చూడండి.',
    'bill.requested': 'బిల్లు కావాలి.',
    'payment.verify_upi': 'యూపీఐ చెల్లింపును తనిఖీ చేయండి.',
    'payment.cash_requested': 'నగదు చెల్లింపు కోరారు.',
    'payment.verified': 'చెల్లింపు పూర్తయింది.',
    'table.cleaning': 'దయచేసి టేబుల్ శుభ్రం చేయండి.',
    'order.delayed': 'ఆర్డర్ ఆలస్యం అవుతోంది. దయచేసి చూడండి.',
  },
  hi: {
    'order.modified': 'ऑर्डर बदला गया है। कृपया देखें।',
    'order.cancelled': 'ऑर्डर रद्द हो गया है।',
    'payment.disputed': 'भुगतान में समस्या है। कृपया देखें।',
    'table.transferred': 'टेबल बदली गई है। कृपया देखें।',
    'complaint.raised': 'ग्राहक की शिकायत है। कृपया देखें।',
    'approval.requested': 'अनुमोदन आवश्यक है।',
    'duty.handover_required': 'ड्यूटी सौंपना आवश्यक है।',
    'stock.low': 'स्टॉक कम है।',
    'reservation.due': 'आरक्षण का समय नज़दीक है।',
    'order.placed': 'नया ऑर्डर आया है।',
    'order.additional': 'अतिरिक्त ऑर्डर आया है।',
    'item.ready': 'खाना तैयार है। कृपया परोसें।',
    'service.requested': 'ग्राहक को सहायता चाहिए।',
    'service.unattended': 'ग्राहक अभी भी इंतज़ार कर रहे हैं।',
    'bill.requested': 'बिल चाहिए।',
    'payment.verify_upi': 'यूपीआई भुगतान की जाँच करें।',
    'payment.cash_requested': 'नकद भुगतान का अनुरोध है।',
    'payment.verified': 'भुगतान सफल हुआ।',
    'table.cleaning': 'कृपया टेबल साफ करें।',
    'order.delayed': 'ऑर्डर में देरी हो रही है। कृपया देखें।',
  },
};

export function fallbackMessage(row: Pick<StaffNotification, 'event_key' | 'title' | 'payload'>, language: string): string {
  const phrase = phrases[language]?.[row.event_key];
  // Never speak another language without the staff member's choice.
  if (!phrase) return language === 'en' ? row.title : '';
  const label = tableLabel(row);
  if (!label) return phrase;
  const prefix = language === 'te' ? 'టేబుల్ నంబర్' : language === 'hi' ? 'टेबल नंबर' : 'Table number';
  return prefix + ' ' + label + ', ' + phrase;
}
