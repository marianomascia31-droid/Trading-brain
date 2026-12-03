export const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
export const GRACE = MINUTE;

export const instruments = [
  { id: 'XAU/USD', name: 'Oro', label: 'XAU/USD · metallo spot', market: 'metal', digits: 2 },
  { id: 'SPY', name: 'S&P 500', label: 'SPY · ETF USA', market: 'etf', digits: 2 },
  { id: 'QQQ', name: 'Nasdaq 100', label: 'QQQ · ETF USA', market: 'etf', digits: 2 },
  { id: 'EUR/USD', name: 'EUR/USD', label: 'EUR/USD · forex spot', market: 'fx', digits: 5 }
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
export function nyDate(time) {
  const part = Object.fromEntries(ny.formatToParts(time).map(({ type, value }) => [type, value]));
  return Date.UTC(+part.year, +part.month - 1, +part.day);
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
export function session(market, day) {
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
  const match = typeof value === 'string' && /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}:\d{2})(?:Z)?)?$/.exec(value);
  if (!match || (daily ? match[2] && match[2] !== '00:00:00' : !match[2])) {
    throw new Error('Timestamp Twelve Data non valido');
  }
  const iso = match[1] + 'T' + (match[2] || '00:00:00') + '.000Z';
  const time = Date.parse(iso);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== iso) {
    throw new Error('Data di mercato non valida');
  }
  return time;
}
export function tradingSession(instrument, time) {
  const day = nyDate(time);
  return [session(instrument.market, day), session(instrument.market, day + DAY)]
    .find(item => item && time >= item.start && time < item.end);
}
export function normalizeBars(values, instrument, frame, now) {
  const unique = new Map(), daily = frame === 'D1';
  for (const raw of values) {
    if (!raw || typeof raw !== 'object') throw new Error('Candela non valida');
    const stamp = parseTimestamp(raw.datetime, daily);
    const hours = daily ? session(instrument.market, stamp) : tradingSession(instrument, stamp);
    if (!hours) throw new Error('Candela fuori dalla sessione supportata');
    const t = daily ? hours.start : stamp;
    const end = daily ? hours.end : Math.min(t + frames[frame].ms, hours.end);
    const grid = frame === 'M5' || frame === 'M15' ? frames[frame].ms : MINUTE;
    if (t > now || (!daily && t % grid !== 0)) throw new Error('Orario della candela fuori griglia');
    const [o, h, l, c] = ['open', 'high', 'low', 'close'].map(key => {
      const value = raw[key];
      if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value))) return NaN;
      return Number(value);
    });
    if (![o, h, l, c].every(value => Number.isFinite(value) && value > 0) ||
        h < Math.max(o, c) || l > Math.min(o, c)) throw new Error('Valori OHLC incoerenti');
    const bar = { t, end, o, h, l, c, sourceAt: stamp };
    if (unique.has(t) && !sameBar(unique.get(t), bar)) throw new Error('Candele duplicate in conflitto');
    unique.set(t, bar);
  }
  return [...unique.values()].sort((a, b) => a.t - b.t);
}
export const sameBar = (a, b) => ['t', 'end', 'o', 'h', 'l', 'c'].every(key => a[key] === b[key]);

export function hasGap(instrument, left, right) {
  if (right < left) return true;
  if (right === left) return false;
  const first = nyDate(left), last = nyDate(right) + DAY;
  if ((last - first) / DAY > 370) return true;
  for (let day = first; day <= last; day += DAY) {
    const hours = session(instrument.market, day);
    if (hours && Math.max(left, hours.start) < Math.min(right, hours.end)) return true;
  }
  return false;
}

export function inspectBars(instrument, frame, bars, now) {
  const confirmed = bars.filter(bar => bar.end + GRACE <= now);
  const latest = confirmed.at(-1);
  if (!latest) return { confirmed, message: 'In attesa di una candela confermata' };
  const next = bars.find(bar => bar.t > latest.t);
  const day = nyDate(latest.end);
  let expectedEnd = next?.end;
  if (!expectedEnd) {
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
  return { confirmed, stale, message: stale ? 'Dati obsoleti o barra mancante' :
    marketOpen ? 'Feed aggiornato' : 'Sessione chiusa · ultimo dato disponibile' };
}
