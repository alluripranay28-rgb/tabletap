/**
 * The welcome screen's illustrated band, taken from the prototype.
 *
 * A restaurant on its first day has no photograph of its room, and a stock
 * photo of somebody else's food is worse than none. This is drawn instead,
 * so every restaurant gets a warm band from the moment it is created, and
 * it is drawn in the theme's own colours, so it is a different picture in
 * each of the five themes rather than one picture that clashes with four
 * of them.
 *
 * It is decoration with a caption: `role="img"` and a label, so a screen
 * reader says what it is in one phrase instead of reading out the shapes.
 */
export function WelcomeIllustration({ label }: { label: string }) {
  // Where the lamps hang and where the steam rises. Written out rather than
  // computed so the shape of the picture is readable here.
  const lamps = [40, 95, 305, 360];
  const steam = [150, 200, 250];

  // The drawing's own coordinates run 0..170, but the viewBox opens 70
  // units above them. That strip of empty ceiling is deliberate: the
  // restaurant's name sits over this band, and without it the name landed
  // across the pot. The lamps hang from the new ceiling, so the extra room
  // reads as the height of the room rather than as a gap.
  return (
    <svg
      viewBox="0 -70 400 240"
      preserveAspectRatio="xMidYMax slice"
      role="img"
      aria-label={label}
      className="animate-zoom pointer-events-none absolute inset-0 size-full"
    >
      {/* The dark room, and the pool of brand colour the pot sits in. */}
      <rect x="0" y="-70" width="400" height="240" fill="var(--ink-900, #292524)" />
      <circle cx="200" cy="170" r="125" fill="var(--action)" />

      {lamps.map((x, i) => (
        <g
          key={x}
          className="animate-sway"
          style={{ animationDelay: `${i * 0.4}s`, transformOrigin: `${x}px -70px` }}
        >
          <path d={`M${x} -70v${104 + (i % 2) * 14}`} stroke="var(--accent)" />
          <circle cx={x} cy={40 + (i % 2) * 14} r="7" fill="var(--accent)" />
        </g>
      ))}

      {steam.map((x, i) => (
        <path
          key={x}
          className="animate-steam"
          style={{ animationDelay: `${i * 0.7}s` }}
          d={`M${x} 62c-12-12 12-18 0-32`}
          fill="none"
          stroke="#FBE7B5"
          strokeWidth="4"
          strokeLinecap="round"
        />
      ))}

      {/* The rice, the pot, and what is buried in it. */}
      <ellipse cx="200" cy="86" rx="72" ry="14" fill="var(--accent)" />
      <path d="M128 86h144c0 48-30 66-72 66s-72-18-72-66Z" fill="#B4532A" />
      <path d="M140 112h120" stroke="var(--accent)" strokeWidth="5" strokeDasharray="2 10" strokeLinecap="round" />
      {[165, 182, 200, 219, 234].map((x, i) => (
        <circle key={x} cx={x} cy={84 + (i % 2) * 6} r="4" fill={i % 2 ? '#3E7B3A' : '#B4532A'} />
      ))}
    </svg>
  );
}
