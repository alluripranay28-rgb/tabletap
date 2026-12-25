import QRCode from 'qrcode';
import { readableOn, contrast } from '@tabletap/shared';

/**
 * The printable artefact for a table's QR code (module 3).
 *
 * ONE RENDERER, THREE OUTPUTS. The preview on screen, the PNG somebody sends
 * to a print shop over WhatsApp, and the A4 sheet the owner prints at the
 * counter are the same SVG string. Three renderers would have drifted apart
 * by the second change, and the one that drifted would be the one nobody
 * previewed before printing a hundred of them.
 *
 * SVG rather than canvas because a sticker is a physical object: it gets
 * enlarged to A4, cut to 60 mm, and sent to a shop that asks for vector.
 * A PNG that looked right on screen prints as a blur.
 *
 * WHY A POSTER IS LIGHT EVEN WHEN THE APP IS DARK. The guest app's classic
 * theme is near-black, and the first version of this took the same colours.
 * Printed, that is a page of solid ink — expensive, slow to dry, and grey
 * rather than black on anything but good stock. So the paper stays light and
 * the restaurant's brand arrives in the shapes, the badge and the button.
 */

export type PosterInput = {
  url: string;
  tableLabel: string;
  restaurantName: string;
  primary: string;
  accent: string;
  caption?: string | null;
  template: string;
};

export type TemplateKey =
  | 'standee_a5' | 'standee_tent' | 'sticker_minimal'
  | 'sticker_branded' | 'menu_card_strip';

const PAPER = '#efe6d7';
const INK = '#17201d';

function esc(s: string): string {
  return s.replace(/[<>&"']/g, (c) =>
    ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
}

/**
 * The QR itself, as one path of module squares.
 *
 * Error correction H, not the M used on the counter screen. H carries 30%
 * redundancy, and that is what lets the restaurant's initial sit in the
 * middle without making the code unreadable — the emblem covers modules, and
 * at M it would cover more than the code can spare.
 */
function qrPath(url: string): { d: string; size: number } {
  const qr = QRCode.create(url, { errorCorrectionLevel: 'H' });
  const size = qr.modules.size;
  const data = qr.modules.data;
  let d = '';
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (data[y * size + x]) d += `M${x} ${y}h1v1h-1z`;
    }
  }
  return { d, size };
}

/** The QR, white-backed and rounded, with the house emblem in the middle. */
function qrBlock(
  url: string, x: number, y: number, box: number,
  opts: { emblem?: string; emblemColour?: string; pad?: number } = {},
): string {
  const { d, size } = qrPath(url);
  const pad = opts.pad ?? box * 0.07;
  const inner = box - pad * 2;
  const scale = inner / size;
  const cx = x + box / 2;
  const cy = y + box / 2;
  // 15% of the width. Larger starts eating into what even H can recover.
  const r = inner * 0.085;
  return `
    <rect x="${x}" y="${y}" width="${box}" height="${box}" rx="${box * 0.06}" fill="#ffffff"/>
    <g transform="translate(${x + pad} ${y + pad}) scale(${scale})">
      <path d="${d}" fill="${INK}"/>
    </g>
    ${opts.emblem ? `
    <circle cx="${cx}" cy="${cy}" r="${r + 4}" fill="#ffffff"/>
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="${opts.emblemColour ?? INK}"/>
    <text x="${cx}" y="${cy}" text-anchor="middle" dominant-baseline="central"
          font-family="system-ui, -apple-system, Segoe UI, sans-serif"
          font-weight="700" font-size="${r * 1.1}"
          fill="${readableOn('#ffffff', opts.emblemColour ?? INK, 4.5)}"
      >${esc(opts.emblem)}</text>` : ''}`;
}

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return (words[0]![0]! + words[1]![0]!).toUpperCase();
}

/** The logo mark: a disc with the restaurant's initials, drawn not fetched. */
function logoMark(x: number, y: number, r: number, name: string, fill: string): string {
  return `
    <circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>
    <text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="central"
          font-family="system-ui, -apple-system, Segoe UI, sans-serif"
          font-weight="700" font-size="${r * 0.85}" letter-spacing="0.5"
          fill="${readableOn('#ffffff', fill, 4.5)}">${esc(initials(name))}</text>`;
}

function pill(
  x: number, y: number, w: number, h: number, fill: string, label: string, fs: number,
): string {
  return `
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" fill="${fill}"/>
    <text x="${x + w / 2}" y="${y + h / 2}" text-anchor="middle" dominant-baseline="central"
          font-family="system-ui, -apple-system, Segoe UI, sans-serif"
          font-weight="700" font-size="${fs}" letter-spacing="0.5"
          fill="${readableOn('#ffffff', fill, 4.5)}">${esc(label)}</text>`;
}

