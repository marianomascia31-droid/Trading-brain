const DAY = 86_400_000, WEEK = 7 * DAY;
const calendarCache = new WeakMap(), formatters = new Map();

function localDate(utc, zone) {
  if (!formatters.has(zone)) formatters.set(zone, new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric',
    minute: 'numeric', second: 'numeric', hourCycle: 'h23'
  }));
  const parts = Object.fromEntries(formatters.get(zone).formatToParts(utc).map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}
function wallUtc(local, zone) {
  let proposed = local;
  for (let i = 0; i < 4; i++) {
    const delta = local - localDate(proposed, zone);
    if (!delta) return proposed;
    proposed += delta;
  }
  return null; // Nonexistent DST wall-clock boundary.
}
function clip(rows, from, to) {
  return rows.flatMap(row => {
    if (to <= row.start || from >= row.end) return [row];
    return [row.start < from ? { start: row.start, end: from } : null,
      to < row.end ? { start: to, end: row.end } : null].filter(Boolean);
  });
}

function weekWindows(calendar, sunday) {
  let cache = calendarCache.get(calendar);
  if (!cache) { cache = new Map(); calendarCache.set(calendar, cache); }
  if (cache.has(sunday)) return cache.get(sunday);
  let rows = calendar.schedule.map(({ from, to }) => ({
    start: wallUtc(sunday + from * 1000, calendar.zone), end: wallUtc(sunday + to * 1000, calendar.zone)
  })).filter(item => item.start !== null && item.end > item.start);
  const year = new Date(sunday).getUTCFullYear();
  for (const holiday of calendar.holidays ?? []) {
    const date = new Date(holiday.day * DAY);
    const candidates = holiday.annual ? [year - 1, year, year + 1].map(y =>
      Date.UTC(y, date.getUTCMonth(), date.getUTCDate())).filter(t => new Date(t).getUTCMonth() === date.getUTCMonth()) : [date.getTime()];
    for (const at of candidates) {
      if (at < sunday - 2 * DAY || at > sunday + WEEK + 2 * DAY) continue;
      const from = wallUtc(at + holiday.from * 1000, holiday.zone);
      const to = wallUtc(at + holiday.to * 1000, holiday.zone);
      if (from !== null && to > from) rows = clip(rows, from, to);
    }
  }
  if (cache.size > 64) cache.delete(cache.keys().next().value);
  cache.set(sunday, rows);
  return rows;
}

export function brokerWindows(calendar, from, to) {
  if (!calendar || !(to > from) || to - from > 372 * DAY) return [];
  const first = localDate(from, calendar.zone), day = Math.floor(first / DAY) * DAY;
  const sunday = day - new Date(day).getUTCDay() * DAY;
  const rows = [];
  for (let week = sunday; week <= to + DAY; week += WEEK) {
    for (const row of weekWindows(calendar, week)) if (row.start < to && row.end > from) rows.push(row);
  }
  rows.sort((a, b) => a.start - b.start);
  return rows;
}

export function brokerBarStatus(instrument, frame, bar) {
  if (!instrument.brokerCalendar) return 'Calendario cTrader indisponibile';
  const windows = brokerWindows(instrument.brokerCalendar, bar.t, bar.end);
  if (!windows.length) return 'Candela fuori dal calendario cTrader';
  if (!['H1', 'H4', 'D1'].includes(frame) && !windows.some(row => row.start <= bar.t && row.end >= bar.end)) {
    return 'Candela a cavallo di una chiusura cTrader';
  }
  return null;
}
