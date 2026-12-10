import { brokerNextClose, brokerWindows, isBrokerCoarse } from './broker/calendar.js';
export const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
export const GRACE = MINUTE;

export const instruments = [
  { id: 'XAU/USD', name: 'Oro', label: 'XAU/USD · metallo spot', market: 'metal', digits: 2 },
  { id: 'SPY', name: 'S&P 500', label: 'SPY · ETF USA', market: 'etf', digits: 2 },
  { id: 'QQQ', name: 'Nasdaq 100', label: 'QQQ · ETF USA', market: 'etf', digits: 2 },
  { id: 'EUR/USD', name: 'Euro / Dollaro', label: 'EUR/USD · forex spot', market: 'fx', digits: 5 },
  ...Object.entries({ USA500: 'S&P 500', US100: 'Nasdaq 100', US30: 'Dow Jones', GER40: 'DAX' })
    .map(([id, name]) => ({ id, name, label: id + ' · CFD demo', market: 'cfd', digits: 2, brokerOnly: true })),
  ...Object.entries({ 'GBP/USD': 'Sterlina / Dollaro', 'USD/JPY': 'Dollaro / Yen', 'USD/CHF': 'Dollaro / Franco svizzero',
    'AUD/USD': 'Dollaro australiano / Dollaro', 'USD/CAD': 'Dollaro / Dollaro canadese', 'XAG/USD': 'Argento' })
    .map(([id, name]) => ({ id, name, label: id + ' · cTrader demo', market: id === 'XAG/USD' ? 'metal' : 'fx',
      digits: id === 'USD/JPY' || id === 'XAG/USD' ? 3 : 5, brokerOnly: true }))
];
export const frames = {
  M5: { api: '5min', ms: 5 * MINUTE },
  M15: { api: '15min', ms: 15 * MINUTE },
  H1: { api: '1h', ms: HOUR },
  H4: { api: '4h', ms: 4 * HOUR },
  D1: { api: '1day', ms: DAY }
};
export const instrumentFor = id => instruments.find(item => item.id === id);
export const seriesKey = (id, frame) => id + '|' + frame;

const ny = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'
});
const dateCache = new Map(), sessionCache = new Map();
function cacheValue(map, key, value, limit) {
  if (map.size >= limit) map.delete(map.keys().next().value);
  map.set(key, value);
  return value;
}

export function nyDate(time) {
  if (dateCache.has(time)) return dateCache.get(time);
  const part = Object.fromEntries(ny.formatToParts(time).map(({ type, value }) => [type, value]));
  return cacheValue(dateCache, time, Date.UTC(+part.year, +part.month - 1, +part.day), 8192);
}
const nyHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' });
function wall(day, minutes) {
  const offset = 12 - Number(nyHour.format(day + 12 * HOUR));
  return day + offset * HOUR + minutes * MINUTE;
}
const weekday = day => new Date(day).getUTCDay();
const lastMondayOfMay = year => {
  const end = Date.UTC(year, 4, 31);
  return end - ((weekday(end) + 6) % 7) * DAY;
};
const nth = (year, month, day, n) => {
  const first = Date.UTC(year, month, 1);
  return first + ((day - weekday(first) + 7) % 7 + (n - 1) * 7) * DAY;
};
function observed(day, saturday = true) {
  if (weekday(day) === 0) return day + DAY;
  return weekday(day) === 6 && saturday ? day - DAY : day;
}
function goodFriday(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - c % 4) % 7;
  const m = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114;
  return Date.UTC(year, Math.floor(m / 31) - 1, m % 31 - 1);
}
export function session(market, day, instrument) {
  if (instrument?.brokerSource) {
    const rows = brokerWindows(instrument.brokerCalendar, day, day + DAY);
    return rows.length ? { start: Math.max(day, rows[0].start), end: Math.min(day + DAY, rows.at(-1).end) } : null;
  }
  const key = market + '|' + day;
  const hours = sessionCache.has(key) ? sessionCache.get(key) :
    cacheValue(sessionCache, key, calculateSession(market, day), 1024);
  return hours && { ...hours };
}
function calculateSession(market, day) {
  const dow = weekday(day);
  if (!dow || dow === 6) return null;
  if (market !== 'etf') {
    return { start: wall(day - DAY, market === 'metal' ? 1080 : 1020), end: wall(day, 1020) };
  }
  const date = new Date(day), y = date.getUTCFullYear();
  const thanksgiving = nth(y, 10, 4, 4);
  const july = Date.UTC(y, 6, 4), christmas = Date.UTC(y, 11, 25);
  const holidays = [
    observed(Date.UTC(y, 0, 1), false), nth(y, 0, 1, 3), nth(y, 1, 1, 3),
    goodFriday(y), lastMondayOfMay(y),
    observed(july), nth(y, 8, 1, 1), thanksgiving, observed(christmas)
  ];
  if (y >= 2022) holidays.push(observed(Date.UTC(y, 5, 19)));
  if (holidays.includes(day)) return null;
  const early = day === thanksgiving + DAY || (day === july - DAY && weekday(july) >= 2 && weekday(july) <= 5) || day === christmas - DAY;
  return { start: wall(day, 570), end: wall(day, early ? 780 : 960) };
}

