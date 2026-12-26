/** Preserve local return destinations only; never navigate to an untrusted origin. */
export function safeLoginRedirect(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2048 ||
      !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u0020\u007f]/.test(value)) return '/';
  // URL normalization may produce a protocol-relative path (e.g. dot segments).
  // Reject encoded separators/control bytes in the pathname too.
  try {
    const url = new URL(value, 'https://tabletap.invalid');
    if (url.origin !== 'https://tabletap.invalid' || url.pathname.startsWith('//') ||
        /%(?:2f|5c|0[0-9a-f]|1[0-9a-f]|7f)/i.test(url.pathname)) return '/';
    return url.pathname + url.search + url.hash;
  } catch { return '/'; }
}
