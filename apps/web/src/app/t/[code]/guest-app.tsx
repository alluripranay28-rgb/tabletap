'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GuestLocaleProvider, LanguagePicker, useLocale } from './locale';
import { WelcomeScreen } from './welcome-screen';
import {
  themeVars,
  formatPaise,
  type GuestStringKey,
  type OpeningHour,
  isOpenNow,
} from '@tabletap/shared';
import { Pill } from '@/components/ui';
import { DishSheet } from './dish-sheet';
import { createGuestClient } from '@/lib/supabase/guest';
import { createGuestTokenLease, GuestRenewalDenied, type GuestToken } from '@/lib/guest-token-lease';
import {
  placeOrder,
  createServiceRequest,
  requestBill,
  createUpiPaymentRequest,
  claimUpiPayment,
  requestCashPayment,
  RpcError,
  type PlaceOrderResult,
} from '@/lib/rpc';
import { useRealtimeFeed } from '@/lib/realtime';
import { useRefreshQueue } from '@/lib/use-refresh-queue';
import { ReviewSheet, type ReviewLine } from './review-sheet';
import type { Suggestion } from './upsell-strip';
import { OrderTracker, type TrackedOrder } from './order-tracker';
import { serverClockAnchor, type ClockAnchor } from '@/lib/order-tracking';
import { ServiceSheet, type RequestType, type OpenRequest } from './service-sheet';
import { BillPanel, type BillPreview } from './bill-panel';
import { PaymentPanel, type GuestPayment } from './payment-panel';
import { toast, ToastHost } from '@/components/toast';

/**
 * A cart entry is a dish AND the portion of it, not a dish.
 *
 * Keyed on the item alone, a guest ordering a half plate and a full plate
 * of the same biryani had one line that could only be one of them. The
 * empty half means "however this dish is sold" — which is most of them,
 * and which place_order resolves from the live menu rather than from
 * whatever the phone was told when the page loaded.
 */
/* Pricing depends on the menu and the portion and on nothing in a render,
   so it lives out here. Declared inside the component these were new
   functions every render, which a useMemo over the cart then had to list
   as a dependency — and a dependency that changes every render is a
   useMemo that never holds. */
function priceOf(item: Item): number {
  const def = item.menu_item_variants.find((v) => v.is_default);
  return def ? def.price_paise : item.base_price_paise;
}

function priceOfVariant(item: Item, variantId: string | null): number {
  if (variantId) {
    const v = item.menu_item_variants.find((x) => x.id === variantId);
    if (v) return v.price_paise;
  }
  return priceOf(item);
}

const KEY_SEP = '::';

function cartKey(itemId: string, variantId: string | null): string {
  return `${itemId}${KEY_SEP}${variantId ?? ''}`;
}

function readKey(key: string): { itemId: string; variantId: string | null } {
  const [itemId = '', variantId = ''] = key.split(KEY_SEP);
  return { itemId, variantId: variantId || null };
}

type Variant = { id: string; name: string; price_paise: number; is_default: boolean; is_available: boolean };
type Item = {
  id: string;
  category_id: string;
  name: string;
  short_description: string | null;
  /** Supplied by the restaurant, never machine generated. See 0052. */
  name_translations: Record<string, string> | null;
  description_translations: Record<string, string> | null;
  image_url: string | null;
  base_price_paise: number;
  compare_at_paise: number | null;
  diet: string;
  is_available: boolean;
  is_bestseller: boolean;
  is_recommended: boolean;
  menu_item_variants: Variant[];
  /**
   * The shared library match (module 5, 0046). A restaurant's own photo on
   * image_url always wins; this is what a restaurant that has uploaded
   * nothing gets, so a new menu is not a wall of grey boxes on day one.
   * PostgREST returns a to-one embed as an object at runtime, but types it
   * as an array — the generated types cannot tell a one-to-one foreign key
   * from a one-to-many. Rather than cast the truth away, both shapes are
   * accepted and normalised where it is read.
   */
  dish_images: { image_url: string | null }[] | { image_url: string | null } | null;
};
type Category = {
  id: string;
  name: string;
  name_translations: Record<string, string> | null;
  description: string | null;
  is_paused: boolean;
};

type GeoState =
  | { status: 'idle' }
  | { status: 'locating' }
  | { status: 'inside'; coords: GeolocationCoordinates }
  | { status: 'outside'; metres: number }
  | { status: 'imprecise'; accuracy: number }
  | { status: 'denied' }
  | { status: 'unavailable' };

/**
 * An idempotency key.
 *
 * `crypto.randomUUID` is only defined in a secure context, and a restaurant's
 * staff testing over a plain-http LAN address is not one. Falling back keeps
 * duplicate protection working there instead of throwing during render;
 * place_order only requires eight characters and uniqueness per session.
 */
function newRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * place_order raises with a `hint` naming the rule that stopped it. Branch on
 * the hint, never on the message: the hints are a contract, the messages are
 * for a developer reading logs.
 *
 * Returns a key, not a sentence, because this runs outside the component and
 * the guest may be reading Telugu. Two cases carry a server-written message
 * instead — a paused kitchen and a sold-out item, where the restaurant's own
 * words are the useful part — and those stay in the language the restaurant
 * typed them in, which is the same rule the menu follows.
 */
type OrderFailure = { key: GuestStringKey } | { text: string } | { key: GuestStringKey; after: string };

function failureForHint(error: RpcError): OrderFailure {
  const hint = error.hint ?? '';
  if (hint.startsWith('geofence:')) {
    switch (hint.slice('geofence:'.length)) {
      case 'outside_geofence':
        return { key: 'outsideRestaurant' };
      case 'location_accuracy_too_low':
        return { key: 'locationNotPrecise' };
      case 'location_unavailable':
        return { key: 'locationNotRead' };
      default:
        return { key: 'locationRejected' };
    }
  }
  switch (hint) {
    case 'ordering_paused':
    case 'table_ordering_disabled':
      return { text: error.message };
    case 'item_unavailable':
    case 'variant_unavailable':
      return { text: error.message, key: 'removeAndRetry' } as OrderFailure;
    case 'session_not_open':
      return { key: 'tableClosed' };
    case 'restaurant_suspended':
      return { key: 'orderingUnavailableRestaurant' };
    default:
      return { key: 'orderFailed' };
  }
}

/** Renders a failure once a translator is in hand. */
function sayFailure(failure: OrderFailure, t: (key: GuestStringKey) => string): string {
  if ('key' in failure && 'text' in failure) {
    return `${(failure as { text: string }).text}. ${t(failure.key)}`;
  }
  if ('key' in failure) return t(failure.key);
  return failure.text;
}