export function parseTimestamp(value, daily = false) {
  const match = typeof value === 'string' &&
    /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}:\d{2})(\.\d{3})?(Z|[+-]\d{2}:\d{2})?)?$/.exec(value);
  if (!match || (daily ? (match[2] && match[2] !== '00:00:00' || match[3] && match[3] !== '.000') : !match[2])) {
    throw new Error('Timestamp Twelve Data non valido');
  }
  const clock = match[1] + 'T' + (match[2] || '00:00:00');
  const iso = clock + (match[3] || '.000') + 'Z';
  const wallTime = Date.parse(iso);
  if (!Number.isFinite(wallTime) || new Date(wallTime).toISOString() !== iso) {
    throw new Error('Data di mercato non valida');
  }
  // With the Twelve Data intraday request in UTC, timestamps without an offset are UTC.
  const instant = match[4] && match[4] !== 'Z' ? Date.parse(clock + (match[3] || '') + match[4]) : wallTime;
  if (!Number.isFinite(instant)) throw new Error('Offset Twelve Data non valido');
  return daily ? wallTime : instant;
}
export function tradingSession(instrument, time) {
  if (instrument.brokerSource) return brokerWindows(instrument.brokerCalendar, time, time + 1)[0];
  const day = nyDate(time);
  return [session(instrument.market, day), session(instrument.market, day + DAY)]
    .find(item => item && time >= item.start && time < item.end);
}
const OUTSIDE_SESSION = 'Candela fuori dalla sessione supportata';
const CONFLICT = 'Candele duplicate in conflitto';

export function sessionExclusionCategory(instrument, time, reason) {
  if (!Number.isFinite(time)) return '';
  if (reason === 'Candela a cavallo di una chiusura cTrader') return 'sovrapposizione_sessione_ctrader';
  if (reason === 'Candela fuori dal calendario cTrader') return 'fuori_calendario_ctrader';
  if (reason === OUTSIDE_SESSION) {
    if (tradingSession(instrument, time)) return 'orario_supportato_da_verificare';
    if (instrument.market !== 'metal') return 'fuori_calendario';
    const day = nyDate(time);
    return weekday(day) >= 1 && weekday(day) <= 4 && time >= wall(day, 1020) && time < wall(day, 1080) ?
      'pausa_giornaliera_New_York' : 'chiusura_settimanale_New_York';
  }
  if (reason === 'Candela XAU/USD a cavallo della pausa o della chiusura') return 'attraversa_chiusura';
  if (reason === 'Orario della candela fuori griglia') return 'fuori_griglia';
  if (reason === 'Data D1 del provider su un calendario diverso da New York') return 'timezone_D1';
  return '';
}


export function volumeField(raw) {
  const value = raw.volume;
  const volume = typeof value === 'string' && value.trim() !== '' || typeof value === 'number' ? Number(value) : NaN;
  return Number.isFinite(volume) && volume >= 0 ? { volume } : {};
}

function readBar(raw, instrument, frame, now, exchangeTimezone) {
  if (!raw || typeof raw !== 'object') throw new Error('Candela non valida');
  const daily = frame === 'D1';
  const stamp = parseTimestamp(raw.datetime, daily);
  const hours = daily ? session(instrument.market, stamp) : tradingSession(instrument, stamp);
  const nominalEnd = stamp + frames[frame].ms;
  const uncertainDaily = daily && instrument.market === 'metal' && exchangeTimezone &&
    !['America/New_York', 'US/Eastern'].includes(exchangeTimezone);
  const t = daily && hours && !uncertainDaily ? hours.start : stamp;
  const grid = frame === 'M5' || frame === 'M15' ? frames[frame].ms : MINUTE;
  if (t > now) throw new Error('Orario della candela nel futuro');
  const reason = !daily && t % grid !== 0 ? 'Orario della candela fuori griglia' : !hours ? OUTSIDE_SESSION :
    uncertainDaily ? 'Data D1 del provider su un calendario diverso da New York' :
    !daily && instrument.market === 'metal' && nominalEnd > hours.end ?
      'Candela XAU/USD a cavallo della pausa o della chiusura' : null;
  const end = reason ? nominalEnd : daily ? hours.end : Math.min(nominalEnd, hours.end);
  const [o, h, l, c] = ['open', 'high', 'low', 'close'].map(key => {
    const value = raw[key];
    if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value))) return NaN;
    return Number(value);
  });
  if (![o, h, l, c].every(value => Number.isFinite(value) && value > 0) ||
      h < Math.max(o, c) || l > Math.min(o, c)) throw new Error('Valori OHLC incoerenti');
  return { bar: { t, end, o, h, l, c, sourceAt: stamp, ...volumeField(raw) }, reason };
}

