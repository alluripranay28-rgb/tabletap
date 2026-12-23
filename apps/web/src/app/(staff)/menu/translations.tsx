'use client';

import { useState } from 'react';

/**
 * The restaurant's own words, in the languages its guests read.
 *
 * Collapsed by default. Most owners will never open it, and the ones who
 * do are doing a deliberate pass over their whole menu rather than
 * noticing it halfway through changing a price.
 *
 * NOT machine translated, and the panel says so. A dish name is the one
 * string on this screen where a confident wrong answer does real harm:
 * "egg" and "eggless" are one word apart, and a guest with an allergy is
 * reading it to decide what is safe to eat. The restaurant knows its own
 * food; a translation API does not.
 *
 * Blank means fall back to the original, which is why there is no "save
 * all" — clearing a box is a meaningful edit (take the translation down)
 * and has to be as easy as typing one.
 */

const LANGUAGES: { code: string; label: string; placeholder: string }[] = [
  { code: 'te', label: 'తెలుగు', placeholder: 'పన్నీర్ టిక్కా' },
  { code: 'hi', label: 'हिन्दी', placeholder: 'पनीर टिक्का' },
];

type Translations = Record<string, string> | null;

export function TranslationFields({
  name,
  description,
  nameTranslations,
  descriptionTranslations,
  busy,
  onPatch,
}: {
  name: string;
  description: string | null;
  nameTranslations: Translations;
  descriptionTranslations: Translations;
  busy: boolean;
  onPatch: (patch: {
    name_translations?: Record<string, string>;
    description_translations?: Record<string, string>;
  }) => void;
}) {
  const [open, setOpen] = useState(false);

  const filled = LANGUAGES.filter((l) => (nameTranslations ?? {})[l.code]?.trim()).length;

  function patch(
    field: 'name_translations' | 'description_translations',
    current: Translations,
    code: string,
    value: string,
  ) {
    const next = { ...(current ?? {}) };
    const trimmed = value.trim();
    // An empty box is not an empty string in the database: it is the
    // absence of a translation, which is what makes the original show.
    if (trimmed) next[code] = trimmed;
    else delete next[code];
    onPatch({ [field]: next });
  }

  return (
    <div className="rounded-md border border-neutral-200">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between px-2 py-1.5 text-left"
      >
        <span className="text-xs font-medium text-neutral-500">
          Other languages
          {filled > 0 && (
            <span className="ml-1 text-neutral-400">
              · {filled} of {LANGUAGES.length}
            </span>
          )}
        </span>
        <span className="text-xs text-neutral-400">{open ? 'Hide' : 'Edit'}</span>
      </button>

      {open && (
        <div className="space-y-3 border-t border-neutral-200 p-2">
          <p className="text-xs text-neutral-500">
            Your words, not ours — nothing here is translated automatically. A guest reading in a
            language you leave blank sees the English. We do not guess at a dish name, because
            someone with an allergy is reading it to decide what is safe.
          </p>

          {LANGUAGES.map((l) => (
            <div key={l.code} className="space-y-1">
              <p className="text-xs font-medium text-neutral-600">{l.label}</p>

              <label className="block">
                <span className="sr-only">{`${l.label} name`}</span>
                <input
                  defaultValue={(nameTranslations ?? {})[l.code] ?? ''}
                  disabled={busy}
                  // Written when the box loses focus, not on every key: a
                  // menu edit is one round trip per field, not per letter.
                  onBlur={(e) => {
                    const was = (nameTranslations ?? {})[l.code] ?? '';
                    if (e.target.value.trim() !== was) {
                      patch('name_translations', nameTranslations, l.code, e.target.value);
                    }
                  }}
                  placeholder={l.placeholder}
                  className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm
                             disabled:opacity-50"
                />
              </label>

              {description !== null && (
                <label className="block">
                  <span className="sr-only">{`${l.label} description`}</span>
                  <textarea
                    defaultValue={(descriptionTranslations ?? {})[l.code] ?? ''}
                    disabled={busy}
                    rows={2}
                    onBlur={(e) => {
                      const was = (descriptionTranslations ?? {})[l.code] ?? '';
                      if (e.target.value.trim() !== was) {
                        patch(
                          'description_translations',
                          descriptionTranslations,
                          l.code,
                          e.target.value,
                        );
                      }
                    }}
                    placeholder={description}
                    className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm
                               disabled:opacity-50"
                  />
                </label>
              )}
            </div>
          ))}

          <p className="text-xs text-neutral-400">
            English: {name}
            {description ? ` — ${description}` : ''}
          </p>
        </div>
      )}
    </div>
  );
}
