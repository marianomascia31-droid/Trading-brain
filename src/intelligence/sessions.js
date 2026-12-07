import { MINUTE, nyDate, session, tradingSession } from '../market.js';

const DAY = 1440 * MINUTE;
const definitions = [
  { id: 'asia', label: 'Asia', zone: 'Asia/Tokyo', from: 540, to: 1080 },
  { id: 'london', label: 'Londra', zone: 'Europe/London', from: 480, to: 1020 },
  { id: 'newYork', label: 'New York', zone: 'America/New_York', from: 480, to: 1020 }
];
const formatters = new Map(definitions.map(({ zone }) => [zone, new Intl.DateTimeFormat('en-GB', {
  timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
})]));

function localClock(zone, time) {
  const part = Object.fromEntries(formatters.get(zone).formatToParts(time).map(({ type, value }) => [type, value]));
  return Date.UTC(+part.year, +part.month - 1, +part.day, +part.hour, +part.minute);
}
function wall(zone, date, minuteOfDay) {
  const noon = date + 720 * MINUTE;
  return date + minuteOfDay * MINUTE - (localClock(zone, noon) - noon);
}

const calendar = new Map();
function windows(definition, hours) {
  const key = [definition.zone, hours.start, hours.end].join('|');
  if (calendar.has(key)) return calendar.get(key);
  const first = Math.floor(localClock(definition.zone, hours.start) / DAY) * DAY;
  const last = Math.floor(localClock(definition.zone, hours.end - 1) / DAY) * DAY;
  const result = [];
  for (let day = first; day <= last; day += DAY) {
    const start = Math.max(hours.start, wall(definition.zone, day, definition.from));
    const end = Math.min(hours.end, wall(definition.zone, day, definition.to));
    if (start < end) result.push({ start, end });
  }
  if (calendar.size >= 1024) calendar.delete(calendar.keys().next().value);
  calendar.set(key, result);
  return result;
}

function range(bars, hours, asOf, resolved = true) {
  let high = null, low = null, count = 0, borderBars = 0, cursor = hours.start, hasGap = false;
  const elapsedEnd = Math.min(hours.end, asOf);
  if (resolved) for (const bar of bars) {
    if (bar.end <= hours.start || bar.t >= elapsedEnd) continue;
    if (bar.t < hours.start || bar.end > hours.end) { borderBars++; continue; }
    hasGap ||= bar.t !== cursor;
    cursor = bar.end;
    high = high === null ? bar.h : Math.max(high, bar.h);
    low = low === null ? bar.l : Math.min(low, bar.l);
    count++;
  }
  const closed = asOf >= hours.end;
  return { ...hours, high, low, range: high === null ? null : high - low, count, borderBars,
    closed, complete: resolved && closed && !hasGap && borderBars === 0 && cursor === hours.end,
    status: !resolved ? 'unresolved' : asOf < hours.start ? 'upcoming' : !count ? 'unavailable' :
      closed && !hasGap && !borderBars && cursor === hours.end ? 'complete' : 'partial' };
}

export function measureSessions(bars, instrument, frame, asOf) {
  const latest = bars.at(-1);
  // When the market is closed, retain the last observed trading day.
  const current = tradingSession(instrument, asOf) ?? (latest && tradingSession(instrument, latest.t));
  if (!current) return { currentTradingDay: null, previousTradingDay: null, named: [] };
  const day = nyDate(current.end - 1);
  let previous;
  for (let back = 1; back <= 8 && !previous; back++) previous = session(instrument.market, day - back * DAY, instrument);
  const named = definitions.map(definition => {
    const today = windows(definition, current).map(hours => range(bars, hours, asOf, frame !== 'D1'));
    const yesterday = previous ? windows(definition, previous).map(hours => range(bars, hours, asOf, frame !== 'D1')) : [];
    return { id: definition.id, label: definition.label, timezone: definition.zone, current: today,
      previous: yesterday, latestCompleted: [...yesterday, ...today].filter(item => item.complete).at(-1) ?? null,
      active: today.some(item => item.start <= asOf && asOf < item.end) };
  });
  const result = { currentTradingDay: range(bars, current, asOf),
    previousTradingDay: previous ? range(bars, previous, asOf) : null, named };
  result.previousSession = named.flatMap(item => [...item.previous, ...item.current]
    .filter(window => window.closed).map(window => ({ ...window, id: item.id, label: item.label })))
    .sort((a, b) => a.end - b.end).at(-1) ?? null;
  return result;
}
