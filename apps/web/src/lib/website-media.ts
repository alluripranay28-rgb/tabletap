export const MEDIA_MAX_BYTES = 10 * 1024 * 1024;
export const MEDIA_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
  'image/gif': 'gif', 'image/avif': 'avif', 'video/mp4': 'mp4', 'video/webm': 'webm',
};
export const MEDIA_ACCEPT = Object.keys(MEDIA_TYPES).join(',');
export function isVideo(mime: string | null | undefined, url = '') {
  return mime?.startsWith('video/') || /\.(mp4|webm)(?:[?#]|$)/i.test(url);
}
export function validateMedia(file: { size: number; type: string }): string | null {
  if (!Object.hasOwn(MEDIA_TYPES, file.type)) return 'Choose JPEG, PNG, WebP, GIF, AVIF, MP4 or WebM.';
  if (file.size <= 0 || file.size > MEDIA_MAX_BYTES) return 'File must be between 1 byte and 10 MiB.';
  return null;
}
export function mediaSignature(bytes: Uint8Array, mime: string): boolean {
  const at = (offset: number, value: string) => [...value].every((c, i) => bytes[offset + i] === c.charCodeAt(0));
  switch (mime) {
    case 'image/jpeg': return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    case 'image/png': return bytes[0] === 137 && at(1, 'PNG\r\n\x1a\n');
    case 'image/webp': return at(0, 'RIFF') && at(8, 'WEBP');
    case 'image/gif': return at(0, 'GIF87a') || at(0, 'GIF89a');
    case 'image/avif': return at(4, 'ftyp') && (at(8, 'avif') || at(8, 'avis'));
    case 'video/mp4': return at(4, 'ftyp') && !at(8, 'avif') && !at(8, 'avis');
    case 'video/webm': return bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3;
    default: return false;
  }
}
export function compatibleAspect(a: {w: number; h: number}, b: {w: number; h: number}) {
  return a.w > 0 && a.h > 0 && b.w > 0 && b.h > 0 && Math.abs((b.w / b.h) / (a.w / a.h) - 1) <= 0.02;
}
