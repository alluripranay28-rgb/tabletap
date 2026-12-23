/**
 * Reading a voice clip's fields out of its file name.
 *
 * Someone recording a library records a hundred files in one sitting and
 * names them as they go. Asking them to then set three dropdowns per file
 * in a browser is how a library stops being finished. So the name carries
 * the fields, and the upload screen reads them.
 *
 *   te_table_4.mp3              -> Telugu, the words "table four"
 *   te_event_item.ready.mp3     -> Telugu, the words "food is ready"
 *   en_prefix_chime.mp3         -> English, played before everything
 *   hi_suffix_please.mp3        -> Hindi, played after
 *
 * The shape is <language>_<kind>_<key>.<extension>, and the key may
 * contain dots and underscores because the event keys do: item.ready,
 * duty.handover_required.
 *
 * Nothing here guesses. A name that does not parse is reported with the
 * reason and left for the person to fix or set by hand — a clip filed
 * under the wrong event plays the wrong sentence in a dining room, and
 * the failure is discovered by a confused waiter rather than by anyone
 * looking at this screen.
 */

export const VOICE_KINDS = ['event', 'table', 'prefix', 'suffix'] as const;
export type VoiceKind = (typeof VOICE_KINDS)[number];

/** Mirrors voice_clips.language in 0047. */
export const VOICE_LANGUAGES = ['en', 'hi', 'te', 'ta', 'kn', 'ml', 'mr', 'bn', 'gu'] as const;
export type VoiceLanguage = (typeof VOICE_LANGUAGES)[number];

/** Mirrors the voice_clips_event_key_known constraint in 0047. */
export const VOICE_EVENT_KEYS = [
  'order.placed', 'order.additional', 'order.modified', 'order.cancelled',
  'order.delayed', 'item.ready', 'service.requested', 'service.unattended',
  'bill.requested', 'payment.verify_upi', 'payment.cash_requested',
  'payment.verified', 'payment.disputed', 'table.cleaning', 'table.transferred',
  'complaint.raised', 'approval.requested', 'duty.handover_required',
  'stock.low', 'reservation.due',
] as const;

export type ParsedClipName =
  | { ok: true; language: VoiceLanguage; kind: VoiceKind; clipKey: string }
  | { ok: false; reason: string };

function isLanguage(value: string): value is VoiceLanguage {
  return (VOICE_LANGUAGES as readonly string[]).includes(value);
}

function isKind(value: string): value is VoiceKind {
  return (VOICE_KINDS as readonly string[]).includes(value);
}

export function parseClipName(fileName: string): ParsedClipName {
  // Strip the directory a drag-and-drop of a folder may carry, then the
  // extension — but only the last one, so item.ready keeps its dot.
  const base = fileName.split('/').pop() ?? fileName;
  const withoutExtension = base.replace(/\.[A-Za-z0-9]+$/, '');

  const firstBreak = withoutExtension.indexOf('_');
  if (firstBreak < 0) {
    return { ok: false, reason: 'Expected <language>_<kind>_<key>, e.g. te_table_4' };
  }
  const language = withoutExtension.slice(0, firstBreak).toLowerCase();
  if (!isLanguage(language)) {
    return { ok: false, reason: `"${language}" is not a language this library takes` };
  }

  const rest = withoutExtension.slice(firstBreak + 1);
  const secondBreak = rest.indexOf('_');
  if (secondBreak < 0) {
    return { ok: false, reason: 'Missing the key after the kind, e.g. te_table_4' };
  }
  const kind = rest.slice(0, secondBreak).toLowerCase();
  if (!isKind(kind)) {
    return { ok: false, reason: `"${kind}" is not one of event, table, prefix, suffix` };
  }

  const clipKey = rest.slice(secondBreak + 1);
  if (!clipKey) return { ok: false, reason: 'The key is empty' };

  if (kind === 'event' && !(VOICE_EVENT_KEYS as readonly string[]).includes(clipKey)) {
    // Caught here rather than by the database, so the person sees which
    // file is wrong instead of one failed insert out of ninety.
    return { ok: false, reason: `"${clipKey}" is not an event this system raises` };
  }

  if (kind === 'table' && !/^[A-Za-z0-9-]{1,12}$/.test(clipKey)) {
    return { ok: false, reason: `"${clipKey}" does not look like a table label` };
  }

  return { ok: true, language, kind, clipKey };
}

/** The storage path a parsed clip is filed under. */
export function clipStoragePath(
  parsed: Extract<ParsedClipName, { ok: true }>,
  extension: string,
): string {
  const safeExtension = /^[a-z0-9]{1,5}$/.test(extension) ? extension : 'mp3';
  // The key can contain dots; the path keeps them, which object storage is
  // happy with and which makes the bucket readable by a human.
  return `${parsed.language}/${parsed.kind}/${parsed.clipKey}.${safeExtension}`;
}

/** What a clip says, when the recordist did not say. */
export function describeClip(parsed: Extract<ParsedClipName, { ok: true }>): string {
  if (parsed.kind === 'table') return `Table ${parsed.clipKey}`;
  if (parsed.kind === 'event') return parsed.clipKey;
  return `${parsed.kind}: ${parsed.clipKey}`;
}
