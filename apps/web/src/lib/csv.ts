/**
 * The one CSV writer.
 *
 * It lived inside the POS export, which was the only screen with one. The
 * reports need the same thing, and a second copy is a second set of quoting
 * rules that drift apart until one screen's export opens cleanly and the
 * other's does not.
 */

function cell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  // Quote anything that would otherwise break the row apart, and double any
  // quote inside it. A dish called 3" Pizza, Large has both.
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * CRLF line endings and a UTF-8 byte order mark, because the program that
 * opens this is usually Excel: without the BOM it renders a Telugu dish name
 * as mojibake, and without CRLF some versions put the whole file on one row.
 */
export function toCsv(header: string[], rows: unknown[][]): Blob {
  const body = rows.map((r) => r.map(cell).join(','));
  return new Blob([`\ufeff${[header.map(cell).join(','), ...body].join('\r\n')}\r\n`],
    { type: 'text/csv;charset=utf-8' });
}

/** Hands the file to the browser under a name that says what it is. */
export function downloadCsv(filename: string, header: string[], rows: unknown[][]): void {
  const url = URL.createObjectURL(toCsv(header, rows));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** Paise to a plain rupee figure: no symbol, no grouping, two decimals —
 *  a spreadsheet wants a number it can add up, not a formatted one. */
export function rupees(paise: number | null | undefined): string {
  return ((paise ?? 0) / 100).toFixed(2);
}
