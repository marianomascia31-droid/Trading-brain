const DAY = 86_400_000, WEEK = 7 * DAY;
const calendarCache = new WeakMap(), closeCache = new WeakMap(), formatters = new Map();

function localDate(utc, zone) {
  if (zone === 'UTC' || zone === 'Etc/UTC') return Math.floor(utc / 1000) * 1000;
  if (!formatters.has(zone)) formatters.set(zone, new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric',
    minute: 'numeric', second: 'numeric', hourCycle: 'h23'
  }));
  const parts = Object.fromEntries(formatters.get(zone).formatToParts(utc).map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}
function wallUtc(local, zone, latest) {
  // Around DST a wall time can be ambiguous or nonexistent. Use the conservative
  // edge of both interpretations: shrink open sessions, expand marked closures.
  const offsets = [local - DAY, local, local + DAY].map(at => localDate(at, zone) - at);
  const candidates = [...new Set(offsets.map(offset => local - offset))];
  const exact = candidates.filter(at => localDate(at, zone) === local);
  return (latest ? Math.max : Math.min)(...(exact.length ? exact : candidates));
}
function mergeWindows(rows) {
  const merged = [];
  for (const row of rows.sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && row.start <= last.end) last.end = Math.max(last.end, row.end);
    else merged.push({ ...row });
  }
  return merged;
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
    start: wallUtc(sunday + from * 1000, calendar.zone, true), end: wallUtc(sunday + to * 1000, calendar.zone, false)
  })).filter(item => item.end > item.start);
  const year = new Date(sunday).getUTCFullYear();
  for (const holiday of calendar.holidays ?? []) {
    const date = new Date(holiday.day * DAY);
    const candidates = holiday.annual ? [year - 1, year, year + 1].map(y =>
      Date.UTC(y, date.getUTCMonth(), date.getUTCDate())).filter(t => new Date(t).getUTCMonth() === date.getUTCMonth()) : [date.getTime()];
    for (const at of candidates) {
      if (at < sunday - 9 * DAY || at > sunday + WEEK + 2 * DAY) continue;
      const from = wallUtc(at + holiday.from * 1000, holiday.zone, false);
      const to = wallUtc(at + holiday.to * 1000, holiday.zone, true);
      if (to > from) rows = clip(rows, from, to);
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
  for (let week = sunday - WEEK; week <= to + DAY; week += WEEK) {
    for (const row of weekWindows(calendar, week)) if (row.start < to && row.end > from) rows.push(row);
  }
  return mergeWindows(rows);
}

export const isBrokerCoarse = frame => ['H1', 'H4', 'D1'].includes(frame);

// A native opening tick establishes that the preceding bucket cannot still be open.
// Without that evidence, wait at least the nominal duration, including a fall-back transition.
export function brokerNominalEnd(calendar, start, duration) {
  const ordinary = start + duration;
  if (!calendar) return ordinary;
  const wallStart = localDate(start, calendar.zone);
  return Math.max(ordinary, wallUtc(wallStart + duration, calendar.zone, true) + start % 1000);
}

export function brokerNextClose(calendar, latest, duration, coarse) {
  if (!calendar) return null;
  let cache = closeCache.get(calendar);
  if (!cache) { cache = new Map(); closeCache.set(calendar, cache); }
  const key = latest.end + '|' + duration + '|' + Boolean(coarse);
  if (cache.has(key)) return cache.get(key);
  const close = nextClose(calendar, latest.end, duration, coarse);
  if (cache.size >= 24_000) cache.clear();
  cache.set(key, close);
  return close;
}

function nextClose(calendar, end, duration, coarse) {
  for (const window of brokerWindows(calendar, end, end + 8 * DAY)) {
    const next = Math.max(end, window.start);
    if (coarse) return brokerNominalEnd(calendar, next, duration);
    const start = Math.ceil(next / duration) * duration;
    if (start + duration <= window.end) return start + duration;
  }
  return null;
}

export function brokerClosingBars(instrument, frame, rows, trustSuccessors = true) {
  if (!isBrokerCoarse(frame) || !instrument.brokerCalendar) return rows;
  const calendar = instrument.brokerCalendar;
  return rows.map((bar, index) => {
    const nominal = brokerNominalEnd(calendar, bar.t, bar.end - bar.t);
    const next = rows[index + 1];
    const start = next?.sourceAt ?? next?.t;
    const transition = trustSuccessors && !bar.displayOnly && !next?.displayOnly && start > bar.t && start <= nominal &&
      brokerWindows(calendar, start, start + 60_000).length > 0;
    return transition && start < nominal ? { ...bar, end: start, closedByNextAt: start } : { ...bar, end: nominal };
  });
}

export function brokerCalendarLabel(instrument) {
  const info = instrument?.brokerCalendarInfo;
  if (instrument?.brokerCalendar) {
    const { zone, schedule, holidays } = instrument.brokerCalendar;
    return zone + ' · ' + schedule.length + ' intervalli settimanali · ' + (holidays?.length ?? 0) + ' festività';
  }
  if (info?.status === 'error') return 'Errore acquisizione calendario cTrader · ' + info.detail;
  if (info?.status === 'invalid') return 'Calendario cTrader incompatibile · ' + info.detail;
  if (info?.status === 'missing') return 'Calendario cTrader assente · ' + info.detail;
  return 'Calendario cTrader indisponibile';
}

export function brokerBarStatus(instrument, frame, bar) {
  if (!instrument.brokerCalendar) return brokerCalendarLabel(instrument);
  const windows = brokerWindows(instrument.brokerCalendar, bar.t, bar.end);
  if (!windows.length) return 'Candela fuori dal calendario cTrader';
  if (!isBrokerCoarse(frame) && !windows.some(row => row.start <= bar.t && row.end >= bar.end)) {
    // At a session boundary a native bucket can contain a partial session. Accept it only
    // with an opening tick inside the single active fragment. Its nominal end stays unchanged.
    const window = windows.length === 1 ? windows[0] : null;
    if (!window || !Number.isFinite(bar.sourceAt) || bar.sourceAt < bar.t || bar.sourceAt >= bar.end ||
        bar.sourceAt >= window.end || bar.sourceAt + 60_000 <= window.start) {
      return 'Candela a cavallo di una chiusura cTrader';
    }
  }
  return null;
}
