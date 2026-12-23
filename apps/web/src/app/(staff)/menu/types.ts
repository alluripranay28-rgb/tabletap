export type Category = {
  id: string;
  name: string;
  description: string | null;
  sort_order: number;
  is_active: boolean;
  is_paused: boolean;
  paused_reason: string | null;
};

export type Item = {
  id: string;
  category_id: string;
  name: string;
  short_description: string | null;
  /** The restaurant's own translations (0052). Never machine generated. */
  name_translations: Record<string, string> | null;
  description_translations: Record<string, string> | null;
  base_price_paise: number;
  tax_rate_bp: number | null;
  diet: 'veg' | 'non_veg' | 'egg' | 'vegan' | 'jain';
  spice_level: number | null;
  prep_minutes: number;
  is_active: boolean;
  is_available: boolean;
  unavailable_reason: string | null;
  unavailable_until: string | null;
  is_recommended: boolean;
  is_bestseller: boolean;
  sort_order: number;
};

export type Variant = {
  id: string;
  item_id: string;
  name: string;
  price_paise: number;
  is_default: boolean;
  is_available: boolean;
  sort_order: number;
};

export const DIETS: { value: Item['diet']; label: string }[] = [
  { value: 'veg', label: 'Veg' },
  { value: 'non_veg', label: 'Non-veg' },
  { value: 'egg', label: 'Egg' },
  { value: 'vegan', label: 'Vegan' },
  { value: 'jain', label: 'Jain' },
];
