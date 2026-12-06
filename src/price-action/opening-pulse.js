import { volumeField, frames, GRACE, MINUTE, nyDate, parseTimestamp, session } from '../market.js';

const DAY = frames.D1.ms;
const zones = {
  europe: { name: 'Europa', zone: 'Europe/Rome', hour: 9, minute: 0 },
  america: { name: 'USA', zone: 'America/New_York', hour: 9, minute: 30 }
};
const clock = zone => new Intl.DateTimeFormat('en-GB', { timeZone: zone, year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const clocks = Object.fromEntries(Object.values(zones).map(({ zone }) => [zone, clock(zone)]));
function civil(instant, zone) {
  const value = Object.fromEntries(clocks[zone].formatToParts(instant).map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(value.year, value.month - 1, value.day, value.hour, value.minute);
}
const localDay = (instant, zone) => Math.floor(civil(instant, zone) / DAY) * DAY;

export function openingSettings({ dailyLimit = 1 } = {}) {
  if (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 100) throw new RangeError('Limite Opening Pulse da 1 a 100');
  return { dailyLimit };
}

export function openingWindows(instrument, at) {
  return Object.entries(zones).flatMap(([id, { name, zone, hour, minute }]) => {
    if (id === 'europe' && instrument.market === 'etf') return [];
    const day = localDay(at, zone), noon = day + DAY / 2;
    const open = day + (hour * 60 + minute) * MINUTE - (civil(noon, zone) - noon);
    const hours = session(instrument.market, nyDate(open));
    if (!hours || open < hours.start || open >= hours.end) return [];
    return [{ id, name, key: instrument.id + '|' + id + '|' + day, start: open - 3 * MINUTE,
      open, expires: Math.min(open + 45 * MINUTE, hours.end), day }];
  });
}

const number = value => typeof value === 'number' || typeof value === 'string' && /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value) ? Number(value) : NaN;
export function normalizeOpeningMinutes(values, observedAt) {
  const bars = new Map();
  for (const row of values) {
    const t = parseTimestamp(row.datetime);
    const [o, h, l, c] = ['open', 'high', 'low', 'close'].map(key => number(row[key]));
    if (t % MINUTE || t > observedAt || ![o, h, l, c].every(value => Number.isFinite(value) && value > 0) ||
        h < Math.max(o, c) || l > Math.min(o, c)) throw new RangeError('Candela M1 non valida');
    const bar = { t, end: t + MINUTE, o, h, l, c, sourceAt: t, ...volumeField(row) };
    const prior = bars.get(t);
    if (prior && ['o', 'h', 'l', 'c'].some(key => prior[key] !== bar[key])) throw new RangeError('Candele M1 duplicate in conflitto');
    bars.set(t, bar);
  }
  return [...bars.values()].sort((a, b) => a.t - b.t);
}

export function createOpeningBook() {
  return { minutes: {}, conflicts: {}, entries: {}, seen: {}, lastRequestAt: null, error: null };
}
export function ingestOpeningMinutes(book, bars, observedAt) {
  for (const bar of bars) {
    const availableAt = bar.availableAt ?? observedAt;
    if (bar.displayOnly || bar.provisional || ![bar.t, bar.end, bar.o, bar.h, bar.l, bar.c, availableAt].every(Number.isFinite) ||
        bar.t % MINUTE || bar.end - bar.t !== MINUTE || bar.end + GRACE > availableAt || availableAt > observedAt ||
        bar.l <= 0 || bar.h < Math.max(bar.o, bar.c) || bar.l > Math.min(bar.o, bar.c)) continue;
    const previous = book.minutes[bar.t];
    if (previous && ['o', 'h', 'l', 'c'].some(key => previous[key] !== bar[key])) {
      book.conflicts[bar.t] ??= observedAt;
    } else if (!previous) book.minutes[bar.t] = { ...bar, availableAt };
  }
  const oldest = observedAt - 3 * DAY;
  for (const list of [book.minutes, book.conflicts]) for (const value of Object.keys(list)) if (+value < oldest) delete list[value];
  return book;
}

// Shared with a future order-intent adapter. Present analyses do not call this admission function.
export function recordOpeningEntry(book, instrument, id, at, config, validated = false) {
  if (!validated || typeof id !== 'string' || !id || !Number.isFinite(at)) return false;
  const ready = openingContext(book, instrument, at, config).windows.some(window =>
    window.status === 'forming' && at >= window.open && at < window.expires);
  if (!ready) return false;
  const day = localDay(at, 'Europe/Rome'), key = instrument.id + '|' + day;
  if (book.seen[key]?.includes(id)) return false;
  if ((book.entries[key] ?? 0) >= openingSettings(config).dailyLimit) return false;
  book.entries[key] = (book.entries[key] ?? 0) + 1;
  (book.seen[key] ??= []).push(id);
  return true;
}

export function openingContext(book, instrument, at, settings) {
  const config = openingSettings(settings), day = localDay(at, 'Europe/Rome');
  const used = book?.entries[instrument.id + '|' + day] ?? 0;
  const windows = openingWindows(instrument, at).map(window => {
    const times = [0, 1, 2].map(index => window.start + index * MINUTE);
    const invalidated = times.some(t => book?.conflicts[t] <= at);
    const candles = times.map(t => {
      const row = book?.minutes[t], conflict = book?.conflicts[t];
      return row?.availableAt <= at && !(conflict <= at) ? row : null;
    });
    const covered = candles.filter(Boolean).length;
    const range = covered === 3 && at >= window.open ? {
      high: Math.max(...candles.map(row => row.h)), low: Math.min(...candles.map(row => row.l)),
      observedAt: Math.max(...candles.map(row => row.availableAt))
    } : null;
    const status = at >= window.expires ? 'expired' : at < window.open + GRACE ? 'waiting' :
      invalidated ? 'invalidated' : used >= config.dailyLimit ? 'limit' : range ? 'forming' : 'insufficient';
    const issue = invalidated ? 'Revisione M1 in conflitto · range invalidato' : !range ? 'Dati M1 insufficienti per il range di tre minuti' : null;
    const reason = status === 'expired' ? ['Finestra preliminare scaduta', issue].filter(Boolean).join(' · ') :
      status === 'limit' ? 'Limite giornaliero raggiunto' : ['invalidated', 'insufficient'].includes(status) ? issue : null;
    return { ...window, range, status, covered, reason };
  });
  const window = windows.find(row => at >= row.start && at < row.expires) ?? windows.filter(row => row.open <= at).at(-1) ?? windows[0];
  return { id: 'opening-pulse', version: 'opening-pulse/context-1', status: window?.status ?? 'closed', window, windows,
    dailyLimit: config.dailyLimit, used, error: book?.error ?? null,
    satisfied: window?.range ? ['Tre minuti consecutivi confermati prima dell’apertura'] : [],
    missing: [...(window?.range ? [] : ['Range M1 confermato']),
      'Condizioni validate di direzione, trigger, invalidazione, stop e target'],
    execution: { score: null, stop: null, target: null, enabled: false } };
}

export function nextOpeningRequest(book, instrument, now) {
  if (book?.error?.retryAt > now || book?.lastRequestAt != null && now - book.lastRequestAt < 3 * MINUTE) return null;
  const active = openingWindows(instrument, now).find(row => now >= row.open + GRACE && now < row.expires);
  if (!active || (book?.attempts?.[active.key] ?? 0) >= 3 || openingContext(book, instrument, now).windows.find(row => row.key === active.key)?.range) return null;
  return active;
}
