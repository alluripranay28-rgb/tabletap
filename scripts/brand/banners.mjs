import sharp from 'sharp';

/* TableTap banners, drawn from the brand kit and nothing else.
   Navy #0B1F3B, orange #FF6A00, paper #F5F7FA, ink #374151 are the four
   colours the kit names. No photograph, no stock library, no typeface:
   every banner is strokes, so it is ours and it stays sharp at any size. */
const NAVY='#0B1F3B', ORANGE='#FF6A00', PAPER='#F5F7FA';
const W=1200, H=840;

/* The orange sweep under the word in the logo, carried onto every banner.
   It is the one mark that makes twelve different drawings one family. */
const SWOOSH = `
  <path d="M-40 806 C 300 744, 700 862, 1240 762 L1240 880 L-40 880 Z"
        fill="${ORANGE}" opacity="0.92"/>
  <path d="M-40 770 C 320 702, 760 830, 1240 716"
        fill="none" stroke="${ORANGE}" stroke-width="6" opacity="0.32"/>`;

const frame = (scene) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="${NAVY}"/>
  <circle cx="290" cy="60" r="580" fill="#16325C" opacity="0.40"/>
  <circle cx="1090" cy="30" r="340" fill="${ORANGE}" opacity="0.08"/>
  ${SWOOSH}
  <g transform="translate(600,400) scale(1.26) translate(-600,-400)"
     fill="none" stroke="#FFFFFF" stroke-width="9"
     stroke-linecap="round" stroke-linejoin="round">${scene}</g>