/** Matches app.distance_metres so the client's verdict agrees with the server's. */
function distanceMetres(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(toRad(lat2 - lat1) / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(toRad(lon2 - lon1) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

/**
 * The guest app, wrapped in the language the guest reads.
 *
 * A thin shell on purpose: the provider has to sit above every component
 * that shows a word, and the body is the thing that has to be inside it.
 */
export function GuestApp(props: React.ComponentProps<typeof GuestAppBody>) {
  return (
    <GuestLocaleProvider
      restaurantId={props.restaurant.id}
      defaultLocale={props.restaurant.default_locale ?? 'en'}
    >
      <GuestAppBody {...props} />
    </GuestLocaleProvider>
  );
}

/**
 * The green-square-and-dot an Indian menu is required to carry beside a
 * vegetarian dish. The same component draws it on every dish row and on the
 * filter, so the thing you press to filter is visibly the thing you are
 * filtering for.
 */
function DietMark({ nonVeg, label, className = '' }: { nonVeg: boolean; label?: string; className?: string }) {
  // Written out in full rather than built from a variable. Tailwind finds
  // class names by scanning the source as text, so `ring-${colour}` compiles
  // without complaint and then has no CSS behind it — the mark renders as an
  // invisible empty box. The build does not catch this.
  return (
    <span
      aria-label={label}
      className={`size-3 shrink-0 rounded-sm ring-1 ${nonVeg ? 'ring-err' : 'ring-ok'} ${className}`}
    >
      <span className={`block size-full scale-50 rounded-full ${nonVeg ? 'bg-err' : 'bg-ok'}`} />
    </span>
  );
}

function GuestAppBody({
  publicCode,
  restaurant,
  branch,
  table,
  categories,
  items,
  requestTypes,
  closedAtLoad,
}: {
  publicCode: string;
  restaurant: {
    id: string;
    name: string;
    tagline: string | null;
    logo_url: string | null;
    banner_url: string | null;
    brand_primary: string;
    brand_accent: string;
    welcome_message: string | null;
    rating: number | null;
    rating_count: number | null;
    default_locale: string | null;
    menu_theme_key: string | null;
  };
  branch: {
    id: string;
    latitude: number | null;
    longitude: number | null;
    geofence_enabled: boolean;
    geofence_radius_m: number;
    geofence_max_accuracy_m: number;
    ordering_paused: boolean;
    ordering_paused_reason: string | null;
    customer_announcement: string | null;
    prices_include_tax: boolean;
    address_line1: string | null;
    address_line2: string | null;
    city: string | null;
    phone: string | null;
    operating_hours: OpeningHour[] | null;
    timezone: string;
  };
  table: { id: string; label: string; ordering_disabled: boolean };
  categories: Category[];
  items: Item[];
  requestTypes: RequestType[];
  closedAtLoad: boolean;
}) {
  const { t, f, own, locale, chosen } = useLocale();
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [tokenLease, setTokenLease] = useState<ReturnType<typeof createGuestTokenLease> | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [cart, setCart] = useState<Record<string, number>>({});
  const [geo, setGeo] = useState<GeoState>({ status: 'idle' });
  // Which screen the guest is on. A scan opens the welcome screen, which is
  // what a QR code on a table should do: say where you are before it says
  // what to eat. It is one tap to leave and it does not come back until the
  // page is loaded afresh, so a guest ordering a second round never sees it
  // twice.
  const [stage, setStage] = useState<'welcome' | 'app'>('welcome');
  // Which chip in the category strip is pressed: 'all', one of the three
  // cross-category chips, or a category's own id. The prototype calls this
  // F.cat and treats all four kinds the same way, and so does the predicate
  // below, so a category needs no special case.
  const [section, setSection] = useState<string>('all');
  const [vegOnly, setVegOnly] = useState(false);
  const [search, setSearch] = useState('');

  // The dish whose own screen is open. Null is the menu.
  const [detail, setDetail] = useState<Item | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<PlaceOrderResult | null>(null);
  const [orders, setOrders] = useState<TrackedOrder[]>([]);
  const [trackingClock, setTrackingClock] = useState<ClockAnchor | null>(null);

  /* The menu and everything about this table's orders used to be one long
     scroll: tracker, bill, payment, then the search box and the dishes. A
     guest halfway through choosing a second round had to scroll past their
     own bill to get back to the food, and a guest wanting to know where
     their order was had to scroll past the whole menu. Two tabs, and each
     answers one question. */
  const [tab, setTab] = useState<'menu' | 'orders'>('menu');

  const [servicing, setServicing] = useState(false);
  const [busyTypeId, setBusyTypeId] = useState<string | null>(null);
  const [serviceError, setServiceError] = useState<string | null>(null);
  const [openRequests, setOpenRequests] = useState<OpenRequest[]>([]);

  const [preview, setPreview] = useState<BillPreview | null>(null);
  const [receiptToken, setReceiptToken] = useState<string | null>(null);
  const [requestingBill, setRequestingBill] = useState(false);
  const [billError, setBillError] = useState<string | null>(null);

  const [payments, setPayments] = useState<GuestPayment[]>([]);
  const [payBusy, setPayBusy] = useState<string | null>(null);
  const [payError, setPayError] = useState<string | null>(null);

  /**
   * One id per cart, held across retries and regenerated only after an order
   * is actually created. This is the whole of the duplicate protection: a
   * double tap, a refresh mid-request or a dropped response all resend the
   * same id, and place_order returns the original order rather than making a
   * second one.
   */
  const requestId = useRef<string>(newRequestId());

  /** PostgREST and Realtime both authorised by the session's own JWT. */
  const client = useMemo(() => (tokenLease ? createGuestClient(tokenLease.getToken) : null), [tokenLease]);

  /**
   * The translator, held in a ref for the handful of places that only need it
   * to word a failure. `t` is a new closure on every language change, so an
   * effect that lists it as a dependency re-runs when the guest taps Telugu —
   * which for the session exchange below meant opening the table session
   * again for nothing. Read through the ref, the exchange depends on the one
   * thing it is actually about: the scanned code.
   */
  const translate = useRef(t);
  useEffect(() => {
    translate.current = t;
  });

  // Exchange the scanned code for a scoped session JWT. Everything the guest
  // does afterwards is authorised by the dining_session_id claim it carries.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/session', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ public_code: publicCode }),
        });
        const body = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setSessionError(body.message ?? translate.current('tableUnavailable'));
          return;
        }
        setSessionId(body.session_id);
        setTokenLease(createGuestTokenLease(body as GuestToken, async (id) => {
          const renewal = await fetch('/api/session', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ session_id: id }),
            cache: 'no-store',
            signal: AbortSignal.timeout(8_000),
          });
          if (renewal.status === 401) throw new GuestRenewalDenied('Guest credential expired');
          if (!renewal.ok) throw new Error('Guest renewal temporarily unavailable');
          return await renewal.json() as GuestToken;
        }));
      } catch {
        if (!cancelled) setSessionError(translate.current('cannotReach'));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [publicCode]);

  /**
   * Location is requested only when the guest is about to order, not on load.
   *
   * Module 4 asks that verification happen "without displaying unnecessary
   * location messages" when the guest is where they should be — so a
   * successful check says nothing at all. The server checks again regardless;
   * this is only to fail fast and explain itself before a round trip.
   */
  const checkLocation = useCallback(async (): Promise<GeolocationCoordinates | null> => {
    if (!branch.geofence_enabled || branch.latitude == null || branch.longitude == null) {
      return null;
    }
    if (!('geolocation' in navigator)) {
      setGeo({ status: 'unavailable' });
      return null;
    }

    setGeo({ status: 'locating' });
    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          // app.branch_allows_ordering_from rejects a reading worse than the
          // branch's threshold before it measures anything, because a phone
          // reporting ±500 m inside a 120 m fence tells you nothing. Apply the
          // same rule here, in the same order, so the client never promises
          // something the server will refuse.
          if (pos.coords.accuracy > branch.geofence_max_accuracy_m) {
            setGeo({ status: 'imprecise', accuracy: Math.round(pos.coords.accuracy) });
            resolve(null);
            return;
          }
          const metres = distanceMetres(branch.latitude!, branch.longitude!, pos.coords.latitude, pos.coords.longitude);
          if (metres <= branch.geofence_radius_m) {
            setGeo({ status: 'inside', coords: pos.coords });
            resolve(pos.coords);
          } else {
            setGeo({ status: 'outside', metres: Math.round(metres) });
            resolve(null);
          }
        },
        (err) => {
          setGeo({ status: err.code === err.PERMISSION_DENIED ? 'denied' : 'unavailable' });
          resolve(null);
        },
        { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 },
      );
    });
  }, [branch]);

  // One SECURITY INVOKER snapshot, scoped by the signed guest JWT.
  // All four panels see the same database statement, with existing RLS.
  const refreshSeq = useRef(0);
  const snapshotVersion = useRef<string | null>(null);
  const readSnapshot = useCallback(async () => {
    if (!client || !sessionId) return;
    const seq = ++refreshSeq.current;
    const started = performance.now();
    const result = await client.rpc('guest_session_snapshot').then(r => r, () => null);
    const received = performance.now();
    if (!result) return;
    const { data, error } = result;
    if (seq !== refreshSeq.current || error || !data) return;
    const snapshot = data as {
      version?: string | null;
      server_now?: string;
      receipt_token?: string | null;
      orders: TrackedOrder[];
      preview: BillPreview | null;
      requests: OpenRequest[];
      payments: GuestPayment[];
    };
    snapshotVersion.current = snapshot.version ?? null;
    if (snapshot.server_now) setTrackingClock(serverClockAnchor(snapshot.server_now, started, received));
    setOrders(snapshot.orders);
    setPreview(snapshot.preview);
    setOpenRequests(snapshot.requests);
    setPayments(snapshot.payments);
    setReceiptToken(snapshot.receipt_token && /^[A-Za-z0-9_-]{24,64}$/.test(snapshot.receipt_token) ? snapshot.receipt_token : null);
  }, [client, sessionId]);
  const refreshAll = useRefreshQueue(readSnapshot);

  useEffect(() => {
    snapshotVersion.current = null;
    void refreshAll();
    return () => { refreshSeq.current += 1; };
  }, [refreshAll]);

  // A quiet menu/browser need not hold a socket. Existing orders (including
  // shared tables), an active service request or a bill keep it connected.
  // The orders tab always connects, even before the first order is placed.
  const finished = Boolean(receiptToken) || preview?.session_status === 'closed' || preview?.session_status === 'abandoned';

  // The receipt exists only after committed settlement. Replacing the QR
  // URL also means refreshing this screen won't start a new dining session.
  useEffect(() => {
    if (receiptToken) window.location.replace(`/r/${receiptToken}`);
  }, [receiptToken]);
  const needsRealtime = !finished && (
    tab === 'orders' || orders.length > 0 || openRequests.length > 0 ||
    payments.length > 0 || Boolean(preview?.bill_requested_at) ||
    Boolean(confirmation) || submitting || Boolean(busyTypeId) ||
    requestingBill || Boolean(payBusy)
  );

  // Keep the same client/socket and renew its token before expiry. HTTP
  // requests and channel reauthentication share the single-flight lease.
  useEffect(() => {
    if (!client || !tokenLease || finished) return;
    let stopped = false;
    let checking = false;
    const renew = async () => {
      if (stopped || checking || document.visibilityState !== 'visible' || !navigator.onLine) return;
      checking = true;
      try {
        await tokenLease.getToken();
        if (!stopped && needsRealtime) await client.realtime.setAuth();
      } catch {
        if (!stopped && tokenLease.isDenied()) setSessionError(translate.current('tableUnavailable'));
      } finally { checking = false; }
    };
    const timer = setInterval(() => void renew(), 45_000 + Math.random() * 15_000);
    const wake = () => void renew();
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    window.addEventListener('pageshow', wake);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('pageshow', wake);
    };
  }, [client, tokenLease, finished, needsRealtime]);

  // Idle browsing uses a tiny version read, not the full bill. Adaptive and
  // jittered checks keep the existing <=15s visible-idle discovery bound.
  // Active guest sockets still reconcile periodically if a broadcast is lost.
  useEffect(() => {
    if (!client || !sessionId || finished) return;
    let stopped = false;
    let checking = false;
    let unchanged = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function schedule() {
      if (stopped) return;
      clearTimeout(timer);
      const delay = needsRealtime ? 30_000 + Math.random() * 15_000
        : Math.min(12_000, 7_000 + unchanged * 1_000) + Math.random() * 3_000;
      timer = setTimeout(() => void check(), delay);
    }
    async function check() {
      if (stopped || checking) return;
      if (document.visibilityState !== 'visible' || !navigator.onLine) { schedule(); return; }
      checking = true;
      try {
        const { data, error } = await client!.rpc('guest_session_version');
        if (stopped) return;
        if (!error && typeof data === 'string' && data === snapshotVersion.current) {
          unchanged += 1;
        } else if (!error && typeof data === 'string') {
          unchanged = 0;
          await refreshAll();
        } else {
          // A failed version check cannot prove the screen is fresh.
          unchanged = 0;
          await refreshAll();
        }
      } catch {
        unchanged = 0;
      } finally {
        checking = false;
        schedule();
      }
    }
    const wake = () => { if (document.visibilityState === 'visible') void check(); };
    schedule();
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    window.addEventListener('pageshow', wake);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('pageshow', wake);
    };
  }, [client, sessionId, needsRealtime, finished, refreshAll]);

  useRealtimeFeed({
    scope: 'session',
    scopeId: sessionId ?? '',
    enabled: Boolean(sessionId && client && needsRealtime),
    client,
    onRecover: refreshAll,
    snapshotOnly: true,
    onEvent: (event, replayed) => {
      if (replayed) return; // recovery reads one authoritative snapshot
      const key = event.event_key;
      if (
        key.startsWith('order.') ||
        key.startsWith('item.') ||
        key.startsWith('service.') ||
        key.startsWith('bill.') ||
        key.startsWith('invoice.') ||
        key.startsWith('payment.') ||
        key.startsWith('table.') ||
        key.startsWith('tables.') ||
        key.startsWith('session.')
      ) {
        void refreshAll();
      }
    },
  });

  /**
   * Tell the guest, on their own screen, every time their food moves.
   *
   * Driven off the orders list rather than off the realtime events, and on
   * purpose. The events say a row changed; the list says what the guest can
   * actually see. A reconnection replays events the screen has already
   * shown — a guest coming back from a lock screen would get four popups
   * for things that happened while they were away — whereas a status they
   * have already been told about is, by then, a status that did not change.
   *
   * It also catches what the events miss: a status that moved while the tab
   * was asleep arrives as one refresh, not as the four events that caused
   * it, and this still announces the one thing that matters.
   */
  const seenStatus = useRef<Map<string, string> | null>(null);
  useEffect(() => {
    const now = new Map<string, string>();
    for (const order of orders) {
      for (const item of order.order_items) now.set(item.id, item.status);
    }

    const before = seenStatus.current;
    seenStatus.current = now;
    // First paint is not news. A guest opening the page to four items
    // already cooking should not be told four times that they are cooking.
    if (before === null) return;

    const moved: Array<{ name: string; status: string }> = [];
    for (const order of orders) {
      for (const item of order.order_items) {
        const was = before.get(item.id);
        if (was !== undefined && was !== item.status) {
          moved.push({ name: item.item_name_snapshot, status: item.status });
        }
      }
    }
    if (!moved.length) return;

    // One toast, not one per dish. Three items reaching the pass together
    // is one piece of news, and three popups in a row is three chances to
    // miss all of them. The order here is the order of interest, not the
    // order of the kitchen's workflow.
    const readyNow = moved.filter((m) => m.status === 'ready');
    const first = readyNow[0];
    if (readyNow.length === 1 && first) {
      toast(f('popupDishReady', { name: first.name }), 'good');
      return;
    }
    if (readyNow.length > 1) {
      toast(f('popupManyReady', { count: readyNow.length }), 'good');
      return;
    }
    // Accepted, preparing and served raise nothing. A guest at a table does
    // not need their phone to interrupt them four times for one dish; the
    // lines in "Track my orders" already carry each state, and they are
    // there to be looked at rather than pushed. Ready is the exception,
    // and the only one: it is the moment that asks something of them.
  }, [orders, f]);

  const visibleItems = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return items.filter((i) => {
      if (vegOnly && i.diet !== 'veg' && i.diet !== 'vegan' && i.diet !== 'jain') return false;
      if (!needle) return true;
      // Match what the guest can actually see. Searching only the English
      // name means a guest reading the Telugu menu types what is on their
      // screen and the list goes empty — the one result that makes a
      // search box feel broken. The original is still searched, so a name
      // the restaurant has not translated stays findable either way.
      const haystack = [
        i.name,
        own(i.name, i.name_translations),
        i.short_description ?? '',
        own(i.short_description ?? '', i.description_translations),
      ];
      return haystack.some((text) => text.toLowerCase().includes(needle));
    });
  }, [items, vegOnly, search, own]);

  /**
   * Whether a dish belongs under the chip that is pressed.
   *
   * 'offers' asks whether the dish is actually cheaper than its struck-out
   * price, not merely whether a struck-out price exists: a compare_at that
   * is equal to or below the price is not an offer, and putting such a dish
   * under Offers would be a small lie told to every guest who taps it.
   */
  const inSection = useCallback(
    (item: Item) => {
      if (section === 'all') return true;
      if (section === 'bestsellers') return item.is_bestseller;
      if (section === 'recommended') return item.is_recommended;
      if (section === 'offers') {
        return item.compare_at_paise !== null && item.compare_at_paise > item.base_price_paise;
      }
      return item.category_id === section;
    },
    [section],
  );

  /**
   * The chips, left to right: everything, then the three that cut across
   * categories, then the categories in the restaurant's own order.
   *
   * A cross-category chip is offered only when some dish on the menu today
   * would land under it. A restaurant that marks nothing as recommended
   * should not be given a Recommended tab that opens on an apology, and a
   * guest should not have to tap one to find that out. The categories are
   * judged the same way, against what the search and the veg filter have
   * already left, so the strip never offers a section that is empty.
   */
  const sections = useMemo(() => {
    const chips: { key: string; label: string }[] = [{ key: 'all', label: t('allDishes') }];
    const any = (test: (i: Item) => boolean) => visibleItems.some(test);

    if (any((i) => i.is_bestseller)) chips.push({ key: 'bestsellers', label: t('bestsellers') });
    if (any((i) => i.is_recommended)) chips.push({ key: 'recommended', label: t('recommended') });
    if (any((i) => i.compare_at_paise !== null && i.compare_at_paise > i.base_price_paise)) {
      chips.push({ key: 'offers', label: t('offers') });
    }
    for (const category of categories) {
      if (any((i) => i.category_id === category.id)) {
        chips.push({ key: category.id, label: own(category.name, category.name_translations) });
      }
    }
    return chips;
  }, [visibleItems, categories, own, t]);

  /**
   * A chip can stop existing underneath the guest — they pick Offers, then
   * type into the search until nothing is discounted any more. Falling back
   * to everything is better than leaving them on a tab that is no longer
   * in the strip, looking at an empty menu with nothing pressed.
   */
  const sectionExists = sections.some((chip) => chip.key === section);
  if (!sectionExists && section !== 'all') setSection('all');

  /**
   * The menu grouped by category, built once per filter change.
   *
   * The rows for a section used to be found with a filter inside the render,
   * once per category, so a twelve-section menu walked the whole item list
   * twelve times — and that happened again on every keystroke in the search
   * box and every tap on a + button, which is exactly when a phone is least
   * able to spare the work.
   */
  const itemsByCategory = useMemo(() => {
    const byCategory = new Map<string, Item[]>();
    for (const item of visibleItems) {
      const held = byCategory.get(item.category_id);
      if (held) held.push(item);
      else byCategory.set(item.category_id, [item]);
    }
    return byCategory;
  }, [visibleItems]);

  /** The cart holds ids; this is how a line finds its dish without a scan. */
  const itemsById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);

  const cartTotal = useMemo(
    () =>
      Object.entries(cart).reduce((sum, [key, qty]) => {
        const { itemId, variantId } = readKey(key);
        const item = itemsById.get(itemId);
        return item ? sum + priceOfVariant(item, variantId) * qty : sum;
      }, 0),
    [cart, itemsById],
  );
  const cartCount = Object.values(cart).reduce((a, b) => a + b, 0);

  /**
   * Whether the kitchen is shut, re-read while the page is open.
   *
   * The server works out the first value, because reading a clock during a
   * client render is impure and the compiler says so. From then on this is
   * a minute timer: the guest who sits down at ten to closing should find
   * ordering closed at closing, not at the reload they will never do.
   *
   * A branch with no hours filled in is never closed by this. isOpenNow
   * answers false for an empty list, and "we have not said" is not "we are
   * shut" — taking it that way would close every restaurant on its first
   * day on the platform, before anyone had typed an hour in.
   */
  const [closedNow, setClosedNow] = useState(closedAtLoad);
  useEffect(() => {
    const hours = branch.operating_hours;
    if (!hours?.length) return;
    const id = setInterval(() => setClosedNow(!isOpenNow(hours, branch.timezone)), 60_000);
    return () => clearInterval(id);
  }, [branch.operating_hours, branch.timezone]);

  const orderingBlocked = branch.ordering_paused || table.ordering_disabled || closedNow;

  const reviewLines = useMemo<ReviewLine[]>(
    () =>
      Object.entries(cart).flatMap(([key, quantity]) => {
        const { itemId, variantId } = readKey(key);
        const item = itemsById.get(itemId);
        if (!item) return [];
        const unitPaise = priceOfVariant(item, variantId);
        const variant = variantId
          ? item.menu_item_variants.find((v) => v.id === variantId)
          : item.menu_item_variants.find((v) => v.is_default);
        return [
          {
            itemId: item.id,
            name: own(item.name, item.name_translations),
            imageUrl: photoFor(item),
            // The chosen portion travels to the server now. place_order
            // still resolves the default when none is named — a dish sold
            // one way sends null and is priced from the live menu, which
            // keeps that decision in one place. What changed is that a
            // dish sold two ways is no longer decided for the guest.
            variantId,
            variantName: variant ? variant.name : null,
            quantity,
            unitPaise,
            totalPaise: unitPaise * quantity,
          },
        ];
      }),
    [cart, itemsById, own],
  );

  /** What the sheet says about location, if anything. Silence means fine. */
  const locationNotice =
    geo.status === 'denied'
      ? t('locationNeededSettings')
      : geo.status === 'outside'
        ? `You appear to be about ${geo.metres >= 1000 ? `${(geo.metres / 1000).toFixed(1)} km` : `${geo.metres} m`} from the restaurant. Orders can only be placed from your table.`
        : geo.status === 'imprecise'
          ? `Your location is only accurate to about ${geo.accuracy} m, which is not precise enough to confirm you are here. Try again in a moment.`
          : geo.status === 'unavailable'
            ? t('locationUnavailable')
            : null;

  /**
   * Asking for something.
   *
   * create_service_request decides who is responsible and tells only them.
   * A repeat tap inside the type's reminder window comes back as a duplicate
   * rather than an error, and the guest is told the same thing either way —
   * their request is with someone — because from their side it is.
   */
  const submitServiceRequest = useCallback(
    async (type: RequestType, note: string) => {
      if (!client || !sessionId || busyTypeId) return;
      setServiceError(null);
      setBusyTypeId(type.id);
      try {
        await createServiceRequest(client, sessionId, type.id, note.trim() || undefined);
        // No popup: the button itself becomes "Asked for 1".
        await refreshAll();
      } catch (error) {
        setServiceError(
          error instanceof RpcError
            ? error.message
            : t('cannotReachService'),
        );
      } finally {
        setBusyTypeId(null);
      }
    },
    [client, sessionId, busyTypeId, refreshAll, t],
  );

  /**
   * Requesting the bill.
   *
   * The button is disabled off the same gate the function asserts, so this
   * should not normally fail — but the kitchen can serve an item between the
   * read and the tap, and a manager can cancel one, so the refusal is still
   * handled rather than assumed away.
   */
  const submitBillRequest = useCallback(async () => {
    if (!client || !sessionId || requestingBill) return;
    setBillError(null);
    setRequestingBill(true);
    try {
      await requestBill(client, sessionId);
      // No popup: the bill panel itself changes under their thumb.
      await refreshAll();
    } catch (error) {
      setBillError(
        error instanceof RpcError && error.hint === 'items_not_served'
          ? error.message
          : error instanceof RpcError
            ? error.message
            : t('cannotReachBill'),
      );
      void refreshAll();
    } finally {
      setRequestingBill(false);
    }
  }, [client, sessionId, requestingBill, refreshAll, t]);

  /**
   * Paying.
   *
   * Three one-line handlers around the same guard, because every one of them
   * is a request rather than a settlement: creating a UPI payment produces a
   * payable intent, claiming it says the guest believes they have paid, and
   * asking to pay cash tells the counter to come over. None of them can move
   * money or mark the bill paid — only a cashier who has seen the credit can
   * do that, through verify_payment.
   */
  const payAction = useCallback(
    async (label: string, work: () => Promise<unknown>, fallback: string) => {
      if (!client || payBusy) return;
      setPayError(null);
      setPayBusy(label);
      try {
        await work();
        // No popup: all three payment paths change the panel they were
        // tapped in, and a guest who has just paid is looking at it.
        await refreshAll();
      } catch (error) {
        setPayError(error instanceof RpcError ? error.message : fallback);
      } finally {
        setPayBusy(null);
      }
    },
    [client, payBusy, refreshAll],
  );

  const payByUpi = useCallback(() => {
    const invoiceId = preview?.invoice_id;
    if (!client || !invoiceId) return;
    void payAction(
      'upi',
      () => createUpiPaymentRequest(client, invoiceId),
      t('paymentStartFailed'),
    );
  }, [client, preview?.invoice_id, payAction, t]);

  const payByCash = useCallback(() => {
    const invoiceId = preview?.invoice_id;
    if (!client || !invoiceId) return;
    void payAction(
      'cash',
      () => requestCashPayment(client, invoiceId),
      t('counterFailed'),
    );
  }, [client, preview?.invoice_id, payAction, t]);

  const claimPayment = useCallback(
    (paymentId: string, utr: string) => {
      if (!client) return;
      void payAction(
        'claim',
        () => claimUpiPayment(client, paymentId, utr.trim() || undefined),
        t('referenceFailed'),
      );
    },
    [client, payAction, t],
  );

  /**
   * The order transaction.
   *
   * Everything that matters happens inside place_order: the geofence verdict,
   * live prices, availability, the order number, the kitchen tickets and the
   * one-waiter notification, in a single transaction. This function's whole
   * job is to get a location fix, hand over the cart, and be honest about
   * whichever rule stopped it.
   */
  const submitOrder = useCallback(
    async (instructions: string) => {
      if (!client || !sessionId || submitting) return;
      setOrderError(null);
      setSubmitting(true);
      try {
        const coords = await checkLocation();
        if (branch.geofence_enabled && !coords) {
          // checkLocation has already set the state the notice reads from;
          // the sheet stays open so the guest sees why.
          return;
        }

        const result = await placeOrder(client, {
          sessionId,
          clientRequestId: requestId.current,
          items: reviewLines.map((line) => ({
            item_id: line.itemId,
            variant_id: line.variantId,
            quantity: line.quantity,
          })),
          latitude: coords?.latitude ?? null,
          longitude: coords?.longitude ?? null,
          accuracy: coords?.accuracy ?? null,
          instructions: instructions.trim() || null,
        });

        // Only now is the id spent. A failure above deliberately keeps it, so
        // a retry collapses into the same order instead of a second one.
        requestId.current = newRequestId();
        setCart({});
        setReviewing(false);
        // No popup: setConfirmation puts the green banner at the top of
        // the screen — "#25 is with the kitchen, about 22 minutes" — which
        // says more than a toast and stays until they dismiss it.
        setConfirmation(result);
        void refreshAll();
      } catch (error) {
        // A network failure is the one case where we genuinely do not know
        // whether the order exists — the request may have committed and the
        // response been lost. Say so, and point at the safe action: the key
        // is still unspent, so retrying either places the order or returns
        // the one already placed.
        setOrderError(
          error instanceof RpcError
            ? sayFailure(failureForHint(error), t)
            : t('retryPlaceOrder'),
        );
      } finally {
        setSubmitting(false);
      }
    },
    [client, sessionId, submitting, checkLocation, branch.geofence_enabled, reviewLines, refreshAll, t],
  );

  // Suggestions, fetched when the review sheet opens rather than kept
  // fresh as the cart changes. A list that reshuffles under a guest's
  // thumb while they are reading it is worse than a slightly stale one,
  // and this is read once, on the way to the button.
  useEffect(() => {
    if (!reviewing || !client || !sessionId) return;
    let cancelled = false;
    void client
      .rpc('suggest_upsell', {
        // The cart is keyed by item AND portion — `itemId::variantId`, and
        // `itemId::` for a dish sold one way. Those keys are not ids, and
        // sending them raw made every call fail with
        //   invalid input syntax for type uuid: "6eccaf1f-...-d74c9a74f245::"
        // so the suggestions were dead the whole time and said nothing,
        // because the handler below swallows an error on purpose. readKey is
        // what turns a key back into an id; this was the one place that did
        // not use it. Deduplicated, because two portions of one dish are
        // still one dish to suggest alongside.
        p_session_id: sessionId,
        p_item_ids: [...new Set(Object.keys(cart).map((key) => readKey(key).itemId))],
        p_limit: 2,
      })
      .then(({ data, error }) => {
        // A failed suggestion is not worth a word to the guest: the order
        // is the point and it is unaffected.
        if (!cancelled && !error && Array.isArray(data)) setSuggestions(data as Suggestion[]);
      });
    return () => {
      cancelled = true;
    };
    // cart is deliberately absent: see the note above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reviewing, client, sessionId]);

  // Recorded for the restaurant, not for the guest: their choice already
  // applies from localStorage. This is so a waiter walks up speaking the
  // right language and the printed bill matches the screen. Failing is
  // allowed to be silent — see 0053.
  useEffect(() => {
    if (!client || !chosen) return;
    void client.rpc('set_guest_locale', { p_locale: locale });
  }, [client, chosen, locale]);

  // One palette for both screens, so the welcome screen cannot drift away
  // from the menu it opens onto.
  const palette = {
    ...themeVars(restaurant.menu_theme_key, {
      primary: restaurant.brand_primary,
      accent: restaurant.brand_accent,
    }),
    '--brand-primary': restaurant.brand_primary,
    '--brand-accent': restaurant.brand_accent,
  } as React.CSSProperties;

  if (receiptToken) {
    return (
      <div className="themed min-h-dvh px-5 py-12" style={palette}>
        <main className="surface mx-auto max-w-md rounded-2xl border border-ink-200 p-6 text-center">
          <p role="status" className="font-semibold text-ok">{t('paidInFull')}</p>
          <a href={`/r/${receiptToken}`} className="mt-4 flex min-h-[48px] items-center justify-center rounded-xl font-semibold"
             style={{ background: 'var(--action)', color: 'var(--on-action)' }}>
            View receipt
          </a>
        </main>
      </div>
    );
  }

  if (stage === 'welcome') {
    const address =
      [branch.address_line1, branch.address_line2, branch.city]
        .filter((part): part is string => Boolean(part && part.trim()))
        .join(', ') || null;

    return (
      <div className="themed" style={palette}>
        <WelcomeScreen
          restaurantName={restaurant.name}
          tagline={restaurant.tagline}
          rating={restaurant.rating}
          ratingCount={restaurant.rating_count}
          logoUrl={restaurant.logo_url}
          bannerUrl={restaurant.banner_url}
          welcomeMessage={restaurant.welcome_message}
          tableLabel={table.label}
          address={address}
          phone={branch.phone}
          hours={branch.operating_hours}
          timezone={branch.timezone}
          hasOrders={orders.length > 0}
          onViewMenu={() => setStage('app')}
          onTrackOrders={() => {
            setStage('app');
            setTab('orders');
          }}
        />
      </div>
    );
  }

  return (
    <div className="themed min-h-dvh pb-28" style={palette}>
      {/* The only screen in the app that raises a popup, so the only one
          that mounts the host. A staff screen cannot show one by accident
          because there is nothing there to show it with. */}
      <ToastHost />
      <header className="px-5 pt-6" style={{ color: 'var(--action-text)' }}>
        <div className="flex items-center gap-3">
          {restaurant.logo_url && (
            // The size the class already gives it, stated so the browser
            // reserves the box from the intrinsic size too and the name
            // beside it does not step sideways when the logo lands.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={restaurant.logo_url}
              alt=""
              width={40}
              height={40}
              className="size-10 rounded-lg object-cover"
            />
          )}
          <div className="min-w-0">
            <h1 className="truncate text-[22px] font-bold tracking-tight">{restaurant.name}</h1>
            <p className="text-xs text-ink-500">{t('table')} {table.label}</p>
          </div>

          {/* The name, the table and the way to change language. Nothing
              else: the welcome message, the address and the hours all had
              their moment on the screen before this one, and repeating
              them above every screen pushes the menu down the page on the
              device with the least of it to spare.

              A choice you cannot change is a trap — somebody will hand
              this phone across the table — so the picker stays, as a
              corner control rather than a question. */}
          <div className="ml-auto">
            <LanguagePicker variant="dropdown" />
          </div>
        </div>
      </header>

      <div role="tablist" aria-label={t('menuTab')} className="mt-4 flex gap-2 px-5">
        {([['menu', t('menuTab')], ['orders', t('trackMyOrders')]] as const).map(([key, label]) => {
          const on = key === tab;
          return (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => setTab(key)}
              className={`pressable flex-1 rounded-full px-4 text-sm font-semibold ring-1 transition ${
                on ? 'ring-transparent' : 'surface text-ink-700 ring-ink-300'
              }`}
              style={on ? { background: 'var(--action)', color: 'var(--on-action)' } : undefined}
            >
              {label}
            </button>
          );
        })}
      </div>

      {branch.customer_announcement && (
        <p className="mx-5 mt-4 rounded-lg bg-warn-tint px-3 py-2 text-sm text-warn ring-1 ring-warn-soft">
          {branch.customer_announcement}
        </p>
      )}

      {orderingBlocked && (
        <p className="mx-5 mt-4 rounded-lg bg-ink-100 px-3 py-2 text-sm text-ink-700">
          {branch.ordering_paused
            ? branch.ordering_paused_reason ?? t('orderingPaused')
            : closedNow
              ? t('closedForOrders')
              : t('orderingUnavailableTable')}
        </p>
      )}

      {sessionError && (
        <p className="mx-5 mt-4 rounded-lg bg-err-tint px-3 py-2 text-sm text-err ring-1 ring-err-soft">
          {sessionError}
        </p>
      )}

      {/* Only the failure cases say anything about location (module 4). */}
      {geo.status === 'denied' && (
        <div className="mx-5 mt-4 rounded-lg bg-warn-tint px-3 py-2 text-sm text-warn ring-1 ring-warn-soft">
          <p className="font-medium">{t('locationNeeded')}</p>
          <p className="mt-1">{t('locationDeniedBody')}</p>
        </div>
      )}
      {geo.status === 'outside' && (
        <p className="mx-5 mt-4 rounded-lg bg-err-tint px-3 py-2 text-sm text-err ring-1 ring-err-soft">
          {f('outsideByDistance', {
            distance: geo.metres >= 1000 ? `${(geo.metres / 1000).toFixed(1)} km` : `${geo.metres} m`,
          })}
        </p>
      )}

      {confirmation && (
        <div
          role="status"
          className="mx-5 mt-4 rounded-lg bg-ok-tint px-3 py-2 text-sm text-ok ring-1 ring-ok-soft"
        >
          <div className="flex items-start justify-between gap-3">
            <p className="font-medium">
              {f(
                confirmation.duplicate ? 'orderAlreadyPlaced' : 'orderWithKitchen',
                { n: confirmation.order_number },
              )}
            </p>
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => setConfirmation(null)}
              className="-mr-1 shrink-0 px-1 text-ok"
            >
              ×
            </button>
          </div>
          {!confirmation.duplicate && confirmation.promised_minutes != null && (
            <p className="mt-0.5 text-ok">
              About {confirmation.promised_minutes} minutes. You can keep adding to your table.
            </p>
          )}
        </div>
      )}

      {tab === 'orders' && (
        <>
      <div id="your-orders">
        <OrderTracker orders={orders} clock={trackingClock} timezone={branch.timezone} tableLabel={preview?.table_label ?? table.label} />
      </div>

      {preview && preview.total_items > 0 && (
        <BillPanel
          preview={preview}
          requesting={requestingBill}
          error={billError}
          onRequestBill={() => void submitBillRequest()}
        >
          <PaymentPanel
            payments={payments}
            balancePaise={preview.invoice_balance_paise ?? 0}
            busy={payBusy}
            error={payError}
            onPayUpi={payByUpi}
            onClaim={claimPayment}
            onPayCash={payByCash}
          />
        </BillPanel>
      )}

      {!orders.length && (!preview || preview.total_items === 0) && (
        <p className="px-5 py-10 text-center text-sm text-ink-500">{t('nothingOrderedYet')}</p>
      )}
        </>
      )}

      {tab === 'menu' && (
        <>
      <div className="sticky top-0 z-10 mt-5 border-b border-ink-200 bg-ink-50/95 px-5 py-3 backdrop-blur">
        <div className="flex gap-2">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('searchMenu')}
            className="min-w-0 flex-1 rounded-lg border border-ink-300 surface px-3 py-2 text-sm outline-none focus:border-ink-500"
          />
          <button
            type="button"
            onClick={() => setVegOnly((v) => !v)}
            aria-pressed={vegOnly}
            className={`pressable flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold uppercase tracking-wide ring-1 transition ${
              vegOnly ? 'bg-ok text-ink-50 ring-ok' : 'surface text-ink-700 ring-ink-300'
            }`}
          >
            {/* The mark stays green on the green pressed state too: it is a
                food-safety symbol with a fixed colour, not decoration that
                should inverse with the button. White on green would read as
                a different symbol. */}
            <DietMark nonVeg={false} className={vegOnly ? 'bg-white' : ''} />
            {/* uppercase is a CSS transform, so it does what it should in
                English and is correctly a no-op in Telugu and Hindi, which
                have no letter case. */}
            {t('vegOnly')}
          </button>
        </div>

        {/* The category strip, as the prototype has it: one row of chips
            that scrolls sideways rather than a list of sections to scroll
            past. It sits inside the bar that is already sticky, so the way
            to change section stays on screen while the dishes move under
            it. Three chips cut across the categories before the categories
            themselves — the strip is how a guest asks "what is good here?"
            as much as "where are the breads?". */}
        <div
          role="tablist"
          aria-label={t('menuSections')}
          className="-mx-5 mt-3 flex gap-2 overflow-x-auto px-5 pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {sections.map((chip) => {
            const on = section === chip.key;
            return (
              <button
                key={chip.key}
                type="button"
                role="tab"
                aria-selected={on}
                onClick={() => setSection(chip.key)}
                className={`pressable shrink-0 rounded-full px-4 py-2 text-sm font-semibold ring-1 transition ${
                  on ? 'ring-transparent' : 'surface text-ink-700 ring-ink-300'
                }`}
                style={on ? { background: 'var(--action)', color: 'var(--on-action)' } : undefined}
              >
                {chip.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="px-5">
        {categories.map((category) => {
          const rows = itemsByCategory.get(category.id)?.filter(inSection);
          if (!rows?.length) return null;
          // The prototype's rule: the category headings are there to break
          // up the whole menu, so they appear only when the whole menu is
          // what is being shown. Once a chip is pressed, the chip is the
          // heading, and repeating it over the one group below it would be
          // saying the same thing twice.
          const heading = section === 'all';
          return (
            <section key={category.id} className={heading ? 'mt-6' : 'mt-3'}>
              {heading && (
                <>
                  <div className="flex items-baseline gap-2">
                    <h2 className="text-[17px] font-semibold text-ink-900">{own(category.name, category.name_translations)}</h2>
                    {category.is_paused && <Pill tone="neutral">{t('unavailable')}</Pill>}
                  </div>
                  {category.description && <p className="text-xs text-ink-500">{category.description}</p>}
                </>
              )}
              {/* A paused category still has to say so when its own chip is
                  the one open, or a guest reads a section that cannot be
                  ordered from with nothing telling them why. */}
              {!heading && category.is_paused && (
                <Pill tone="neutral">{t('unavailable')}</Pill>
              )}

              <ul className="mt-3 space-y-3">
                {rows.map((item) => {
                  // Across every portion of it: two sizes of the same
                  // biryani is still "3 biryani" to the person who ordered.
                  const qty = Object.entries(cart).reduce(
                    (n, [key, q]) => (readKey(key).itemId === item.id ? n + q : n),
                    0,
                  );
                  const choices = item.menu_item_variants.filter((v) => v.is_available);
                  // A dish sold two ways cannot be added without asking
                  // which, so for those the button opens the dish instead
                  // of guessing. One way, or none, adds as it always did.
                  const needsChoice = choices.length > 1;
                  const available = item.is_available && !category.is_paused && !orderingBlocked;
                  return (
                    <li
                      key={item.id}
                      // .dish in the reference: 14px between photo and
                      // words, a 16px corner and a soft shadow. Ours had
                      // 12, 12 and none — small differences that read, on a
                      // list of a dozen dishes, as a tighter and flatter
                      // card than the one the owner approved.
                      className={`flex gap-[14px] rounded-2xl border surface p-3 shadow-[0_2px_10px_#29252410] ${
                        available ? 'border-ink-200' : 'border-ink-200 opacity-60'
                      }`}
                    >
                      <ItemPhoto item={item} />

                      {/* The whole row opens the dish. The buttons inside
                          it stop the event, so Add still only adds. */}
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => setDetail(item)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setDetail(item); }
                        }}
                        className="min-w-0 flex-1 cursor-pointer text-left"
                      >
                        {/* wrap, not truncate: the photo takes 100px of a
                            375px phone, and "Paneer Tikka" next to a
                            Bestseller pill does not fit on one line. A dish
                            a guest cannot read the name of is worse than a
                            dish shown without a pill. */}
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                          <DietMark
                            nonVeg={item.diet === 'non_veg'}
                            label={item.diet === 'non_veg' ? t('nonVegetarian') : t('vegetarian')}
                          />
                          <h3 className="text-[16px]/[1.3] font-semibold text-ink-900">{own(item.name, item.name_translations)}</h3>
                          {item.is_bestseller && <Pill tone="badge">{t('bestseller')}</Pill>}
                        </div>
                        {item.short_description && (
                          <p className="mt-0.5 line-clamp-2 text-xs text-ink-500">{own(item.short_description, item.description_translations)}</p>
                        )}
                        {/* .price in the reference: 18px at 600, with the
                            struck-through original beside it at 12px/400.
                            Ours was 14px, which left the one number a guest
                            is actually deciding on smaller than the dish's
                            own description. */}
                        <p className="mt-1.5 text-[18px] font-semibold tabular whitespace-nowrap text-ink-900">
                          {formatPaise(priceOf(item))}
                          {item.compare_at_paise && (
                            <span className="ml-1 text-xs font-normal text-ink-400 line-through">
                              {formatPaise(item.compare_at_paise)}
                            </span>
                          )}
                        </p>
                        {!item.is_available && <p className="mt-1 text-xs text-ink-500">{t('soldOut')}</p>}
                      </div>

                      {available &&
                        (qty === 0 ? (
                          <button
                            type="button"
                            onClick={() => {
                              if (needsChoice) { setDetail(item); return; }
                              const key = cartKey(item.id, null);
                              setCart((c) => ({ ...c, [key]: 1 }));
                            }}
                            className="pressable h-fit shrink-0 self-center rounded-lg px-3 py-1.5 text-sm font-semibold"
                            style={{ background: 'var(--action)', color: 'var(--on-action)' }}
                          >
                            {t('add')}
                          </button>
                        ) : needsChoice ? (
                          /* Several portions of this dish may be in the
                             cart at once, and a single pair of arrows on
                             the row cannot say which one it would change.
                             The count, and a tap back into the dish. */
                          <button
                            type="button"
                            onClick={() => setDetail(item)}
                            className="pressable h-fit shrink-0 self-center rounded-lg px-3 text-sm font-semibold ring-1 ring-ink-300"
                          >
                            {qty} ·&nbsp;{t('add')}
                          </button>
                        ) : (
                          <div className="flex h-fit shrink-0 items-center gap-2 self-center rounded-lg ring-1 ring-ink-300">
                            <button
                              type="button"
                              aria-label={`${t('oneFewer')} ${own(item.name, item.name_translations)}`}
                              onClick={() =>
                                setCart((c) => {
                                  const key = cartKey(item.id, null);
                                  const next = { ...c };
                                  if ((next[key] ?? 0) <= 1) delete next[key];
                                  else next[key] = next[key]! - 1;
                                  return next;
                                })
                              }
                              className="px-2.5 py-1.5 text-sm font-semibold text-ink-700"
                            >
                              −
                            </button>
                            <span className="min-w-4 text-center text-sm font-semibold tabular">{qty}</span>
                            <button
                              type="button"
                              aria-label={`${t('oneMore')} ${own(item.name, item.name_translations)}`}
                              onClick={() =>
                                setCart((c) => {
                                  const key = cartKey(item.id, null);
                                  return { ...c, [key]: (c[key] ?? 0) + 1 };
                                })
                              }
                              className="px-2.5 py-1.5 text-sm font-semibold text-ink-700"
                            >
                              +
                            </button>
                          </div>
                        ))}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}

        {!visibleItems.length && (
          <p className="mt-10 text-center text-sm text-ink-500">{t('nothingMatches')}</p>
        )}
      </div>
        </>
      )}

      {cartCount > 0 && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-ink-200 surface px-5 py-3 shadow-lg">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-xs text-ink-500">
                {cartCount} {cartCount === 1 ? t('item') : t('items')}
                {` · ${branch.prices_include_tax ? t('taxesIncluded') : t('taxesExtra')}`}
              </p>
              <p className="text-base font-semibold tabular text-ink-900">{formatPaise(cartTotal)}</p>
            </div>
            <button
              type="button"
              disabled={!client || orderingBlocked}
              onClick={() => {
                setOrderError(null);
                setReviewing(true);
              }}
              className="shrink-0 rounded-lg px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-60"
              style={{ background: 'var(--action)' }}
            >
              {client ? t('reviewOrder') : t('connecting')}
            </button>
          </div>
        </div>
      )}

      {/*
        * The call-waiter button sits above the cart bar and stays reachable
        * whatever else is on screen: asking for water is not a step in the
        * ordering flow, and a guest should never have to empty their cart to
        * get to it.
        */}
      {client && requestTypes.length > 0 && !reviewing && !servicing && (
        <button
          type="button"
          onClick={() => {
            setServiceError(null);
            setServicing(true);
          }}
          // Same colour as Add: this is the other thing a guest reaches for,
          // and on a dark page an outlined button floating over the menu was
          // the quietest element on screen rather than one of the two loudest.
          //
          // White label, asked for directly, rather than the computed one.
          // On #EC5A45 white measures 3.43: under the 4.5 WCAG AA wants for
          // text this size, over the 3.0 it accepts for large or bold text,
          // which this is close to at 14px semibold. Worth knowing rather
          // than worth overriding.
          className={`pressable fixed right-4 z-20 rounded-full px-4 py-3 text-sm font-semibold text-white shadow-lg ${
            cartCount > 0 ? 'bottom-24' : 'bottom-6'
          }`}
          style={{ background: 'var(--action)' }}
        >
          {openRequests.length > 0 ? `${t('askedFor')} ${openRequests.length}` : t('callWaiter')}
        </button>
      )}

      {servicing && (
        <ServiceSheet
          types={requestTypes}
          open={openRequests}
          busyTypeId={busyTypeId}
          error={serviceError}
          onClose={() => setServicing(false)}
          onRequest={(type, note) => void submitServiceRequest(type, note)}
        />
      )}

      {detail && (
        <DishSheet
          name={own(detail.name, detail.name_translations)}
          description={
            detail.short_description
              ? own(detail.short_description, detail.description_translations)
              : null
          }
          imageUrl={photoFor(detail)}
          nonVeg={detail.diet === 'non_veg'}
          bestseller={detail.is_bestseller}
          recommended={detail.is_recommended}
          basePaise={priceOf(detail)}
          compareAtPaise={detail.compare_at_paise}
          variants={detail.menu_item_variants}
          onClose={() => setDetail(null)}
          onAdd={(variantId, quantity) => {
            const key = cartKey(detail.id, variantId);
            setCart((c) => ({ ...c, [key]: (c[key] ?? 0) + quantity }));
            setDetail(null);
          }}
        />
      )}

      {reviewing && (
        <ReviewSheet
          suggestions={suggestions}
          inCart={cart}
          onAddSuggestion={(id) => {
                setCart((c) => {
                  const key = cartKey(id, null);
                  return { ...c, [key]: (c[key] ?? 0) + 1 };
                });
              }}
          lines={reviewLines}
          totalPaise={cartTotal}
          pricesIncludeTax={branch.prices_include_tax}
          tableLabel={table.label}
          notice={locationNotice}
          error={orderError}
          submitting={submitting || geo.status === 'locating'}
          onClose={() => setReviewing(false)}
          onPlace={(instructions) => void submitOrder(instructions)}
        />
      )}
    </div>
  );
}

/**
 * The photo on a menu row.
 *
 * A restaurant's own picture of its own dish is always the right one, so
 * image_url wins. The shared library (0046) is the fallback, and the point
 * of it is that a restaurant which has photographed nothing still gets a
 * menu worth looking at on its first day rather than a column of grey
 * squares.
 *
 * Nothing at all is better than something wrong: a dish with no photo gets
 * no box, not a placeholder. The research behind the themes is blunt about
 * this — a bad or generic photograph sells worse than none, because it
 * makes the kitchen look careless. The same reasoning is why a broken URL
 * removes the element rather than leaving the browser's torn-image icon.
 *
 * loading="lazy" and the fixed box matter more here than anywhere else in
 * the app: this list is long, it is the first thing a guest sees after
 * scanning, and it is loading over a restaurant's wifi. Width and height
 * are set so the row does not jump as each picture arrives.
 */
/**
 * One place that decides which picture a dish has, so the menu row and the
 * cart line can never disagree about it.
 */
function photoFor(item: Item): string | null {
  const library = Array.isArray(item.dish_images) ? item.dish_images[0] : item.dish_images;
  return item.image_url ?? library?.image_url ?? null;
}

function ItemPhoto({ item }: { item: Item }) {
  const [broken, setBroken] = useState(false);
  const src = photoFor(item);
  if (!src || broken) return null;

  return (
    <img
      src={src}
      alt=""
      width={100}
      height={100}
      loading="lazy"
      decoding="async"
      onError={() => setBroken(true)}
      // 100x100 at a 14px corner, as the reference draws it. At 64 the
      // photograph was a thumbnail beside the text; at 100 it is what a
      // guest looks at first, which is the whole reason the dish images
      // are in the database.
      className="size-[100px] shrink-0 rounded-[14px] object-cover ring-1 ring-ink-200
                 transition-opacity duration-300"
    />
  );
}