/** "POWERED BY TableTap", on every artefact. */
function poweredBy(cx: number, y: number, scale = 1): string {
  return `
    <text x="${cx}" y="${y}" text-anchor="middle"
          font-family="system-ui, -apple-system, Segoe UI, sans-serif"
          font-size="${13 * scale}" font-weight="600" letter-spacing="${2 * scale}"
          fill="${INK}" opacity="0.55">POWERED BY</text>
    <text x="${cx}" y="${y + 26 * scale}" text-anchor="middle"
          font-family="system-ui, -apple-system, Segoe UI, sans-serif"
          font-size="${26 * scale}" font-weight="800" letter-spacing="${-0.5 * scale}"
          fill="${INK}">TableTap</text>`;
}

/**
 * The decorative shapes. They are the reason the artefact reads as the
 * restaurant's rather than as a utility bill, and they are drawn from the
 * brand colours so every restaurant's differs without anyone choosing shapes.
 */
function blobs(w: number, h: number, primary: string, accent: string): string {
  return `
    <path d="M${w * 0.62} 0 Q${w * 0.78} ${h * 0.03} ${w * 0.80} ${h * 0.09}
             Q${w * 0.83} ${h * 0.16} ${w} ${h * 0.13} L${w} 0 Z"
          fill="${accent}" opacity="0.85"/>
    <circle cx="${w * 0.78}" cy="${h * 0.56}" r="${w * 0.42}" fill="${primary}" opacity="0.9"/>
    <path d="M0 ${h * 0.44} Q${w * 0.3} ${h * 0.36} ${w * 0.55} ${h * 0.50}
             Q${w * 0.78} ${h * 0.63} ${w} ${h * 0.58} L${w} ${h} L0 ${h} Z"
          fill="${INK}" opacity="0.045"/>
    <circle cx="${w * 0.11}" cy="${h * 0.93}" r="${w * 0.035}" fill="${accent}" opacity="0.9"/>`;
}

function wrap(words: string[], per: number): string[] {
  const lines: string[] = [];
  let line: string[] = [];
  for (const word of words) {
    if (line.length && line.join(' ').length + word.length + 1 > per) {
      lines.push(line.join(' '));
      line = [];
    }
    line.push(word);
  }
  if (line.length) lines.push(line.join(' '));
  return lines;
}

/**
 * A5 portrait, for an acrylic standee on the table.
 *
 * The vertical rhythm is ANCHORED, not accumulated. The first version added
 * each block's height to the last one's, so a two-word headline and a
 * six-word headline produced different layouts and the long one pushed the
 * call to action down on top of the footer — which is exactly what the
 * preview showed. Now the QR, the button and the footer sit at fixed
 * heights and only the headline flexes, within a band of its own.
 */
