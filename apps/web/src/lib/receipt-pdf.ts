import type { ReceiptData } from '@/app/r/[token]/receipt';
import { formatPaise } from '@tabletap/shared';

/** Branch-local receipt time; malformed legacy timezone values cannot break a download. */
export function receiptDate(iso: string, timezone?: string | null): string {
  const opts: Intl.DateTimeFormatOptions = {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
    timeZone: timezone || 'Asia/Kolkata',
  };
  try { return new Date(iso).toLocaleString('en-IN', opts); }
  catch { return new Date(iso).toLocaleString('en-IN', { ...opts, timeZone: 'Asia/Kolkata' }); }
}

type RasterPage = { jpeg: Uint8Array; width: number; height: number };
/** A small, dependency-free PDF container; canvas renders the customer's Unicode
 * fonts rather than substituting unsupported glyphs in a standard PDF font.
 * Each page is a JPEG image, so the resulting thermal-style PDF is not searchable.
 */
export function buildReceiptPdf(pages: RasterPage[]): Uint8Array<ArrayBuffer> {
  if (!pages.length) throw new Error('No receipt pages');
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0];
  let length = 0;
  function push(value: string | Uint8Array) {
    const bytes = typeof value === 'string' ? encoder.encode(value) : value;
    chunks.push(bytes); length += bytes.length;
  }
  function obj(n: number, body: string, stream?: Uint8Array) {
    offsets[n] = length;
    push(n + ' 0 obj\n' + body);
    if (stream) { push('\nstream\n'); push(stream); push('\nendstream'); }
    push('\nendobj\n');
  }
  push('%PDF-1.4\n% TableTap receipt\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Count ' + pages.length + ' /Kids [' +
    pages.map((_, i) => (3 + i * 3) + ' 0 R').join(' ') + '] >>');
  pages.forEach((page, i) => {
    const n = 3 + i * 3;
    // 80 mm thermal paper; preserve the actual aspect ratio.
    const w = 226.772;
    const h = Number((w * page.height / page.width).toFixed(3));
    const commands = encoder.encode('q\n' + w + ' 0 0 ' + h + ' 0 0 cm\n/ReceiptImage Do\nQ\n');
    obj(n, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + w + ' ' + h +
      '] /Resources << /XObject << /ReceiptImage ' + (n + 1) +
      ' 0 R >> >> /Contents ' + (n + 2) + ' 0 R >>');
    obj(n + 1, '<< /Type /XObject /Subtype /Image /Width ' + page.width +
      ' /Height ' + page.height + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' +
      page.jpeg.length + ' >>', page.jpeg);
    obj(n + 2, '<< /Length ' + commands.length + ' >>', commands);
  });
  const xref = length;
  push('xref\n0 ' + offsets.length + '\n0000000000 65535 f \n');
  for (let i = 1; i < offsets.length; i++) push(String(offsets[i]).padStart(10, '0') + ' 00000 n \n');
  push('trailer\n<< /Size ' + offsets.length + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
  const result = new Uint8Array(length);
  let pos = 0;
  for (const chunk of chunks) { result.set(chunk, pos); pos += chunk.length; }
  return result;
}

