/**
 * Publishing schedule for the Naruto Shippuden Shorts channel.
 *
 * Initial operating schedule: three slots per day at 09:00, 15:00 and 21:00 in
 * Africa/Lagos (UTC+1, no DST). This is an operating cadence, not a claim about
 * YouTube's algorithm.
 *
 * The schedule is a *ceiling*, not a quota. If fewer than three approved,
 * rights-cleared clips exist, fewer are published. The brief is explicit: do not
 * publish weak clips to hit a number.
 */

export const CHANNEL_TIMEZONE = 'Africa/Lagos';
export const DEFAULT_SLOTS = Object.freeze(['09:00', '15:00', '21:00']);
export const DAILY_TARGET = 3;
export const DAILY_MAXIMUM = 5;

/**
 * Africa/Lagos is UTC+1 year-round (no daylight saving), so the offset is a
 * constant. This is stated explicitly rather than inferred, because a wrong
 * offset would silently shift every publish time.
 */
const LAGOS_OFFSET_MINUTES = 60;

/** Convert an instant to the Lagos wall-clock date and time. */
export function toLagos(instant = new Date()) {
  const shifted = new Date(instant.getTime() + LAGOS_OFFSET_MINUTES * 60_000);
  const iso = shifted.toISOString();
  return {
    date: iso.slice(0, 10),
    time: iso.slice(11, 16),
    iso,
  };
}

/** Parse "HH:MM" into minutes since midnight. */
export function parseSlot(slot) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(slot);
  if (!match) throw new Error(`invalid slot "${slot}", expected HH:MM`);
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Which slot (if any) is due at `now`, given how many clips have already been
 * published today. Returns the slot string, or null when nothing is due.
 *
 * A slot is due when its Lagos wall-clock time has passed, it has not already
 * been used today, and the daily target has not been reached.
 */
export function dueSlot({ now = new Date(), publishedToday = 0, usedSlots = [], slots = DEFAULT_SLOTS, target = DAILY_TARGET }) {
  if (publishedToday >= target) return null;
  const { time } = toLagos(now);
  const nowMinutes = parseSlot(time);
  const candidates = [...slots]
    .map((slot) => ({ slot, minutes: parseSlot(slot) }))
    .filter(({ slot, minutes }) => minutes <= nowMinutes && !usedSlots.includes(slot))
    .sort((a, b) => b.minutes - a.minutes);
  return candidates[0]?.slot ?? null;
}

/** All slots for a given Lagos date, with their UTC instants. */
export function slotsForDate(lagosDate, slots = DEFAULT_SLOTS) {
  return slots.map((slot) => {
    const [hours, minutes] = slot.split(':').map(Number);
    const utcMs = Date.UTC(
      Number(lagosDate.slice(0, 4)),
      Number(lagosDate.slice(5, 7)) - 1,
      Number(lagosDate.slice(8, 10)),
      hours,
      minutes
    ) - LAGOS_OFFSET_MINUTES * 60_000;
    return { slot, lagosDate, utc: new Date(utcMs).toISOString() };
  });
}

/**
 * How many clips may be published in this run.
 *
 * Bounded by: the daily target, the number of approved clips available, and the
 * number of unused slots that have already passed. Never exceeds the maximum.
 */
export function publishableNow({ now = new Date(), publishedToday = 0, usedSlots = [], approvedAvailable = 0, slots = DEFAULT_SLOTS, target = DAILY_TARGET }) {
  const { time } = toLagos(now);
  const nowMinutes = parseSlot(time);
  const passedUnused = slots.filter((slot) => parseSlot(slot) <= nowMinutes && !usedSlots.includes(slot)).length;
  const remainingTarget = Math.max(0, Math.min(target, DAILY_MAXIMUM) - publishedToday);
  return Math.max(0, Math.min(passedUnused, remainingTarget, approvedAvailable));
}

/** Human-readable schedule summary for the dashboard. */
export function describeSchedule({ slots = DEFAULT_SLOTS, target = DAILY_TARGET } = {}) {
  return {
    timezone: CHANNEL_TIMEZONE,
    slots,
    dailyTarget: target,
    dailyMaximum: DAILY_MAXIMUM,
    note: 'Operating cadence, not an algorithmic claim. Fewer clips are published when fewer are approved.',
  };
}
