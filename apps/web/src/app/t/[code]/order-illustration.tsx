'use client';

import { memo, useEffect, useRef, useState } from 'react';
import type { OrderStage } from '@/lib/order-tracking';
import styles from './order-tracker.module.css';

/** Original lightweight kitchen artwork. Transform/opacity animations only;
 * offscreen and hidden artwork is paused, with a static reduced-motion pose. */
export const OrderIllustration = memo(function OrderIllustration({ stage }: { stage: OrderStage }) {
  const element = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(false);
  useEffect(() => {
    let visible = false;
    const sync = () => setActive(visible && document.visibilityState === 'visible');
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(([entry]) => {
      visible = Boolean(entry?.isIntersecting);
      sync();
    });
    if (element.current && observer) observer.observe(element.current);
    else { visible = true; sync(); }
    document.addEventListener('visibilitychange', sync);
    return () => { observer?.disconnect(); document.removeEventListener('visibilitychange', sync); };
  }, []);

  return (
    <div ref={element} className={`${styles.art} ${active ? '' : styles.paused}`} aria-hidden="true">
      <svg viewBox="0 0 320 220" className="block size-full" xmlns="http://www.w3.org/2000/svg">
        <rect width="320" height="220" fill="var(--art-wall)" />
        <circle cx="136" cy="110" r="104" fill="var(--art-glow)" />
        {/* warm kitchen architecture, shelving, and a decorative tile band */}
        <path d="M10 148V78Q10 58 28 51Q28 33 49 26Q66 18 76 8Q86 18 103 26Q124 33 124 51Q142 58 142 78V148Z" fill="var(--art-wall)" stroke="var(--art-line)" strokeWidth="3" />
        <path d="M17 147V81Q17 63 35 57Q35 39 55 33Q69 26 76 17Q84 26 97 33Q117 39 117 57Q135 63 135 81V147Z" fill="var(--art-glow)" />
        <path d="M0 149H320V174H0Z" fill="var(--art-tile)" />
        {Array.from({length: 12}, (_, i) => (
          <path key={i} d={`M${i * 28 + 14} 151l9 11-9 10-9-10Z`} fill="var(--art-line)" opacity=".32" />
        ))}
        <path d="M204 61H306V67H204Z" fill="#9c5b39" />
        <path d="M213 67v13m84-13v13" stroke="#9c5b39" strokeWidth="5" strokeLinecap="round" />
        {[['#c75b20',211,33],['#dda23b',235,29],['#77836a',259,25],['#a34324',283,20]].map(([color,x,y],i) => (
          <g key={i} transform={`translate(${x} ${y})`}>
            <rect width="18" height={61-Number(y)} rx="3" fill="#f8e6cd" stroke="#9a6845" strokeWidth="1.2"/>
            <rect y="8" x="2" width="14" height={Math.max(10,49-Number(y))} rx="2" fill={String(color)}/>
            <rect x="-1" y="-3" width="20" height="5" rx="2" fill="#a5683b"/>
          </g>
        ))}
        <path d="M251 89h51M261 89v35m19-35v36m19-36v31" fill="none" stroke="#9c5b39" strokeWidth="3" strokeLinecap="round"/>
        <ellipse cx="261" cy="134" rx="8" ry="12" fill="#c78d4c" stroke="#91572d" strokeWidth="1.5"/>
        <path d="M277 125q3-7 6 0v15q-3 9-6 0zm14-5q8 9 16 0l-3 12q-5 8-10 0z" fill="#d9a04d" stroke="#91572d" strokeWidth="1.3"/>
        <g transform="translate(22 116)">
          <path d="M22 26Q4 8 8-5M22 26Q30 1 44-5M22 26Q20 6 25-12" fill="none" stroke="#588447" strokeWidth="3"/>
          <ellipse cx="9" cy="1" rx="7" ry="13" fill="#6d934f" transform="rotate(-38 9 1)"/>
          <ellipse cx="36" cy="6" rx="7" ry="13" fill="#739b53" transform="rotate(42 36 6)"/>
          <ellipse cx="25" cy="-8" rx="6" ry="11" fill="#588447"/>
          <path d="M6 23h32l-6 23H13Z" fill="#c5814d" stroke="#9b5b35" strokeWidth="2"/>
        </g>
        {(stage === 'accepted' || stage === 'preparing') && (
          <g>
            {/* apron, chef, face and toque */}
            <path d="M82 185V142Q83 113 110 105L150 105Q176 113 184 144L190 185Z" fill="#fff8eb" stroke="#593c31" strokeWidth="2.2"/>
            <path d="M111 107L104 146l-4 39h75l-6-39-14-39h-9l6 26h-41l9-26Z" fill="var(--art-apron)" stroke="#8e4727" strokeWidth="1.7"/>
            <path d="M111 146h56v39h-59Z" fill="var(--art-apron)" />
            <path d="M126 151h25v18h-25Z" fill="var(--art-line)" opacity=".35"/>
            <path d="M120 93v14q12 15 23 0V92Z" fill="#eab181" stroke="#7a503e" strokeWidth="1.7"/>
            <path d="M102 58Q106 35 132 35Q156 35 164 57L161 80Q158 102 133 105Q111 102 105 85Z" fill="#eeb589" stroke="#654334" strokeWidth="2"/>
            <path d="M105 67Q97 58 96 71q0 11 12 11M160 68q10-9 11 4q0 9-11 10" fill="#eeb589" stroke="#654334" strokeWidth="1.8"/>
            <path d="M103 61q-6-23 18-31q38-7 45 29l-6 9-6-16q-24 9-43 2l-3 14Z" fill="#51362d"/>
            <path d="M107 45q-13 0-13-13q0-11 12-13q-1-13 15-14q11-5 17 5q15-11 25 3q11 1 12 14q0 12-15 19l-2 15q-25-10-47-2Z" fill="#fff9ed" stroke="#654334" strokeWidth="2"/>
            <path d="M112 43q12-5 40 2l-1 9q-20-6-39-1Z" fill="#e9d6ba"/>
            <path d="M117 68q5-4 10 0m16 0q5-4 10 0" fill="none" stroke="#654334" strokeWidth="2" strokeLinecap="round"/>
            <g className={styles.blink} fill="#44312b"><ellipse cx="123" cy="74" rx="2.5" ry="3"/><ellipse cx="147" cy="74" rx="2.5" ry="3"/></g>
            <path d="M135 74l-3 10 5 1" fill="none" stroke="#a66e51" strokeWidth="1.5" strokeLinecap="round"/>
            <path d="M132 86q-9-4-14 1q5 8 14 3q7 7 17 0q-6-7-13-4Z" fill="#51362d"/>
            <path d="M129 95q6 3 12-1" fill="none" stroke="#9b4c3e" strokeWidth="1.6" strokeLinecap="round"/>
            <path d="M175 130q16 9 23 34l-9 8q-17-15-22-30" fill="#fff8eb" stroke="#654334" strokeWidth="2"/>
            {stage === 'preparing' ? (
              <>
                <g className={styles.stir}>
                  <path d="M97 134q-16 6-17 22q-1 13 15 14l50-13q8-3 5-10q-2-7-12-5l-39 8" fill="#eeb589" stroke="#654334" strokeWidth="2.2" strokeLinecap="round"/>
                  <path d="M139 149l43 26" stroke="#a46b39" strokeWidth="5" strokeLinecap="round"/>
                  <path d="M179 172l12 7" stroke="#dca55d" strokeWidth="7" strokeLinecap="round"/>
                </g>
                <g className={styles.pan}>
                  <path d="M156 176q17 36 58 35q36-1 48-35Z" fill="#433a34" stroke="#352d2a" strokeWidth="2"/>
                  <ellipse cx="209" cy="176" rx="53" ry="12" fill="#2e2925" stroke="#5a4940" strokeWidth="3"/>
                  <ellipse cx="210" cy="177" rx="45" ry="8" fill="#dd8b37"/>
                  {[[177,174],[192,178],[205,172],[220,178],[235,173],[226,169],[202,181]].map(([x,y],i)=><circle key={i} cx={x} cy={y} r={i%2?4:5} fill={i%2?'#67904b':'#f3bd58'}/>)}
                  <path d="M260 177l30-6" stroke="#453832" strokeWidth="7" strokeLinecap="round"/>
                </g>
                <rect x="153" y="211" width="109" height="5" rx="2.5" fill="#695145"/>
                <g className={styles.flame}><path d="M181 211q-12-11 4-21q-1 11 9 10q-1-15 9-21q9 12 8 22q9 2 14-10q9 10 5 20Z" fill="#ed9434"/><path d="M194 211q-6-7 6-13q2 8 7 8q4-8 10-10q5 8 4 15Z" fill="#ffd479"/></g>
                <g fill="none" stroke="#fff7e8" strokeWidth="5" strokeLinecap="round">
                  <path className={styles.steam} d="M194 164q-16-13 2-27q13-11-1-23"/>
                  <path className={`${styles.steam} ${styles.steamTwo}`} d="M214 161q15-16-1-26q-13-8 1-19"/>
                  <path className={`${styles.steam} ${styles.steamThree}`} d="M234 166q-10-10 1-19q9-8 0-18"/>
                </g>
              </>
            ) : (
              <g className={styles.ticket}>
                <path d="M91 151q-6 9 6 15l38-9" fill="none" stroke="#654334" strokeWidth="14" strokeLinecap="round"/>
                <path d="M91 151q-6 9 6 15l38-9" fill="none" stroke="#eeb589" strokeWidth="10" strokeLinecap="round"/>
                <g transform="rotate(-10 161 155)">
                  <rect x="138" y="121" width="53" height="73" rx="5" fill="#fff8eb" stroke="#a86d42" strokeWidth="2"/>
                  <path d="M147 136h35m-35 12h25m-25 12h32m-32 12h23" stroke="#a5977d" strokeWidth="3" strokeLinecap="round"/>
                  <path d="m148 181 4 4 8-10" fill="none" stroke="#42814d" strokeWidth="3" strokeLinecap="round"/>
                </g>
                <circle cx="190" cy="170" r="8" fill="#eeb589" stroke="#654334" strokeWidth="1.5"/>
              </g>
            )}
          </g>
        )}
        {stage === 'received' && (
          <g className={styles.ticket}>
            <rect x="88" y="51" width="128" height="146" rx="11" fill="#ad7447" opacity=".25" transform="rotate(5 152 124)"/>
            <path d="M87 46H211V193l-12-7-12 7-12-7-12 7-12-7-12 7-12-7-12 7-12-7-16 7Z" fill="#fff9ed" stroke="#a86d42" strokeWidth="2.5"/>
            <rect x="118" y="62" width="62" height="9" rx="4" fill="var(--art-apron)"/>
            {[89,114,139,164].map(y=><g key={y}><circle cx="104" cy={y} r="7" fill="#e0e9d3"/><path d={`m100 ${y} 3 3 5-6`} stroke="#42814d" strokeWidth="2" fill="none" strokeLinecap="round"/><path d={`M119 ${y}h72`} stroke="#b9a38a" strokeWidth="4" strokeLinecap="round"/></g>)}
            <circle cx="211" cy="55" r="21" fill="#387a43" stroke="#fff9ed" strokeWidth="4"/>
            <path d="m201 55 7 7 13-15" stroke="#fff" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
          </g>
        )}
        {(stage === 'ready' || stage === 'served') && (
          <g className={styles.platter}>
            <ellipse cx="158" cy="198" rx="102" ry="9" fill="#936444" opacity=".28"/>
            {stage === 'served' && <path d="M64 187h190l-9 13H74Z" fill="#8f5e41" stroke="#654334" strokeWidth="2"/>}
            <ellipse cx="158" cy="169" rx="94" ry="28" fill="#f9f0d9" stroke="#a68d6a" strokeWidth="2.5"/>
            <ellipse cx="158" cy="166" rx="76" ry="20" fill="#e9d8b6"/>
            <path d="M90 166q2-43 39-40q38-5 44 40Z" fill="#ca7835" stroke="#9e562a" strokeWidth="2"/>
            {[[110,146],[129,144],[145,153],[118,163],[155,165]].map(([x,y],i)=><rect key={i} x={x} y={y} width="12" height="9" rx="3" transform={`rotate(${i*10} ${x} ${y})`} fill="#efb75b"/>)}
            <path d="M173 161q5-35 33-35q30 4 29 35Z" fill="#f3d6a1" stroke="#b89561" strokeWidth="2"/>
            <path d="M182 143l10 6m11-11 8 6m5 9 10 4" stroke="#bc9358" strokeWidth="3" strokeLinecap="round"/>
            <path d="M103 147q-10-11-20 1q12 8 20-1m42-14q-2-12 12-10q1 12-12 10m24 38q-5-16 11-15q4 13-11 15" fill="#628949"/>
            {stage === 'ready' && <g stroke="#fff7e8" strokeWidth="5" fill="none" strokeLinecap="round"><path className={styles.steam} d="M130 124q-17-16 1-29q13-13-4-25"/><path className={`${styles.steam} ${styles.steamTwo}`} d="M184 121q16-16-1-29q-10-12 2-25"/></g>}
            {stage === 'served' && <><path d="M75 204q-21-12-31-4l-19 20h68l13-17Z" fill="#eeb589" stroke="#80523b" strokeWidth="1.8"/><path d="M242 204q21-12 31-4l22 20h-70l-13-17Z" fill="#eeb589" stroke="#80523b" strokeWidth="1.8"/></>}
            <path d="m59 102 4-11 4 11 11 4-11 4-4 11-4-11-11-4Zm184-26 3-9 4 9 9 4-9 3-4 9-3-9-9-3Z" fill="#d9a04d"/>
          </g>
        )}
        <path d="M0 216h320v4H0Z" fill="#ad7447"/>
      </svg>
    </div>
  );
});