export function downloadReceiptPdf(data: ReceiptData): void {
  const W = 356, LIMIT = 1080, scale = 3, margin = 18;
  const canvas = document.createElement('canvas');
  canvas.width = W * scale; canvas.height = LIMIT * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  ctx.scale(scale, scale);
  const pages: RasterPage[] = [];
  let y = margin;
  const font = (size: number, bold = false) => (bold ? '700 ' : '400 ') + size + 'px Arial, system-ui, sans-serif';
  const clean = (value: string) => value.replace(/[\r\n\t]+/g, ' ').trim();
  function clear() {
    ctx!.fillStyle = '#ffffff'; ctx!.fillRect(0, 0, W, LIMIT);
    y = margin; ctx!.fillStyle = '#161616'; ctx!.textBaseline = 'top';
  }
  function finish() {
    const page = document.createElement('canvas');
    page.width = canvas.width; page.height = Math.min(LIMIT * scale, Math.ceil((y + margin) * scale));
    const draw = page.getContext('2d');
    if (!draw) throw new Error('Canvas unavailable');
    draw.drawImage(canvas, 0, 0, page.width, page.height, 0, 0, page.width, page.height);
    const encoded = page.toDataURL('image/jpeg', 0.94).split(',')[1];
    if (!encoded) throw new Error('Could not encode receipt');
    pages.push({ jpeg: Uint8Array.from(atob(encoded), v => v.charCodeAt(0)), width: page.width, height: page.height });
    if (pages.length >= 100) throw new Error('Receipt exceeds supported length');
    clear();
  }
  function ensure(height: number) {
    if (y + height + margin > LIMIT) finish();
  }
  function wrap(value: string, width: number, size: number, bold = false): string[] {
    ctx!.font = font(size, bold);
    const output: string[] = [];
    let current = '';
    for (const word of clean(value).split(/\s+/)) {
      const candidate = current ? current + ' ' + word : word;
      if (ctx!.measureText(candidate).width <= width) { current = candidate; continue; }
      if (current) output.push(current);
      current = '';
      for (const char of Array.from(word)) {
        if (ctx!.measureText(current + char).width > width && current) { output.push(current); current = ''; }
        current += char;
      }
    }
    if (current) output.push(current);
    return output;
  }
  function line(value: string, size = 14, bold = false, align: CanvasTextAlign = 'left') {
    for (const part of wrap(value, W - 2 * margin, size, bold)) {
      ensure(size + 5);
      ctx!.font = font(size, bold); ctx!.textAlign = align;
      ctx!.fillStyle = '#161616';
      ctx!.fillText(part, align === 'center' ? W / 2 : margin, y);
      y += size + 5;
    }
  }
  function rule() {
    ensure(12); ctx!.strokeStyle = '#999'; ctx!.setLineDash([4, 4]);
    ctx!.beginPath(); ctx!.moveTo(margin, y + 5); ctx!.lineTo(W - margin, y + 5); ctx!.stroke();
    ctx!.setLineDash([]); y += 12;
  }
  function amountRow(label: string, value: string, bold = false) {
    const parts = wrap(label, 190, 14, bold);
    for (let i = 0; i < parts.length; i++) {
      ensure(19); ctx!.font = font(14, bold); ctx!.textAlign = 'left'; ctx!.fillStyle = '#161616';
      ctx!.fillText(parts[i] ?? '', margin, y);
      if (i === 0) { ctx!.textAlign = 'right'; ctx!.fillText(value, W - margin, y); }
      y += 19;
    }
  }
  clear();
  line(data.restaurant_name, 21, true, 'center');
  if (data.branch_address) line(data.branch_address, 12, false, 'center');
  if (data.gstin) line('GSTIN: ' + data.gstin, 12, true, 'center');
  rule();
  line('PAYMENT RECEIPT', 15, true, 'center');
  line('Bill: ' + (data.invoice_number ?? data.receipt_number));
  if (data.table_label) line('Table: ' + data.table_label);
  line('Date: ' + receiptDate(data.issued_at, data.timezone), 12);
  rule();
  amountRow('ITEM / QTY', 'AMOUNT', true);
  for (const item of data.lines) {
    amountRow(item.description + ' × ' + item.quantity, formatPaise(item.total_paise));
    if (item.variant || item.addons) line([item.variant, item.addons].filter(Boolean).join(' · '), 11);
  }
  rule();
  const lineTotal = data.lines.reduce((sum, item) => sum + Number(item.total_paise), 0);
  amountRow('Item total', formatPaise(lineTotal));
  if (lineTotal !== Number(data.total_paise)) {
    amountRow('Net bill adjustments', formatPaise(Number(data.total_paise) - lineTotal));
  }
  amountRow('TOTAL PAID', formatPaise(data.total_paise), true);
  if (data.payment_methods.length) line('Payment method: ' + data.payment_methods.map(m => m === 'upi' ? 'UPI' : m === 'external' ? 'Settled at counter' : m.charAt(0).toUpperCase() + m.slice(1)).join(' + '), 12);
  line('PAID — Restaurant confirmed', 13, true, 'center');
  rule(); line(data.thank_you_message || 'Thank you! Visit again.', 12, false, 'center');
  finish();
  const pdf = buildReceiptPdf(pages);
  const url = URL.createObjectURL(new Blob([pdf], { type: 'application/pdf' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'TableTap-' + (data.invoice_number ?? data.receipt_number).replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 80) + '.pdf';
  document.body.appendChild(link);
  try { link.click(); } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}