// Strict normalizer for callers that require the entire input to be operationally compatible.
export function normalizeBars(values, instrument, frame, now) {
  const unique = new Map();
  for (const raw of values) {
    const { bar, reason } = readBar(raw, instrument, frame, now);
    if (reason) throw new Error(reason);
    if (unique.has(bar.t) && !sameBar(unique.get(bar.t), bar)) throw new Error(CONFLICT);
    unique.set(bar.t, bar);
  }
  return [...unique.values()].sort((a, b) => a.t - b.t);
}

export function classifyFeedBars(values, instrument, frame, now, exchangeTimezone) {
  const unique = new Map(), conflicts = new Set(), reasons = {};
  let rejected = 0;
  const count = reason => { reasons[reason] = (reasons[reason] ?? 0) + 1; };
  for (const raw of values) {
    try {
      const row = readBar(raw, instrument, frame, now, exchangeTimezone);
      const stamp = row.bar.sourceAt;
      if (conflicts.has(stamp)) {
        count(CONFLICT);
        rejected++;
        continue;
      }
      const previous = unique.get(stamp);
      if (previous && !sameBar(previous.bar, row.bar)) {
        conflicts.add(stamp);
        unique.delete(stamp);
        count(CONFLICT);
        rejected += 2;
      } else {
        unique.set(stamp, row);
      }
    } catch (error) {
      count(error.message);
      rejected++;
    }
  }
  const rows = [...unique.values()].sort((a, b) => a.bar.t - b.bar.t);
  for (const row of rows) if (row.reason) count(row.reason);
  const displayBars = rows.map(({ bar, reason }) => !reason ? bar : {
    ...bar, displayOnly: true, exclusion: reason,
    ...(frame === 'D1' ? { dateLabel: new Date(bar.sourceAt).toISOString().slice(0, 10) } : {})
  });
  return {
    bars: rows.filter(row => !row.reason).map(row => row.bar),
    displayBars,
    validation: { displayOnly: rows.filter(row => row.reason).length, rejected, reasons,
      blocked: Boolean(rejected || rows.at(-1)?.reason) }
  };
}
export const sameBar = (a, b) => ['t', 'end', 'o', 'h', 'l', 'c'].every(key => a[key] === b[key]);

export function hasGap(instrument, left, right) {
  if (right < left) return true;
  if (right === left) return false;
  if (instrument.brokerSource) {
    if (!instrument.brokerCalendar || right - left > 370 * DAY) return true;
    return brokerWindows(instrument.brokerCalendar, left, right).length > 0;
  }
  const first = nyDate(left), last = nyDate(right) + DAY;
  if ((last - first) / DAY > 370) return true;
  for (let day = first; day <= last; day += DAY) {
    const hours = session(instrument.market, day);
    if (hours && Math.max(left, hours.start) < Math.min(right, hours.end)) return true;
  }
  return false;
}

export function inspectBars(instrument, frame, bars, now) {
  const confirmed = bars.filter(bar => !bar.displayOnly && !bar.provisional &&
    bar.end + GRACE <= now && (!instrument.brokerSource || !Number.isFinite(bar.availableAt) || bar.availableAt <= now));
  const latest = confirmed.at(-1);
  if (!latest) return { confirmed, message: 'In attesa di una candela confermata' };
  const next = bars.find(bar => !bar.displayOnly && bar.t > latest.t &&
    (!instrument.brokerSource || bar.t <= now && (!Number.isFinite(bar.availableAt) || bar.availableAt <= now)));
  const day = nyDate(latest.end);
  let expectedEnd = next?.end;
  if (!expectedEnd && instrument.brokerSource) {
    expectedEnd = brokerNextClose(instrument.brokerCalendar, latest, frames[frame]?.ms ?? MINUTE, isBrokerCoarse(frame));
  } else if (!expectedEnd) {
    for (let offset = 0; offset < 8; offset++) {
      const hours = session(instrument.market, day + offset * DAY);
      if (!hours || hours.end <= latest.end) continue;
      const start = Math.max(latest.end, hours.start);
      expectedEnd = frame === 'D1' ? hours.end : Math.min(start + frames[frame].ms, hours.end);
      break;
    }
  }
  const stale = Boolean(expectedEnd && expectedEnd + GRACE <= now);
  const marketOpen = Boolean(tradingSession(instrument, now));
  return { confirmed, stale, expectedEnd, message: stale ? 'Dati obsoleti o barra mancante' :
    marketOpen ? 'Feed aggiornato' : 'Sessione chiusa · ultimo dato disponibile' };
}