function standeeA5(i: PosterInput): string {
  const W = 600, H = 849;
  const headline = (i.caption?.trim() || 'Scan to place order').toUpperCase();
  const lines = wrap(headline.split(/\s+/), 13).slice(0, 3);
  // The headline band is 186..360. Three lines have to be smaller to fit it;
  // one line can afford to be large.
  const byLines = lines.length >= 3 ? 54 : lines.length === 2 ? 68 : 76;
  // And it has to fit sideways. The caption is typed by the restaurant, so
  // one long word — COMPLIMENTARY, or a Telugu compound — would have run off
  // the right edge at any size chosen from the line count alone. SVG cannot
  // measure text without a layout engine, so this estimates: a heavy sans at
  // this weight averages about 0.58 em per character.
  const longest = Math.max(...lines.map((l) => l.length), 1);
  const fs = Math.min(byLines, Math.floor((W - 120) / (0.58 * longest)));
  const lead = fs * 0.98;
  const firstBaseline = 360 - (lines.length - 1) * lead;
  const box = 300, qrY = 382;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
  <rect width="${W}" height="${H}" fill="${PAPER}"/>
  ${blobs(W, H, i.primary, i.accent)}
  ${logoMark(78, 92, 44, i.restaurantName, INK)}
  <text x="140" y="86" font-family="system-ui, -apple-system, Segoe UI, sans-serif"
        font-size="30" font-weight="700" fill="${INK}">${esc(i.restaurantName)}</text>
  <text x="140" y="112" font-family="system-ui, -apple-system, Segoe UI, sans-serif"
        font-size="14" font-weight="500" fill="${INK}" opacity="0.6"
        letter-spacing="1.5">ORDER FROM YOUR TABLE</text>
  ${pill(W - 236, 58, 200, 68, i.accent, `Table ${i.tableLabel}`, 32)}
  ${lines.map((l, n) => `
  <text x="60" y="${firstBaseline + n * lead}"
        font-family="system-ui, -apple-system, Segoe UI, sans-serif"
        font-size="${fs}" font-weight="800" letter-spacing="-1"
        fill="${INK}">${esc(l)}</text>`).join('')}
  ${qrBlock(i.url, (W - box) / 2, qrY, box,
    { emblem: initials(i.restaurantName), emblemColour: i.primary })}
  ${pill(W / 2 - 150, 706, 300, 58, i.primary, 'SCAN & ORDER', 24)}
  ${poweredBy(W / 2, 784)}
  <text x="${W / 2}" y="${H - 12}" text-anchor="middle"
        font-family="ui-monospace, SFMono-Regular, Menlo, monospace"
        font-size="14" letter-spacing="1.5" fill="${INK}" opacity="0.5"
    >${esc(i.url.replace(/^https?:\/\//, ''))}</text>
</svg>`;
}

function standeeTent(i: PosterInput): string {
  const W = 600, H = 420;
  const box = 212;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
  <rect width="${W}" height="${H}" fill="${PAPER}"/>
  <circle cx="${W * 0.90}" cy="${H * 0.18}" r="${W * 0.22}" fill="${i.primary}" opacity="0.9"/>
  <circle cx="${W * 0.06}" cy="${H * 0.92}" r="${W * 0.08}" fill="${i.accent}" opacity="0.85"/>
  ${qrBlock(i.url, 44, (H - box) / 2, box,
    { emblem: initials(i.restaurantName), emblemColour: i.primary })}
  ${logoMark(316, 92, 30, i.restaurantName, INK)}
  <text x="356" y="86" font-family="system-ui, -apple-system, Segoe UI, sans-serif"
        font-size="24" font-weight="700" fill="${INK}">${esc(i.restaurantName)}</text>
  ${pill(316, 128, 150, 46, i.accent, `Table ${i.tableLabel}`, 21)}
  <text x="316" y="222" font-family="system-ui, -apple-system, Segoe UI, sans-serif"
        font-size="34" font-weight="800" letter-spacing="-0.5"
        fill="${INK}">${esc((i.caption?.trim() || 'Scan to order').slice(0, 18))}</text>
  <text x="316" y="252" font-family="system-ui, -apple-system, Segoe UI, sans-serif"
        font-size="15" fill="${INK}" opacity="0.65">No app needed — it opens in your browser.</text>
  ${poweredBy(404, 316, 0.8)}
  <!-- The fold. A tent card is one sheet creased down the middle; printing a
       guide line is the difference between a straight crease and a crooked one. -->
  <line x1="0" y1="${H - 1}" x2="${W}" y2="${H - 1}" stroke="${INK}" stroke-opacity="0.25"
        stroke-width="1" stroke-dasharray="7 6"/>
</svg>`;
}

function stickerMinimal(i: PosterInput): string {
  const S = 400, box = 236;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}" width="${S}" height="${S}">
  <rect width="${S}" height="${S}" rx="28" fill="${PAPER}"/>
  ${logoMark(S / 2, 54, 26, i.restaurantName, INK)}
  ${qrBlock(i.url, (S - box) / 2, 92, box,
    { emblem: initials(i.restaurantName), emblemColour: i.primary })}
  ${pill(S / 2 - 76, 336, 152, 38, i.accent, `Table ${i.tableLabel}`, 19)}
  <text x="${S / 2}" y="${S - 8}" text-anchor="middle"
        font-family="system-ui, -apple-system, Segoe UI, sans-serif"
        font-size="10" font-weight="600" letter-spacing="1.4" fill="${INK}" opacity="0.5"
    >POWERED BY TABLETAP</text>
</svg>`;
}

function stickerBranded(i: PosterInput): string {
  const S = 400, box = 212;
  const onBrand = readableOn('#ffffff', i.primary, 4.5);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${S} ${S}" width="${S}" height="${S}">
  <rect width="${S}" height="${S}" rx="28" fill="${i.primary}"/>
  <rect x="14" y="14" width="${S - 28}" height="${S - 28}" rx="20" fill="${PAPER}"/>
  ${pill(S / 2 - 70, 30, 140, 40, i.accent, `Table ${i.tableLabel}`, 19)}
  ${qrBlock(i.url, (S - box) / 2, 86, box,
    { emblem: initials(i.restaurantName), emblemColour: i.primary })}
  <text x="${S / 2}" y="330" text-anchor="middle"
        font-family="system-ui, -apple-system, Segoe UI, sans-serif"
        font-size="21" font-weight="800" fill="${INK}"
    >${esc((i.caption?.trim() || 'Scan to order').slice(0, 24))}</text>
  <text x="${S / 2}" y="354" text-anchor="middle"
        font-family="system-ui, -apple-system, Segoe UI, sans-serif"
        font-size="13" font-weight="600" fill="${INK}" opacity="0.65"
    >${esc(i.restaurantName)}</text>
  <text x="${S / 2}" y="${S - 22}" text-anchor="middle"
        font-family="system-ui, -apple-system, Segoe UI, sans-serif"
        font-size="10" font-weight="700" letter-spacing="1.4" fill="${onBrand}" opacity="0.9"
    >POWERED BY TABLETAP</text>
</svg>`;
}

function menuCardStrip(i: PosterInput): string {
  const W = 700, H = 180, box = 132;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
  <rect width="${W}" height="${H}" rx="16" fill="${PAPER}"/>
  <rect width="10" height="${H}" fill="${i.primary}"/>
  ${qrBlock(i.url, 30, (H - box) / 2, box, {})}
  <text x="186" y="66" font-family="system-ui, -apple-system, Segoe UI, sans-serif"
        font-size="28" font-weight="800" letter-spacing="-0.4"
        fill="${INK}">${esc((i.caption?.trim() || 'Scan to order').slice(0, 26))}</text>
  <text x="186" y="94" font-family="system-ui, -apple-system, Segoe UI, sans-serif"
        font-size="14" fill="${INK}" opacity="0.65">${esc(i.restaurantName)}</text>
  ${pill(186, 110, 126, 36, i.accent, `Table ${i.tableLabel}`, 17)}
  <text x="${W - 24}" y="${H - 22}" text-anchor="end"
        font-family="system-ui, -apple-system, Segoe UI, sans-serif"
        font-size="11" font-weight="600" letter-spacing="1.2" fill="${INK}" opacity="0.5"
    >POWERED BY TABLETAP</text>
</svg>`;
}

const RENDERERS: Record<string, (i: PosterInput) => string> = {
  standee_a5: standeeA5,
  standee_tent: standeeTent,
  sticker_minimal: stickerMinimal,
  sticker_branded: stickerBranded,
  menu_card_strip: menuCardStrip,
};

/** Falls back to the A5 standee, so a template added to the table later
 *  still prints something rather than nothing. */
/**
 * A plain QR, for anything that is not a poster.
 *
 * No emblem in the middle and no colour: a payment code is scanned by a
 * bank app, often in bad light across a table, and every decoration costs
 * error-correction budget that a stranger's camera may need. The quiet
 * margin is part of the symbol, not padding to taste — without it a reader
 * cannot find the edges.
 */
export function qrSvg(url: string, quiet = 2): string {
  const { d, size } = qrPath(url);
  const span = size + quiet * 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${span} ${span}" `
    + `width="${span}" height="${span}" shape-rendering="crispEdges" role="img">`
    + `<rect width="${span}" height="${span}" fill="#ffffff"/>`
    + `<g transform="translate(${quiet} ${quiet})"><path d="${d}" fill="#000000"/></g>`
    + `</svg>`;
}

export function posterSvg(input: PosterInput): string {
  const render = RENDERERS[input.template] ?? standeeA5;
  // A brand colour too close to the paper makes the badge invisible, and the
  // owner only finds out after printing.
  const safe: PosterInput = {
    ...input,
    primary: contrast(input.primary, PAPER) < 1.6 ? readableOn(input.primary, PAPER, 1.6) : input.primary,
    accent: contrast(input.accent, PAPER) < 1.6 ? readableOn(input.accent, PAPER, 1.6) : input.accent,
  };
  return render(safe);
}

export function posterDimensions(template: string): { w: number; h: number } {
  const svg = posterSvg({
    url: 'https://x', tableLabel: '1', restaurantName: 'X',
    primary: '#000000', accent: '#000000', template,
  });
  const m = svg.match(/viewBox="0 0 (\d+) (\d+)"/);
  return { w: Number(m?.[1] ?? 600), h: Number(m?.[2] ?? 849) };
}
