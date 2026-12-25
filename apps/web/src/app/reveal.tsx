'use client';

import { useEffect, useRef, type ReactNode } from 'react';

/**
 * Brings a section in as it reaches the screen.
 *
 * Two things decide whether it moves at all. The owner's own switch, in
 * Website → Animations, and the visitor's: some people get motion sickness
 * from a page that slides about, and they set that in their device rather
 * than in anybody's website. Where either says no, this renders the
 * children and nothing else — not a faster animation, none.
 *
 * It adds a class rather than setting state. A page of a dozen sections
 * would otherwise re-render the lot each time one of them crossed the fold,
 * and nothing about the markup actually changes: only how it is painted.
 *
 * The starting style lives on the element from the first paint, so a
 * section is already hidden before the observer sees it. Without a browser
 * that runs scripts nothing hides it either — the content is simply there,
 * which is the right failure.
 */
export function Reveal({
  children, delay = 0, enabled = true,
}: { children: ReactNode; delay?: number; enabled?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!enabled) return;
    const el = ref.current;
    if (!el) return;

    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      el.classList.add('revealed');
      return;
    }

    // Already past it on load — a deep link to #pricing lands below several
    // sections that will never cross the fold on the way down.
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          (entry.target as HTMLElement).classList.add('revealed');
          observer.unobserve(entry.target);
        }
      },
      { rootMargin: '0px 0px -10% 0px', threshold: 0.05 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [enabled]);

  if (!enabled) return <>{children}</>;

  return (
    <div ref={ref} className="reveal" style={delay ? { transitionDelay: `${delay}ms` } : undefined}>
      {children}
    </div>
  );
}
