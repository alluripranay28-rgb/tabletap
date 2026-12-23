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
 * ON COLOUR AND ORDER VALUE, HONESTLY
 *
 * There is a large popular literature claiming specific colours cause
 * specific buying behaviour — red makes people hungry, orange makes them
 * impulsive. The actual research is much weaker than the claims: effects are
 * small, inconsistent between studies, and heavily confounded by brand
 * familiarity and context. Anyone promising a conversion lift from a hex
 * code is selling something.
 *
 * What does hold up, and is what these themes are actually built on:
 *
 *   - Contrast drives action. A primary button that clearly stands out from
 *     everything around it is pressed more often than one that blends in.
 *     This is a legibility and attention effect, not a colour-meaning one,
 *     and it is the single biggest lever here.
 *   - Photographs of food sell food. This matters far more than the palette
 *     around them, which is why every theme leaves the image area neutral
 *     and never tints it.
 *   - Price presentation affects spend more than hue: no currency clutter,
 *     no decimal padding on round numbers, and the price never competing
 *     with the add button for attention.
 *   - Legibility under bad conditions. A guest reads this on a phone, at
 *     arm's length, in a dim dining room or in direct sun, often with a
 *     cracked screen. Every pairing below clears WCAG AA for body text.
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
