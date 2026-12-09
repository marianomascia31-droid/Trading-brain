import { PERIODS } from './protocol.js';

export const SYMBOLS = Object.freeze({
  'XAU/USD': ['XAUUSD', 'GOLD'],
  USA500: ['USA500', 'US500', 'SPX500', 'SP500'],
  US100: ['US100', 'NAS100', 'USTEC', 'NDX100'],
  US30: ['US30', 'USA30', 'DJ30', 'DJI30'],
  GER40: ['GER40', 'DE40', 'DAX40', 'DEU40']
});
export const PERIOD_MS = Object.freeze({ M1: 60_000, M5: 300_000, M15: 900_000, H1: 3_600_000, H4: 14_400_000, D1: 86_400_000 });
export function integer(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^-?\d+$/.test(value))) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}
const positive = value => { const n = integer(value); return n > 0 ? n : null; };
const normalize = name => String(name).toUpperCase().replace(/[^A-Z0-9]/g, '');

export function mapSymbols(list, overrides = {}) {
  const resolved = {};
  for (const [name, aliases] of Object.entries(SYMBOLS)) {
    const matches = list.filter(row => row.enabled !== false && positive(row.symbolId) &&
      (overrides[name] ? row.symbolName === overrides[name] : aliases.includes(normalize(row.symbolName))));
    if (matches.length === 1) resolved[name] = matches[0];
  }
  return resolved;
}

function timezone(value) {
  if (typeof value !== 'string') return null;
  try { return new Intl.DateTimeFormat('en', { timeZone: value }).resolvedOptions().timeZone; }
  catch { return null; }
}

export function symbolDetails(row, light, assets) {
  const digits = integer(row.digits), lot = positive(row.lotSize), zone = timezone(row.scheduleTimeZone);
  const schedule = (row.schedule ?? []).map(item => ({ from: integer(item.startSecond), to: integer(item.endSecond) }));
  const validSchedule = schedule.length && schedule.every(x => x.from >= 0 && x.from !== null && x.to > x.from && x.to <= 604800);
  const holidays = (row.holiday ?? []).map(item => ({ day: integer(item.holidayDate),
    zone: timezone(item.scheduleTimeZone), annual: item.isRecurring === true,
    from: integer(item.startSecond) ?? 0, to: integer(item.endSecond) ?? 86400 }));
  const calendar = zone && validSchedule && holidays.every(x => x.zone && x.day > 0 && x.from >= 0 && x.to > x.from && x.to <= 86400) ?
    { zone, schedule, holidays } : null;
  return { brokerName: String(light.symbolName).slice(0, 60), digits: digits >= 0 && digits <= 8 && digits !== null ? digits : null,
    tickSize: digits >= 0 && digits <= 8 && digits !== null ? 10 ** -digits : null,
    tickSizeKind: 'incremento teorico desunto dalle cifre', contractSize: lot ? lot / 100 : null,
    minUnits: positive(row.minVolume) ? Number(row.minVolume) / 100 : null,
    stepUnits: positive(row.stepVolume) ? Number(row.stepVolume) / 100 : null,
    minLot: lot && positive(row.minVolume) ? Number(row.minVolume) / lot : null,
    lotStep: lot && positive(row.stepVolume) ? Number(row.stepVolume) / lot : null,
    quoteCurrency: assets.get(positive(light.quoteAssetId)) ?? null,
    commission: typeof row.commissionType === 'number' || typeof row.commissionType === 'string' ?
      { type: row.commissionType, rawRate: integer(row.preciseTradingCommissionRate) } : null,
    leverageId: positive(row.leverageId), calendar };
}

function decodeBar(row, frame) {
  const start = positive(row?.utcTimestampInMinutes), low = positive(row?.low);
  if (!start || !low) throw new Error('Trendbar cTrader non valida');
  const deltas = [row.deltaOpen, row.deltaHigh, row.deltaClose].map(value => integer(value ?? 0));
  if (deltas.some(x => x === null || x < 0)) throw new Error('Trendbar cTrader non valida');
  const sourceAt = start * 60_000, duration = PERIOD_MS[frame];
  // The documented timestamp is the opening tick minute. Normalize the minute buckets to UTC.
  const t = ['M1', 'M5', 'M15'].includes(frame) ? Math.floor(sourceAt / duration) * duration : sourceAt;
  const [o, h, c] = deltas.map(delta => (low + delta) / 100000);
  const l = low / 100000, volume = integer(row.volume);
  if (h < Math.max(o, c)) throw new Error('OHLC cTrader incoerente');
  return { t, sourceAt, end: t + duration, o, h, l, c, ...(volume !== null && volume >= 0 ? { volume } : {}) };
}

export function decodeBars(raw, frame, from, to, { preserveValid = false } = {}) {
  if (!Object.hasOwn(PERIODS, frame) || !Array.isArray(raw)) throw new Error('Serie demo non valida');
  const unique = new Map(), disputed = new Set();
  let rejected = 0;
  for (const row of raw) {
    try {
      const bar = decodeBar(row, frame);
      if (bar.sourceAt < from || bar.sourceAt >= to || disputed.has(bar.t)) continue;
      const previous = unique.get(bar.t);
      if (previous && ['o', 'h', 'l', 'c'].some(key => previous[key] !== bar[key])) {
        unique.delete(bar.t);
        disputed.add(bar.t);
        throw new Error('Trendbar cTrader in conflitto');
      }
      if (!previous) unique.set(bar.t, bar);
    } catch (error) {
      if (!preserveValid) throw error;
      rejected++;
    }
  }
  const bars = [...unique.values()].sort((a, b) => a.t - b.t);
  return preserveValid ? { bars, rejected } : bars;
}

export function updateQuote(previous, event, receivedAt) {
  const at = integer(event.timestamp);
  if (!(at > 0) || at > receivedAt + 5000) return previous;
  const bid = positive(event.bid), ask = positive(event.ask);
  const next = { ...previous };
  if (bid && at >= (previous?.bidAt ?? 0)) { next.bid = bid / 100000; next.bidAt = at; }
  if (ask && at >= (previous?.askAt ?? 0)) { next.ask = ask / 100000; next.askAt = at; }
  if (next.bidAt === previous?.bidAt && next.askAt === previous?.askAt && next.bid === previous?.bid && next.ask === previous?.ask) return previous;
  if (!next.bid || !next.ask || next.bid > next.ask) return next.bid > next.ask ? previous : next;
  return { ...next, spread: next.ask - next.bid, at: Math.min(next.bidAt, next.askAt),
    latencyMs: Math.max(0, receivedAt - at), receivedAt };
}

export function money(value, digits) {
  const amount = integer(value), scale = integer(digits);
  return amount !== null && scale !== null && scale >= 0 && scale <= 12 ? amount / 10 ** scale : null;
}
