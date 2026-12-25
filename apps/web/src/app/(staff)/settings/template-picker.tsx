'use client';

import { posterSvg } from '@/lib/qr-poster';

export type TemplateChoice = { key: string; name: string; description: string | null };

/**
 * The designs, each drawn as the thing it actually makes.
 *
 * This was a dropdown of five names. Choosing one saved immediately and
 * marked the sticker for reprinting, so the only way to find out what
 * "Tent card" looked like was to pick it — and picking it was the costly
 * move. Names are not what anybody is choosing between here; the frame is.
 *
 * Every tile is the real generator with this table's real code in it, not
 * a drawing of one, so what is on screen is what comes out of the printer.
 *
 * Client-only, like poster-preview.tsx: the address the code carries is the
 * origin this app is served from, and only the browser knows it.
 */
export default function TemplatePicker({
  templates, chosen, code, tableLabel, restaurantName, primary, accent, caption,
  disabled, onChoose,
}: {
  templates: TemplateChoice[];
  chosen: string;
  code: string;
  tableLabel: string;
  restaurantName: string;
  primary: string;
  accent: string;
  caption: string | null;
  disabled: boolean;
  onChoose: (key: string) => void;
}) {
  return (
    <div>
      <span className="text-sm text-ink-600">Design</span>
      <div className="mt-1.5 grid grid-cols-3 gap-2">
        {templates.map((t) => {
          const on = t.key === chosen;
          const svg = posterSvg({
            url: `${window.location.origin}/t/${code}`,
            tableLabel, restaurantName, primary, accent, caption, template: t.key,
          });
          return (
            <button
              key={t.key}
              type="button"
              aria-pressed={on}
              title={t.description ?? t.name}
              disabled={disabled || on}
              onClick={() => onChoose(t.key)}
              className={`pressable overflow-hidden rounded-lg border-2 text-left transition disabled:cursor-default ${
                on ? 'border-ink-900' : 'border-ink-200 hover:border-ink-400'
              } ${disabled && !on ? 'opacity-50' : ''}`}
            >
              {/* The generator sets its own width and height in pixels; the
                  viewBox is what lets it be shown small. A fixed box with the
                  poster centred in it keeps a tall standee and a square
                  sticker the same size on screen, so the row reads as a row
                  of choices rather than one big one and four little ones. */}
              <span className="flex h-20 items-center justify-center bg-ink-50 p-1
                               [&_svg]:h-full [&_svg]:w-auto [&_svg]:max-w-full"
                    dangerouslySetInnerHTML={{ __html: svg }} />
              <span className={`block truncate px-1.5 py-1 text-[11px] ${
                on ? 'bg-ink-900 font-medium text-ink-50' : 'text-ink-600'}`}>
                {t.name}
              </span>
            </button>
          );
        })}
      </div>
      <p className="mt-1.5 text-xs text-ink-500">
        {templates.find((t) => t.key === chosen)?.description}
      </p>
    </div>
  );
}
