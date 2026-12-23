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
 *
 * ON TELLING THEM APART. The first version of these three had classic at
 * #faf8f5 and cafe at #faf9f7. Those are the same off-white. An owner
 * switching between them in Settings saw the preview card not move, which
 * made the choice look broken and, worse, made it meaningless: a register
 * nobody can perceive is not a register. The page backgrounds are now
 * separated on purpose — warm ivory, bright warm yellow, cool sage — so
 * the three are distinguishable at a glance on a phone.
 *
 * "Distinguishable" is measured, not eyeballed. Contrast ratio is the wrong
 * tool for it: it compares luminance, so two colours of different hue and
 * equal lightness score about 1.0 and look nothing alike. These were
 * separated on CIELAB dE76 instead, where ~1 is invisible and over 5 reads
 * as a different colour. The pair that started this — #faf8f5 and #faf9f7 —
 * measures 0.7, which is why switching between them moved nothing on screen.
 * The three now sit at 11.1, 8.4 and 6.4 apart.
 *
 * Every text pairing was then re-checked against WCAG AA; the worst anywhere
 * is 4.78. Nothing here trades legibility for distinctiveness, because point
 * 2 above outranks all of this, and an earlier attempt at these values put
 * cafe's muted text at 4.40 and had to be darkened.
 */


/* --------------------------------------------------------------------------
 * Making a restaurant's own colour survive a theme it was not chosen for.
 *
 * brand_primary is picked once, by an owner looking at a light preview. A
 * dark theme then puts that colour on a near-black card, and a deep colour
 * like #7c2d12 disappears into it — the button is still there, the label on
 * it is unreadable, and nothing in the system noticed.
 *
 * Rather than ban dark brand colours or ignore the owner's choice, these
 * keep the hue and move only the lightness until the pairing is legible.
 * The colour still reads as the restaurant's; it is simply the version of
 * it that works on this background.
 * -------------------------------------------------------------------------- */

function toRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
}

function luminance(hex: string): number {
  const [r, g, b] = toRgb(hex).map((v) => {
    const x = v / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two opaque colours. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

function toHsl(hex: string): [number, number, number] {
  const [r, g, b] = toRgb(hex).map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const sat = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
  else if (max === g) h = ((b - r) / d + 2) / 6;
  else h = ((r - g) / d + 4) / 6;
  return [h, sat, l];
}

function fromHsl(h: number, s: number, l: number): string {
  const f = (n: number) => {
    const k = (n + h * 12) % 12;
    const a = s * Math.min(l, 1 - l);
    const v = l - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1)));
    return Math.round(v * 255).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

/**
 * The nearest version of `colour`, by lightness only, that reaches `min`
 * contrast against `against`. Hue and saturation are untouched, so a rust
 * stays rust. Falls back to plain white or black if even the extremes of
 * that hue cannot reach the target.
 */
export function readableOn(colour: string, against: string, min = 4.5): string {
  if (contrast(colour, against) >= min) return colour;
  const [h, sat, l0] = toHsl(colour);
  // Move towards whichever end of the scale is further from the background.
  const up = luminance(against) < 0.5;
  for (let step = 1; step <= 100; step++) {
    const l = up ? Math.min(1, l0 + step / 100) : Math.max(0, l0 - step / 100);
    const next = fromHsl(h, sat, l);
    if (contrast(next, against) >= min) return next;
    if (l === 0 || l === 1) break;
  }
  return up ? '#ffffff' : '#000000';
}

/** Black or white, whichever is legible on `fill`. */
export function labelOn(fill: string): string {
  return contrast('#ffffff', fill) >= contrast('#111111', fill) ? '#ffffff' : '#111111';
}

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
    // The only dark theme of the three, taken from a reference the owner
    // supplied: a near-black green-charcoal page, cards lifted off it rather
    // than outlined, coral for anything you press, amber for a badge.
    //
    // The button label is near-black, not white, and that is not a stylistic
    // choice. White on this coral measures 3.24 against WCAG AA's 4.5 — it
    // is the one pairing on a dark screen people get wrong, because white on
    // a mid-bright fill looks fine to a designer on a good monitor and
    // disappears on a phone held at arm's length in a dim room. Near-black
    // measures 5.85.
    //
    // A dark page also changes what a shadow is for: there is nothing for a
    // card to cast a shadow onto, so separation comes from `surface` sitting
    // a step above `bg`.
    tokens: {
      // bg, action and accent are the owner's own values, used as given.
      // surface sits a step ABOVE bg, not below: on a dark page a card has
      // nothing to cast a shadow onto, so it separates by being lighter.
      // The given bg is lighter than a typical dark page, so the card was
      // moved up to keep that separation rather than moving their value.
      bg: '#18221f', surface: '#212e29', text: '#f5f8f6', muted: '#a3aea8',
      border: '#2f3e38', action: '#ec5a45', onAction: '#111111', accent: '#e3a13c',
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
      bg: '#e6eee8', surface: '#ffffff', text: '#232a24', muted: '#5d6a5f',
      border: '#cfddd3', action: '#4a6350', onAction: '#ffffff', accent: '#84a98c',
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
  // The owner's colour wins where they set one — but it has to survive the
  // theme. `action` is the fill, lifted only if it would be invisible
  // against the card it sits on (WCAG asks 3:1 of a UI component, not 4.5);
  // `on-action` is the label, chosen for whatever that fill ended up being,
  // which is why a dark brand gets white text and a bright one gets black;
  // `action-text` is the same hue made legible as TEXT on the card, for
  // headings, prices and anything else that is read rather than pressed.
  const rawAction = brand?.primary || t.action;
  const action = readableOn(rawAction, t.surface, 3);
  const rawAccent = brand?.accent || t.accent;
  return {
    '--bg': t.bg,
    '--surface': t.surface,
    '--text': t.text,
    '--muted': t.muted,
    '--border': t.border,
    '--action': action,
    '--on-action': labelOn(action),
    '--action-text': readableOn(rawAction, t.surface, 4.5),
    '--accent': readableOn(rawAccent, t.surface, 3),
    '--accent-text': readableOn(rawAccent, t.surface, 4.5),
    '--on-accent': labelOn(readableOn(rawAccent, t.surface, 3)),
    '--heading-font': t.headingFont,
    '--body-font': t.bodyFont,
    '--radius': `${t.radius}px`,
  };
}
