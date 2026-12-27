'use client';

import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';

/**
 * The one overlay this app gets, taken from the reference's .modal/.sheet.
 *
 * Before this there were eight hand-rolled ones — the cashier's board, the
 * manager's table actions and bill panel, two in the waiter's POS, the
 * guest's review and service sheets, and the duty toggle. They had three
 * different scrim darknesses, four different widths and their own corner
 * radius each, and every one of them was centred on the screen, including
 * on the phone the guest is holding, where the reference puts the sheet on
 * the bottom edge within thumb's reach.
 *
 * None of them closed on Escape and none of them stopped the page behind
 * from scrolling, which on a phone is the bug where you drag the sheet and
 * the menu moves underneath it.
 */
export function Sheet({
  title,
  onClose,
  error,
  action,
  aside,
  closeLabel = 'Close',
  labelledBy,
  children,
}: {
  title: string;
  onClose: () => void;
  /** The reference keeps one error line inside the sheet, under the body. */
  error?: string | null;
  /** The primary button. Last child, 52px tall — the reference's .sheet>button.p. */
  action?: React.ReactNode;
  /** Anything that sits beside the title, such as a bill's status chip. */
  aside?: React.ReactNode;
  /** The reference says Close; a sheet you came into from a list says Back. */
  closeLabel?: string;
  labelledBy?: string;
  children: React.ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);

    // Hold the page still underneath. Kept and restored rather than set to
    // '', so a sheet opened from inside another screen that had already
    // locked scrolling does not hand back the wrong value on close.
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    // Move the focus in, so the next Tab lands inside the sheet and a
    // screen reader starts reading the dialog rather than the page behind.
    panel.current?.focus();

    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [onClose]);

  /* Rendered into <body>, not where it is written.
   *
   * `position: fixed` is relative to the viewport only while no ancestor
   * establishes a containing block — and `transform`, `filter`,
   * `backdrop-filter` and `contain` all do. The staff header has
   * backdrop-blur on it, so the account card opened from there laid itself
   * out inside the header: a strip the height of the header with its scrim
   * clipped to that box and its body squeezed to nothing. Every sheet
   * opened from <main> was fine, which is exactly why this kind of bug
   * waits for the one caller that is not.
   *
   * A portal settles it for all of them, and no caller has to know what
   * its ancestors do with filters.
   */
  const sheet = (
    <div
      // .modal — #0009 is black at 60%, which is the reference's, not the
      // 30/40/50% the eight of these had been using. Bottom-aligned until
      // 600px, centred above it: the reference's own breakpoint, which is
      // neither of Tailwind's, so it is written out.
      className="animate-fade fixed inset-0 z-40 flex items-end justify-center bg-black/60 px-3 pt-[calc(12px+env(safe-area-inset-top,0px))] pb-[calc(12px+env(safe-area-inset-bottom,0px))] min-[600px]:items-center"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={labelledBy ? undefined : title}
        aria-labelledby={labelledBy}
        tabIndex={-1}
        className="staff-adaptive-sheet animate-sheet surface grid max-h-full w-[min(520px,100%)] gap-2.5 overflow-auto rounded-[20px] p-4 outline-none"
      >
        <div className="staff-sheet-header flex items-center justify-between gap-3">
          <h2 className="min-w-0 text-[19px] font-bold text-ink-900">{title}</h2>
          <div className="flex shrink-0 items-center gap-2">
            {aside}
            <button
              type="button"
              onClick={onClose}
              className="btn-s rounded-lg border border-ink-300 px-3 text-xs text-ink-600"
            >
              {closeLabel}
            </button>
          </div>
        </div>

        {children}

        {error ? <p className="text-sm font-medium text-err">{error}</p> : null}

        {/* .sheet>button.p — the one thing the sheet is for, 52px tall and
            last, so on a phone it sits closest to the thumb. */}
        {action ? <div className="[&>button]:min-h-[52px] [&>button]:w-full [&>button]:text-[16px]">{action}</div> : null}
      </div>
    </div>
  );

  return typeof document === 'undefined' ? sheet : createPortal(sheet, document.body);
}
