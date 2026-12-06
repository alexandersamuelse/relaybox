// Small timezone helpers built on Intl, so schedules follow the business's local time.

function zonedParts(ts, tz) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', weekday: 'short',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ts));
  const g = (t) => parts.find((p) => p.type === t).value;
  return {
    y: +g('year'), m: +g('month'), d: +g('day'), h: +g('hour'), mi: +g('minute'), s: +g('second'),
    dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(g('weekday')),
  };
}

function tzOffset(ts, tz) {
  const p = zonedParts(ts, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(ts / 1000) * 1000;
}

/** UTC timestamp of a wall-clock time in a timezone. */
function zonedToUtc(y, m, d, h, mi, tz) {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const first = guess - tzOffset(guess, tz);
  return guess - tzOffset(first, tz);
}

function isValidTimezone(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

/**
 * Next run strictly after `after` for a schedule config:
 * { frequency: daily|weekdays|weekly|monthly, time: 'HH:MM', weekday: 0-6, monthday: 1-31 }
 */
function nextRun(cfg, after, tz) {
  const [hh, mm] = String(cfg.time || '09:00').split(':').map(Number);
  const start = zonedParts(after, tz);
  for (let i = 0; i < 400; i++) {
    const day = new Date(Date.UTC(start.y, start.m - 1, start.d + i));
    const y = day.getUTCFullYear(), m = day.getUTCMonth() + 1, d = day.getUTCDate(), dow = day.getUTCDay();
    const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const matches =
      cfg.frequency === 'daily' ||
      (cfg.frequency === 'weekdays' && dow >= 1 && dow <= 5) ||
      (cfg.frequency === 'weekly' && dow === Number(cfg.weekday)) ||
      (cfg.frequency === 'monthly' && d === Math.min(Number(cfg.monthday) || 1, daysInMonth));
    if (!matches) continue;
    const ts = zonedToUtc(y, m, d, hh, mm, tz);
    if (ts > after) return ts;
  }
  return null;
}

/** Is `ts` inside business hours? hours = { start: 'HH:MM', end: 'HH:MM', days: [1..5] } */
function withinHours(ts, tz, hours) {
  const p = zonedParts(ts, tz);
  if (!hours.days.includes(p.dow)) return false;
  const mins = p.h * 60 + p.mi;
  const toMin = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
  return mins >= toMin(hours.start) && mins < toMin(hours.end);
}

module.exports = { zonedParts, zonedToUtc, nextRun, withinHours, isValidTimezone };
