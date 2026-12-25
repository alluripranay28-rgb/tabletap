/**
 * The welcome screen's illustrated band.
 *
 * A restaurant on its first day has no photograph of its room, and a stock
 * photo of somebody else's food is worse than none. This is drawn instead,
 * so every restaurant gets a proper front door from the moment it is
 * created, and it is drawn in the theme's own colours, so it is a
 * different picture in each of the five themes rather than one picture
 * that clashes with four of them.
 *
 * What it draws is a room, in four layers back to front: the evening glow,
 * a row of arches, the lamps hanging in front of them, and the table the
 * guest is about to eat at. The depth is what makes it read as a place
 * rather than as a logo — and it is what lets the band survive being
 * cropped, which it always is.
 *
 * The cropping is worth stating, because it decides the whole composition.
 * The band is 190px tall and as wide as the phone, and this picture is
 * sliced to cover it. On a phone that is close to the drawing's own shape,
 * so almost all of it shows. On a wide screen the same height is three or
 * four times as wide, so the slice keeps one horizontal strip and throws
 * away the rest. That is why the arches repeat all the way across instead
 * of framing one centred scene: whichever slice survives has to look
 * deliberate.
 *
 * The strip it keeps is the bottom one — `xMidYMax`. Anchored to the
 * middle, a wide screen kept the arches and the top half of the steam,
 * so the picture became wisps rising from nothing. Anchored to the
 * bottom, it keeps the laid table running the full width, which is both
 * the better picture and the true one. The phone loses a sliver of
 * ceiling for it, and the ceiling is empty dark.
 *
 * It is decoration with a caption: `role="img"` and a label, so a screen
 * reader says what it is in one phrase instead of reading out the shapes.
 */
