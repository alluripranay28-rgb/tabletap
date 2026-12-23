/**
 * The three guest-menu themes.
 *
 * Three, not six. Six was built first and it was too many: a restaurant
 * owner picking an appearance is not shopping for a palette, they are
 * answering "what kind of place is this", and that question has about three
 * useful answers. More options there is a longer decision for a worse
 * outcome — most would pick the first one anyway, and the rest would be
 * dead code carrying a maintenance cost forever.
 *
 * ON COLOUR AND ORDER VALUE — WHAT THE EVIDENCE ACTUALLY SAYS
 *
 * This was researched rather than assumed, because the brief was to pick
 * colours that increase orders. The honest finding is that colour is the
 * wrong lever to pull.
 *
 * NOT SUPPORTED. The restaurant-industry claim that warm colours stimulate
 * appetite and blue suppresses it circulates widely on supplier and
 * catering sites and is rarely traced to a primary study. Vendor posts
 * quoting precise figures — "red +12%, blue -8%, from 50,000 menus" —
 * publish no method. The most-cited red-colour research measured emotional
 * association and task performance, not food choice. A 2025 study did find
 * blue *lighting* lowered appetite ratings, but that is a dining room's
 * lights, not a menu's palette, and it was small and exploratory.
 *
 * SUPPORTED, AND MUCH MORE STRONGLY. Three things move orders:
 *
 *   1. Photographs. Items shown with a photo are reported to sell
 *      substantially better than the same items as text — and, importantly,
 *      BAD photographs are reported to sell worse than none at all. That
 *      asymmetry is the argument for the shared, curated library in 0046
 *      over letting each owner upload a phone snap taken under a tube
 *      light, and it is worth more than every colour decision in this file.
 *   2. Contrast and legibility. Attention and information clarity have far
 *      better support than any colour-meaning rule. A guest reads this on a
 *      phone, at arm's length, in a dim dining room or direct sun, often
 *      through a cracked screen.
 *   3. Descriptive item names. Sensory descriptions outperform plain names;
 *      the famous Cornell figure comes from a lab later found to have
 *      committed research misconduct, but independent work on pictures plus
 *      descriptive naming points the same way.
 *
 * So these themes do not try to make anyone hungry with a hex code. They
 * make the photograph the loudest thing on the card, give the action button
 * the highest contrast on the screen, keep every text pairing above WCAG AA,
 * and otherwise differ only in register — what kind of place this is. That
 * is a claim that can be defended; a promised uplift would not be.
 *
 * The one place a real uplift is available is measurable rather than
 * decorative: suggest_upsell (0048) puts two relevant items in front of a
 * guest who has already decided to order. If order value is the goal, that
 * is where to look, and it can be A/B tested per restaurant because
 * upsell_enabled is a column.
 *
 * So the themes differ mainly in register — what kind of place this is —
 * and each keeps the same structural rules. That is a defensible claim; a
 * promised uplift would not be.
 */

export type ThemeKey = 'classic' | 'quick' | 'cafe';

export type Theme = {
  key: ThemeKey;
  label: string;
  /** What kind of restaurant this suits, shown in the owner's picker. */
  suits: string;
  tokens: {
    /** Page background. */
    bg: string;
    /** Card and sheet surface. */
    surface: string;
    /** Body text. */
    text: string;
    /** Secondary text: descriptions, captions. */
    muted: string;
    /** Hairlines and dividers. */
    border: string;
    /** The one colour that means "act": add, place order, pay. */
    action: string;
    /** Text on top of `action`. */
    onAction: string;
    /** Quiet accent for badges and section rules. Never used for buttons. */
    accent: string;
    /** Heading typeface stack. */
    headingFont: string;
    /** Body typeface stack. */
    bodyFont: string;
    /** Corner radius for cards, in px. */
    radius: number;
  };
};

const SANS = "ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
const SERIF = "ui-serif, Georgia, 'Times New Roman', serif";
const ROUNDED = "ui-rounded, 'SF Pro Rounded', ui-sans-serif, system-ui, sans-serif";

export const THEMES: Record<ThemeKey, Theme> = {
  classic: {
    key: 'classic',
    label: 'Classic dining',
    suits: 'Full-service restaurants, family dining',
    tokens: {
      bg: '#faf8f5', surface: '#ffffff', text: '#1c1917', muted: '#78716c',
      border: '#e7e5e4', action: '#9a3412', onAction: '#ffffff', accent: '#c2410c',
      headingFont: SERIF, bodyFont: SANS, radius: 12,
    },
  },
  quick: {
    key: 'quick',
    label: 'Quick service',
    suits: 'Fast food, counter service, takeaway',
    // The highest-contrast action colour of the six, and the largest radius:
    // a counter menu is read standing up, in a hurry, from further away.
    tokens: {
      bg: '#fffbeb', surface: '#ffffff', text: '#18181b', muted: '#71717a',
      border: '#fde68a', action: '#dc2626', onAction: '#ffffff', accent: '#f59e0b',
      headingFont: SANS, bodyFont: SANS, radius: 16,
    },
  },
  cafe: {
    key: 'cafe',
    label: 'Cafe',
    suits: 'Cafes, bakeries, breakfast places',
    tokens: {
      bg: '#faf9f7', surface: '#ffffff', text: '#292524', muted: '#79716b',
      border: '#e7e5e4', action: '#57534e', onAction: '#ffffff', accent: '#84a98c',
      headingFont: ROUNDED, bodyFont: ROUNDED, radius: 18,
    },
  },
};

export const THEME_LIST: Theme[] = Object.values(THEMES);

export function themeFor(key: string | null | undefined): Theme {
  return THEMES[(key ?? 'classic') as ThemeKey] ?? THEMES.classic;
}

/**
 * The theme as CSS custom properties, to be put on a wrapper element.
 *
 * A restaurant's own brand_primary and brand_accent override the theme's
 * action and accent when set, so a chain with a real brand book keeps its
 * colours and still gets the theme's typography and spacing. The override is
 * deliberately not applied to text or background: that is how a restaurant
 * ends up with grey-on-grey, and the guest cannot read the menu.
 */
export function themeVars(
  key: string | null | undefined,
  brand?: { primary?: string | null; accent?: string | null },
): Record<string, string> {
  const t = themeFor(key).tokens;
  return {
    '--bg': t.bg,
    '--surface': t.surface,
    '--text': t.text,
    '--muted': t.muted,
    '--border': t.border,
    '--action': brand?.primary || t.action,
    '--on-action': t.onAction,
    '--accent': brand?.accent || t.accent,
    '--heading-font': t.headingFont,
    '--body-font': t.bodyFont,
    '--radius': `${t.radius}px`,
  };
}
