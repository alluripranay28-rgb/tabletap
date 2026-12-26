'use client';

import { useEffect, useRef, type ReactNode } from 'react';

// All reveals share one viewport observer with the same options. A long
// marketing page no longer creates one observer per card.
let viewportObserver: IntersectionObserver | undefined;
function observerForViewport() {
  return viewportObserver ??= new IntersectionObserver((entries, observer) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add('revealed');
      observer.unobserve(entry.target);
    }
  }, { rootMargin: '0px 0px -10% 0px', threshold: 0.05 });
}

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

    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ||
        typeof IntersectionObserver === 'undefined') {
      el.classList.add('revealed');
      return;
    }

    const observer = observerForViewport();
    observer.observe(el);
    return () => observer.unobserve(el);
  }, [enabled]);

  if (!enabled) return <>{children}</>;

  return (
    <div ref={ref} className="reveal" style={delay ? { transitionDelay: `${delay}ms` } : undefined}>
      {children}
    </div>
  );
}