</svg>`;

/* Pieces the brand already owns, so the same objects recur across the set. */
const phone = (x,y,s=1,screen='') => `<g transform="translate(${x},${y}) scale(${s})">
  <rect x="-70" y="-130" width="140" height="260" rx="22"/>
  <path d="M-26 -112 H26" stroke-width="8" opacity="0.55"/>
  ${screen}</g>`;

const tent = (x,y,s=1) => `<g transform="translate(${x},${y}) scale(${s})">
  <path d="M-78 90 L0 -92 L78 90 Z"/>
  <path d="M0 -92 L0 90" opacity="0.35" stroke-width="6"/>
  <rect x="-40" y="-26" width="80" height="80" rx="10" stroke="${ORANGE}" stroke-width="8"/>
  <path d="M-26 -12 h16 M-26 8 h16 M2 -12 h16 M2 8 h16 M-26 30 h52"
        stroke="${ORANGE}" stroke-width="8" opacity="0.9"/></g>`;

/* A rupee, drawn rather than typeset: two bars, a bowl, a leg. */
const rupee = (x,y,s=1,c='#FFFFFF') => `<g transform="translate(${x},${y}) scale(${s})"
  stroke="${c}" stroke-width="8">
  <path d="M-16 -22 H18"/><path d="M-16 -6 H18"/>
  <path d="M-10 -22 C 8 -22, 8 8, -10 8 H-16"/>
  <path d="M-8 8 L14 34"/></g>`;

const SCENES = {
  /* ---- On the floor -------------------------------------------- */
  'nobody-waits': `
    <path d="M150 560 H1050" stroke-width="10"/>
    <path d="M250 560 V640 M950 560 V640" stroke-width="8" opacity="0.5"/>
    ${tent(430,390,1.15)}
    ${phone(790,420,0.92,`<circle cx="0" cy="20" r="26" stroke="${ORANGE}" stroke-width="8"/>
      <circle cx="0" cy="20" r="56" stroke="${ORANGE}" stroke-width="6" opacity="0.5"/>
      <circle cx="0" cy="20" r="86" stroke="${ORANGE}" stroke-width="5" opacity="0.25"/>`)}`,

  /* A ticket leaving the table and landing on the kitchen screen. */
  'kitchen-hears-it': `
    ${phone(230,440,0.9)}
    <path d="M360 350 C 540 220, 700 240, 820 330" stroke="${ORANGE}" stroke-width="8"
          stroke-dasharray="4 26"/>
    <path d="M806 306 L836 334 L802 358" stroke="${ORANGE}" stroke-width="8"/>
    <rect x="690" y="382" width="330" height="250" rx="20"/>
    <path d="M855 632 V672 M790 672 H920" stroke-width="8" opacity="0.6"/>
    <path d="M730 436 H900 M730 480 H960 M730 524 H860"
          stroke="${ORANGE}" stroke-width="9"/>
    <path d="M730 572 H980" stroke-width="8" opacity="0.45"/>`,

  /* Called, not shouted at: one name, one quiet chip. */
  'called-by-name': `
    ${phone(400,410,1.3,`<rect x="-56" y="-62" width="112" height="64" rx="14"
        stroke="${ORANGE}" stroke-width="7"/>
      <circle cx="-34" cy="-30" r="13" stroke="${ORANGE}" stroke-width="6"/>
      <path d="M-12 -40 h44 M-12 -20 h30" stroke="${ORANGE}" stroke-width="6"/>
      <rect x="-56" y="14" width="112" height="64" rx="14" stroke-width="6" opacity="0.32"/>
      <circle cx="-34" cy="46" r="13" stroke-width="6" opacity="0.32"/>
      <path d="M-12 36 h44 M-12 56 h30" stroke-width="6" opacity="0.32"/>`)}
    <path d="M520 340 C 620 286, 700 300, 752 348" stroke="${ORANGE}" stroke-width="7"
          stroke-dasharray="4 22" opacity="0.8"/>
    <g transform="translate(830,430)">
      <path d="M0 -70 C 46 -70, 62 -36, 62 4 C 62 40, 82 46, 82 58 H-82
               C -82 46, -62 40, -62 4 C -62 -36, -46 -70, 0 -70 Z"/>
      <path d="M-20 82 C -20 100, 20 100, 20 82" stroke-width="8"/>
      <circle cx="58" cy="-56" r="20" fill="${ORANGE}" stroke="none"/>
    </g>`,

  /* The bill arrives once, settled once. */
  'bill-at-the-table': `
    <g transform="translate(600,400)">
      <path d="M-150 -200 H150 V196 L110 164 L70 196 L30 164 L-10 196
               L-50 164 L-90 196 L-130 164 L-150 196 Z"/>
      <path d="M-104 -142 H48 M-104 -96 H82 M-104 -50 H30" stroke-width="8" opacity="0.5"/>
      <path d="M-104 20 H104" stroke="${ORANGE}" stroke-width="8"/>
      ${rupee(-74,86,1.5,ORANGE)}
      <path d="M24 60 H104 M24 104 H104" stroke="${ORANGE}" stroke-width="9"/>
    </g>
    <g transform="translate(880,560)">
      <circle r="62" stroke="${ORANGE}" stroke-width="10"/>
      <path d="M-28 2 L-6 26 L30 -22" stroke="${ORANGE}" stroke-width="12"/>
    </g>`,

  /* Two tables become one; one bill becomes two. */
  'tables-that-move': `
    <circle cx="400" cy="330" r="112"/>
    <circle cx="610" cy="330" r="112"/>
    <path d="M400 442 V500 M610 442 V500" stroke-width="8" opacity="0.5"/>
    <path d="M470 258 C 505 230, 540 230, 575 258" stroke="${ORANGE}" stroke-width="10"/>
    <path d="M470 402 C 505 430, 540 430, 575 402" stroke="${ORANGE}" stroke-width="10"/>
    <g transform="translate(900,330)">
      <path d="M-82 -124 H82 V124 H-82 Z"/>
      <path d="M0 -156 V156" stroke="${ORANGE}" stroke-width="10" stroke-dasharray="20 18"/>
      <path d="M-58 -68 H-18 M-58 -20 H-28 M18 -68 H58 M28 -20 H58" stroke-width="7" opacity="0.5"/>
      ${rupee(-44,64,1.1,ORANGE)} ${rupee(42,64,1.1,ORANGE)}
    </g>`,

  /* The day, counted, before the next one opens. */
  'the-days-figures': `
    <path d="M250 620 H960" stroke-width="10"/>
    <path d="M250 620 V230" stroke-width="10"/>
    <rect x="320" y="470" width="92" height="150" rx="12" opacity="0.55"/>
    <rect x="452" y="398" width="92" height="222" rx="12" opacity="0.7"/>
    <rect x="584" y="300" width="92" height="320" rx="12"
          fill="${ORANGE}" stroke="${ORANGE}"/>
    <rect x="716" y="430" width="92" height="190" rx="12" opacity="0.7"/>
    <rect x="848" y="500" width="92" height="120" rx="12" opacity="0.55"/>
    ${rupee(630,228,1.7,'#FFFFFF')}`,

  /* ---- Why restaurants take it --------------------------------- */
  /* Hands free, eyes up: nobody is writing anything down. */
  'staff-stay-with-guests': `
    <g transform="translate(400,380)">
      <circle cy="-104" r="56"/>
      <path d="M0 -44 C 62 -44, 84 4, 84 70 V186 H-84 V70 C -84 4, -62 -44, 0 -44 Z"/>
      <path d="M84 92 C 134 88, 156 104, 166 126" stroke-width="9"/>
    </g>
    <g opacity="0.85">
      <circle cx="742" cy="378" r="42"/>
      <path d="M686 520 C 686 456, 716 428, 742 428 C 768 428, 798 456, 798 520"/>
      <circle cx="904" cy="378" r="42"/>
      <path d="M848 520 C 848 456, 878 428, 904 428 C 930 428, 960 456, 960 520"/>
    </g>
    <path d="M636 520 H1016" stroke-width="10"/>
    <path d="M706 520 V606 M946 520 V606" stroke-width="8" opacity="0.5"/>
    <ellipse cx="826" cy="496" rx="52" ry="15" stroke="${ORANGE}" stroke-width="8"/>`,

  /* Nothing to mishear, so there is nothing to put right later. */
  'fewer-mistakes': `
    <g transform="translate(600,400)">
      <rect x="-230" y="-240" width="460" height="440" rx="28"/>
      <g stroke="${ORANGE}" stroke-width="12">
        <path d="M-166 -144 L-140 -116 L-92 -172"/>
        <path d="M-166 -24 L-140 4 L-92 -52"/>
        <path d="M-166 96 L-140 124 L-92 68"/>
      </g>
      <path d="M-44 -144 H166 M-44 -24 H166 M-44 96 H120" stroke-width="9" opacity="0.6"/>
    </g>`,

  /* Minutes given back, at the end of every sitting. */
  'the-table-free-sooner': `
    <g transform="translate(470,370)">
      <circle r="168"/>
      <path d="M0 -168 A168 168 0 0 1 146 -84" stroke="${ORANGE}" stroke-width="16"/>
      <path d="M0 -112 V10 L82 56" stroke-width="12"/>
    </g>
    <path d="M700 560 H1030" stroke-width="10"/>
    <path d="M770 560 V636 M960 560 V636" stroke-width="8" opacity="0.5"/>
    <circle cx="865" cy="462" r="52" opacity="0.6"/>
    <path d="M690 330 C 790 272, 910 272, 992 326" stroke="${ORANGE}" stroke-width="9"
          stroke-dasharray="6 24"/>
    <path d="M966 302 L998 328 L962 352" stroke="${ORANGE}" stroke-width="9"/>`,

  /* Each one recorded where it came from and who took it. */
  'every-rupee-named': `
    <g transform="translate(600,390)">
      <rect x="-250" y="-230" width="500" height="430" rx="26"/>
      <path d="M-250 -142 H250" stroke-width="8" opacity="0.5"/>
      <path d="M-186 -58 H10" stroke-width="9" opacity="0.6"/>
      <path d="M-186 36 H64" stroke="${ORANGE}" stroke-width="10"/>
      <path d="M-186 130 H-20" stroke-width="9" opacity="0.6"/>
      ${rupee(176,-58,1.2,'#FFFFFF')}
      ${rupee(176,36,1.2,ORANGE)}
      ${rupee(176,130,1.2,'#FFFFFF')}
    </g>`,

  /* The guest's money goes to the restaurant, with no one in the middle. */
  'nothing-in-between': `
    ${tent(300,380,1.0)}
    <g transform="translate(910,400)">
      <rect x="-110" y="-96" width="220" height="192" rx="20"/>
      <path d="M-70 -40 H70 M-70 8 H30" stroke-width="8" opacity="0.5"/>
      ${rupee(44,30,1.3,ORANGE)}
    </g>
    <path d="M400 420 H770" stroke="${ORANGE}" stroke-width="12"/>
    <path d="M744 394 L784 420 L744 446" stroke="${ORANGE}" stroke-width="12"/>
    <g transform="translate(585,420)" opacity="0.4">
      <rect x="-64" y="-64" width="128" height="128" rx="18" stroke-width="8"/>
      <path d="M-40 -40 L40 40 M40 -40 L-40 40" stroke-width="10"/>
    </g>`,

  /* Their own script, not a translation of a menu they cannot read. */
  'their-own-language': `
    ${phone(600,400,1.75,`
      <rect x="-54" y="-98" width="108" height="56" rx="12" stroke-width="6" opacity="0.45"/>
      <path d="M-38 -78 c 8 -12, 26 -8, 24 5 c -2 11, -18 9, -20 21 M4 -78 h18 M12 -88 v22
               M30 -70 c 8 0, 8 12, 0 12" stroke-width="6" opacity="0.55"/>
      <rect x="-54" y="-24" width="108" height="56" rx="12" stroke="${ORANGE}" stroke-width="7"/>
      <path d="M-38 -4 c 10 -14, 30 -8, 26 7 c -3 12, -20 10, -22 20 M6 -4 h20 M14 -16 v26
               M34 4 c 9 0, 9 13, 0 13" stroke="${ORANGE}" stroke-width="7"/>
      <rect x="-54" y="50" width="108" height="56" rx="12" stroke-width="6" opacity="0.45"/>
      <path d="M-38 70 c 12 -12, 30 -4, 23 10 c -5 11, -22 7, -22 -2 M6 70 h20 M16 60 v22
               M34 78 c 8 0, 8 12, 0 12" stroke-width="6" opacity="0.55"/>`)}
    <circle cx="372" cy="262" r="24" fill="${ORANGE}" stroke="none" opacity="0.75"/>
    <circle cx="836" cy="586" r="15" fill="${ORANGE}" stroke="none" opacity="0.55"/>`,
};

/* Run: node scripts/brand/banners.mjs <output directory>
   Then upload the twelve files to the website-media bucket under
   site/brand/ and leave website_features.media_id alone: the rows already
   point at those paths, so replacing the object replaces the picture. */
const out = process.argv[2];
if (!out) { console.error('usage: node scripts/brand/banners.mjs <output directory>'); process.exit(1); }
for (const [slug, scene] of Object.entries(SCENES)) {
  const svg = Buffer.from(frame(scene));
  await sharp(svg).resize(W, H).webp({ quality: 88 }).toFile(`${out}/${slug}.webp`);
}
console.log(Object.keys(SCENES).length, 'banners');
