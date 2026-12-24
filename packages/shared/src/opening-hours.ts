/**
 * Opening hours: is this place open, and what does it say on the door.
 *
 * The rows are the shape 0002 declared and 0086 began enforcing:
 *
 *     [{ day: 0-6, open: 'HH:MM', close: 'HH:MM' }]
 *
 * day 0 is Sunday, matching JavaScript's getDay and Postgres's extract(dow).
 * A day with no row is closed. A close earlier than its open means the day
 * runs past midnight — the ordinary case for a restaurant, not an error.
 *
 * WHOSE CLOCK
 *
 * "Are you open" is answered on the restaurant's clock, never the phone's.
 * A guest sitting in the restaurant has both, so it rarely shows; a guest
 * looking the place up from another timezone, and every screenshot taken by
 * a developer whose laptop is set to somewhere else, has only the phone's.
 * Every function here therefore takes the branch's timezone and reads the
 * current wall clock there through Intl, which is the only way to do this
 * without shipping a timezone database.
 */

export type OpeningHour = { day: number; open: string; close: string };

/** The branch's own wall clock: its weekday 0-6 and minutes since midnight. */
function wallClock(now: Date, timeZone: string): { day: number; minutes: number } {
  // `en-GB` for a 24-hour clock with a stable shape; the parts are read by
  // name rather than by position, so the locale only has to be one that
  // offers all three fields.
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
  } catch {
    // An unknown timezone string would otherwise throw on a guest's phone
    // and take the whole screen with it. The device's own clock is a worse
    // answer than the branch's, and a far better one than a blank page.
    parts = new Intl.DateTimeFormat('en-GB', {
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
  }

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const day = days.indexOf(get('weekday'));
  // 24-hour formatting renders midnight as '24' in some engines.
  const hour = Number(get('hour')) % 24;
  const minute = Number(get('minute'));
  return { day: day < 0 ? now.getDay() : day, minutes: hour * 60 + minute };
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':');
  return Number(h) * 60 + Number(m);
}

/**
 * The row that covers right now, if any.
 *
 * Yesterday's row is checked too: a Saturday that closes at 00:30 is still
 * open at 00:10 on Sunday, and that window belongs to Saturday's row.
 */
export function currentWindow(
  hours: OpeningHour[] | null | undefined,
  timeZone: string,
  now: Date = new Date(),
): OpeningHour | null {
  if (!hours?.length) return null;
  const { day, minutes } = wallClock(now, timeZone);

  for (const row of hours) {
    if (row.day !== day) continue;
    const open = toMinutes(row.open);
    const close = toMinutes(row.close);
    if (close > open && minutes >= open && minutes < close) return row;
    // Runs past midnight: open until the end of the day.
    if (close <= open && minutes >= open) return row;
  }

  // Still inside yesterday's late window.
  const yesterday = (day + 6) % 7;
  for (const row of hours) {
    if (row.day !== yesterday) continue;
    const open = toMinutes(row.open);
    const close = toMinutes(row.close);
    if (close <= open && minutes < close) return row;
  }
  return null;
}

export function isOpenNow(
  hours: OpeningHour[] | null | undefined,
  timeZone: string,
  now: Date = new Date(),
): boolean {
  return currentWindow(hours, timeZone, now) !== null;
}

/** Today's row, open or not — what the door sign would say. */
export function todayWindow(
  hours: OpeningHour[] | null | undefined,
  timeZone: string,
  now: Date = new Date(),
): OpeningHour | null {
  if (!hours?.length) return null;
  const { day } = wallClock(now, timeZone);
  return hours.find((h) => h.day === day) ?? null;
}

/**
 * '23:30' as '11:30 pm'.
 *
 * India reads clock times in 12 hours in every one of the three languages
 * this app speaks, so the shape does not change with the locale; only the
 * digits would, and Indian users of Telugu and Hindi overwhelmingly read
 * Western digits for times. Lower-case am/pm because it sits in small text
 * beside a number, where capitals shout.
 */
export function formatClock(hhmm: string): string {
  const [h = '0', m = '00'] = hhmm.split(':');
  const hour = Number(h);
  const suffix = hour < 12 ? 'am' : 'pm';
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${twelve}:${m} ${suffix}`;
}