export function WelcomeIllustration({ label }: { label: string }) {
  // Written out rather than computed so the shape of the picture is
  // readable here. Arches march across at a steady pitch; lamps hang at
  // two different lengths so the row does not read as a ruler.
  const arches = [40, 120, 200, 280, 360];
  const lamps = [78, 160, 240, 322];
  // Two place settings rather than one. The restaurant's round badge sits
  // over the middle of this band, exactly where a single centred thali's
  // rice would be, so a centred plate is a plate with a hole punched in
  // it. Laying the table on both sides of the badge is the better picture
  // anyway: a table set for two is a restaurant, a table set for one is a
  // photograph of a meal.
  const settings = [112, 288];

  return (
    <svg
      viewBox="0 0 400 190"
      preserveAspectRatio="xMidYMax slice"
      role="img"
      aria-label={label}
      className="animate-zoom pointer-events-none absolute inset-0 size-full"
    >
      <defs>
        {/* Evening, from a dark ceiling down into the brand colour. The
            room is lit from where the food is, which is the bottom. */}
        <linearGradient id="wi-air" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--ink-900, #292524)" />
          <stop offset="0.52" stopColor="var(--ink-900, #292524)" />
          <stop offset="1" stopColor="var(--action)" />
        </linearGradient>
        {/* The pool of light over the table. A radial, so it falls off
            the way a lamp's light falls off. */}
        <radialGradient id="wi-glow" cx="0.5" cy="0.84" r="0.62">
          <stop offset="0" stopColor="var(--accent)" stopOpacity="0.85" />
          <stop offset="0.55" stopColor="var(--action)" stopOpacity="0.45" />
          <stop offset="1" stopColor="var(--action)" stopOpacity="0" />
        </radialGradient>
        {/* Each lamp carries its own small halo. */}
        <radialGradient id="wi-halo">
          <stop offset="0" stopColor="var(--accent)" stopOpacity="0.55" />
          <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
        </radialGradient>
      </defs>

      <rect width="400" height="190" fill="url(#wi-air)" />
      <rect width="400" height="190" fill="url(#wi-glow)" />

      {/* ---- the back wall: arches, and the lattice inside them -------
          This is the layer that says "a room in a restaurant" in one
          glance, and the one a wide screen keeps. */}
      <g opacity="0.68">
        {arches.map((x) => (
          <g key={x}>
            <path
              d={`M${x - 26} 126V86a26 26 0 0 1 52 0v40Z`}
              fill="var(--ink-900, #292524)"
              opacity="0.55"
            />
            <path
              d={`M${x - 26} 126V86a26 26 0 0 1 52 0v40`}
              fill="none"
              stroke="var(--accent)"
              strokeWidth="2"
              opacity="0.65"
            />
            {/* A hint of jaali — three bars, not a real lattice. At this
                size anything finer turns into grey mush. */}
            <path
              d={`M${x - 13} 126V92M${x} 126V84M${x + 13} 126V92`}
              stroke="var(--accent)"
              strokeWidth="1.5"
              opacity="0.3"
            />
          </g>
        ))}
      </g>

      {/* ---- the lamps ------------------------------------------------ */}
      {lamps.map((x, i) => {
        const drop = 44 + (i % 2) * 18;
        return (
          <g
            key={x}
            className="animate-sway"
            style={{ animationDelay: `${i * 0.45}s`, transformOrigin: `${x}px 0px` }}
          >
            <circle cx={x} cy={drop + 8} r="26" fill="url(#wi-halo)" />
            <path d={`M${x} 0v${drop - 6}`} stroke="var(--accent)" strokeWidth="1.5" opacity="0.8" />
            {/* A shade, not a bulb: a cone with a lit mouth reads as a
                hanging lamp at 12 pixels across, where a circle reads as
                a dot. */}
            <path
              d={`M${x - 11} ${drop + 7}L${x} ${drop - 6}l11 13Z`}
              fill="var(--accent)"
            />
            <ellipse cx={x} cy={drop + 7} rx="11" ry="3" fill="#FBE7B5" opacity="0.9" />
          </g>
        );
      })}

      {/* ---- the table, and what is on it ----------------------------- */}
      {/* The table edge runs the full width so that however the band is
          cropped sideways, the guest is still looking at a laid table. */}
      <path d="M0 150h400v40H0Z" fill="var(--ink-900, #292524)" opacity="0.72" />
      <path d="M0 150h400" stroke="var(--accent)" strokeWidth="2" opacity="0.55" />

      {settings.map((cx, n) => (
        <g key={cx}>
          {[cx - 22, cx, cx + 22].map((x, i) => (
            <path
              key={x}
              className="animate-steam"
              style={{ animationDelay: `${(i + n * 3) * 0.6}s` }}
              d={`M${x} 142c-10-10 10-16 0-28`}
              fill="none"
              stroke="#FBE7B5"
              strokeWidth="3"
              strokeLinecap="round"
              opacity="0.75"
            />
          ))}

          {/* The thali: one wide plate, a mound of rice, and small bowls
              set around its rim. Seen from slightly above, which is how
              it looks to someone sitting down — and which lets the bowls
              read as bowls rather than as discs. */}
          <ellipse cx={cx} cy="160" rx="62" ry="17" fill="var(--accent)" />
          {/* A hairline between the rim and the face. The rim is painted
              in the theme's accent, and in the dark theme that accent is
              a pale cream — all but the same colour as the plate itself,
              so without this line the plate loses its rim in one theme
              out of five. */}
          <ellipse cx={cx} cy="158" rx="55" ry="14" fill="#FBE7B5" opacity="0.92" />
          <ellipse
            cx={cx}
            cy="158"
            rx="55"
            ry="14"
            fill="none"
            stroke="var(--ink-900, #292524)"
            strokeWidth="1"
            opacity="0.22"
          />
          <ellipse cx={cx} cy="156" rx="20" ry="7" fill="#FFFFFF" opacity="0.85" />
          {[
            { dx: -38, c: '#B4532A' },
            { dx: -14, c: '#3E7B3A' },
            { dx: 14, c: '#C98A1E' },
            { dx: 38, c: '#B4532A' },
          ].map((b) => (
            <g key={b.dx}>
              <ellipse cx={cx + b.dx} cy="162" rx="11" ry="5" fill="var(--ink-900, #292524)" opacity="0.35" />
              <ellipse cx={cx + b.dx} cy="160" rx="10" ry="4.5" fill={b.c} />
            </g>
          ))}
        </g>
      ))}

      {/* The garden the name promises: leaves laid on the cloth at either
          end, the one piece of this drawing that is not architecture or
          dinner. At the ends, not in the middle — the middle is under the
          badge, and a detail nobody can see is not a detail. */}
      <g opacity="0.85">
        <path d="M32 178c10-9 22-8 26-3-4 6-16 9-26 3Z" fill="#3E7B3A" />
        <path d="M368 178c-10-9-22-8-26-3 4 6 16 9 26 3Z" fill="#3E7B3A" />
        {/* One vein each. Without it a leaf at this size is a green
            smudge; with it, it is a leaf. */}
        <path
          d="M34 177c10-3 18-4 24-2M366 177c-10-3-18-4-24-2"
          stroke="#FBE7B5"
          strokeWidth="1"
          fill="none"
          opacity="0.6"
        />
      </g>
    </svg>
  );
}
