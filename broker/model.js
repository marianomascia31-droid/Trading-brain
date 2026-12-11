import { PERIODS } from './protocol.js';

export const SYMBOLS = Object.freeze({
  'XAU/USD': ['XAUUSD', 'GOLD'],
  USA500: ['USA500', 'US500', 'SPX500', 'SP500'],
  US100: ['US100', 'NAS100', 'USTEC', 'NDX100'],
  US30: ['US30', 'USA30', 'DJ30', 'DJI30'],
  GER40: ['GER40', 'DE40', 'DAX40', 'DEU40'],
  'EUR/USD': ['EURUSD'], 'GBP/USD': ['GBPUSD'], 'USD/JPY': ['USDJPY'], 'USD/CHF': ['USDCHF'],
  'AUD/USD': ['AUDUSD'], 'USD/CAD': ['USDCAD'], 'XAG/USD': ['XAGUSD', 'SILVER']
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

// Windows IDs used by trading platforms. IANA equivalents follow CLDR's global mapping.
const WINDOWS_ZONES = Object.freeze({
  'eastern standard time': 'America/New_York', 'central standard time': 'America/Chicago',
  'gmt standard time': 'Europe/London', 'greenwich standard time': 'Atlantic/Reykjavik',
  'w. europe standard time': 'Europe/Berlin', 'central europe standard time': 'Europe/Budapest',
  'central european standard time': 'Europe/Warsaw', 'romance standard time': 'Europe/Paris',
  'e. europe standard time': 'Europe/Chisinau', 'gtb standard time': 'Europe/Bucharest',
  'fle standard time': 'Europe/Kyiv', 'aus eastern standard time': 'Australia/Sydney',
  'south africa standard time': 'Africa/Johannesburg'
});
const DAY_SECONDS = 86400, WEEK_SECONDS = 7 * DAY_SECONDS;

function timezone(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const name = value.trim(), key = name.toLowerCase();
  const fixed = /^(?:utc|gmt)([+-])(\d{1,2})(?::00)?$/i.exec(name);
  const zone = fixed && Number(fixed[2]) <= 14 ?
    'Etc/GMT' + (Number(fixed[2]) ? (fixed[1] === '+' ? '-' : '+') + Number(fixed[2]) : '') :
    Object.hasOwn(WINDOWS_ZONES, key) ? WINDOWS_ZONES[key] : name;
  try {
    return new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone;
  } catch { return null; }
}

export function symbolCalendar(row) {
  const absent = detail => ({ calendar: null, calendarInfo: { status: 'missing', detail } });
  const invalid = detail => ({ calendar: null, calendarInfo: { status: 'invalid', detail } });
  if (!row) return absent('Dettaglio strumento assente dalla risposta Open API');
  if (row.schedule == null || Array.isArray(row.schedule) && !row.schedule.length) return absent('Intervalli settimanali assenti');
  if (row.scheduleTimeZone == null || row.scheduleTimeZone === '') return absent('Fuso delle sessioni assente');
  const zone = timezone(row.scheduleTimeZone);
  if (!zone) return invalid('Fuso delle sessioni non riconosciuto');
  if (!Array.isArray(row.schedule)) return invalid('Formato degli intervalli settimanali non valido');
  const schedule = row.schedule.map(item => ({ from: integer(item?.startSecond), to: integer(item?.endSecond) }))
    .sort((a, b) => a.from - b.from || a.to - b.to);
  if (schedule.some(({ from, to }) => from === null || to === null || from < 0 || from >= WEEK_SECONDS ||
      to <= from || to > WEEK_SECONDS)) return invalid('Intervallo settimanale incompatibile');
  if (row.holiday != null && !Array.isArray(row.holiday)) return invalid('Formato delle festività non valido');
  const holidays = [];
  for (const [index, item] of (row.holiday ?? []).entries()) {
    const day = integer(item?.holidayDate), zone = timezone(item?.scheduleTimeZone);
    const annual = item?.isRecurring ?? false;
    const from = item?.startSecond == null ? 0 : integer(item.startSecond);
    const end = item?.endSecond == null ? 0 : integer(item.endSecond);
    const to = end === 0 ? DAY_SECONDS : end; // Midnight at the end of the holiday day.
    if (!zone || day === null || day < 0 || day > 100_000 || typeof annual !== 'boolean' ||
        from === null || to === null || from < 0 || from >= DAY_SECONDS || to <= from || to > WEEK_SECONDS) {
      return invalid('Festività incompatibile alla riga ' + (index + 1));
    }
    holidays.push({ day, zone, annual, from, to });
  }
  holidays.sort((a, b) => a.day - b.day || a.from - b.from || a.to - b.to || a.zone.localeCompare(b.zone) || Number(a.annual) - Number(b.annual));
  return { calendar: { zone, schedule, holidays },
    calendarInfo: { status: 'ready', zone, sessions: schedule.length, holidays: holidays.length } };
}

export function symbolDetails(row, light, assets) {
  const digits = integer(row?.digits), lot = positive(row?.lotSize);
  return { brokerName: String(light.symbolName).slice(0, 60), digits: digits >= 0 && digits <= 8 && digits !== null ? digits : null,
    tickSize: digits >= 0 && digits <= 8 && digits !== null ? 10 ** -digits : null,
    tickSizeKind: 'incremento teorico desunto dalle cifre', contractSize: lot ? lot / 100 : null,
    minUnits: positive(row?.minVolume) ? Number(row?.minVolume) / 100 : null,
    stepUnits: positive(row?.stepVolume) ? Number(row?.stepVolume) / 100 : null,
    minLot: lot && positive(row?.minVolume) ? Number(row?.minVolume) / lot : null,
    lotStep: lot && positive(row?.stepVolume) ? Number(row?.stepVolume) / lot : null,
    quoteCurrency: assets.get(positive(light.quoteAssetId)) ?? null,
    commission: typeof row?.commissionType === 'number' || typeof row?.commissionType === 'string' ?
      { type: row?.commissionType, rawRate: integer(row?.preciseTradingCommissionRate), minRaw: integer(row?.preciseMinCommission) } : null,
    tradeSpec: row ? { symbolId: positive(row.symbolId), minVolume: positive(row.minVolume),
      stepVolume: positive(row.stepVolume), maxVolume: positive(row.maxVolume), lotVolume: lot,
      stopDistance: integer(row.slDistance), targetDistance: integer(row.tpDistance), distanceType: row.distanceSetIn ?? 1,
      enabled: [undefined, 0, '0', 'ENABLED'].includes(row.tradingMode), short: row.enableShortSelling === true,
      minCurrency: row.minCommissionAsset ?? 'USD', minType: row.minCommissionType,
      pnlConversionFeeRate: integer(row.pnlConversionFeeRate) } : null,
    leverageId: positive(row?.leverageId), ...symbolCalendar(row) };
}

// Match by asset identity. A canonical FX ticker is preferred when the broker lists variants.
export function euroPairs(catalog, assets, currencies) {
  const result = {};
  for (const currency of currencies) {
    if (!currency || currency === 'EUR') continue;
    const matches = catalog.flatMap(row => {
      const base = assets.get(integer(row.baseAssetId)), quote = assets.get(integer(row.quoteAssetId));
      if (row.enabled === false || !positive(row.symbolId) || !(base === currency && quote === 'EUR' || base === 'EUR' && quote === currency)) return [];
      return [{ row, inverse: base === 'EUR', canonical: normalize(row.symbolName) === base + quote }];
    });
    const exact = matches.filter(pair => pair.canonical);
    const pair = exact.length === 1 ? exact[0] : !exact.length && matches.length === 1 ? matches[0] : null;
    if (pair) result[currency] = { id: integer(pair.row.symbolId), inverse: pair.inverse, label: String(pair.row.symbolName).slice(0, 60) };
  }
  return result;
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

export function portfolioRows({ snapshot, catalog, pnl, history, at, currency }) {
  const numeric = value => Number.isFinite(value) && value > 0 ? value : null;
  const side = value => value === 'BUY' || integer(value) === 1 ? 'BUY' : value === 'SELL' || integer(value) === 2 ? 'SELL' : null;
  const values = new Map((pnl?.positionUnrealizedPnL ?? []).map(row =>
    [integer(row.positionId), money(row.netUnrealizedPnL, pnl.moneyDigits)]));
  const symbol = id => catalog.get(id) ?? ('ID ' + id);
  const positionShell = (id, trade) => ({
    id, symbol: symbol(integer(trade.symbolId)), side: side(trade.tradeSide),
    units: positive(trade.volume) ? positive(trade.volume) / 100 : null, openedAt: positive(trade.openTimestamp)
  });
  const positions = (snapshot.position ?? []).filter(row => positive(row.positionId) && positive(row.tradeData?.symbolId) &&
      (row.positionStatus === 'POSITION_STATUS_OPEN' || integer(row.positionStatus) === 1)).map(row => ({
    ...positionShell(integer(row.positionId), row.tradeData), price: numeric(row.price), stop: numeric(row.stopLoss),
    target: numeric(row.takeProfit), pnl: values.get(integer(row.positionId)) ?? null, margin: money(row.usedMargin, row.moneyDigits)
  }));
  const orders = (snapshot.order ?? []).filter(row => positive(row.orderId) && positive(row.tradeData?.symbolId) &&
      (row.orderStatus === 'ORDER_STATUS_ACCEPTED' || integer(row.orderStatus) === 1)).map(row => ({
    ...positionShell(integer(row.orderId), row.tradeData), price: numeric(row.stopPrice ?? row.limitPrice),
    stop: numeric(row.stopLoss), target: numeric(row.takeProfit), filledUnits: integer(row.executedVolume) != null ? integer(row.executedVolume) / 100 : null
  }));
  const exits = history ? (history.deal ?? []).filter(row => positive(row.dealId) && positive(row.symbolId) && row.closePositionDetail &&
      ['FILLED','PARTIALLY_FILLED',2,3].includes(typeof row.dealStatus === 'string' && !integer(row.dealStatus) ? row.dealStatus : integer(row.dealStatus))).map(row => {
    const details = row.closePositionDetail, digits = details.moneyDigits;
    const gross = money(details.grossProfit, digits), swap = money(details.swap, digits), commission = money(details.commission, digits);
    const fee = details.pnlConversionFee == null ? 0 : money(details.pnlConversionFee, digits);
    const executionSide = side(row.tradeSide), volume = positive(details.closedVolume ?? row.filledVolume);
    const order = history.closeOrders?.find(item => integer(item.orderId) === integer(row.orderId) &&
      integer(item.positionId) === integer(row.positionId) && item.closingOrder === true &&
      [4,'4','STOP_LOSS_TAKE_PROFIT'].includes(item.orderType));
    const hasPrice = value => numeric(value) !== null;
    const cause = order && hasPrice(order.stopLoss) !== hasPrice(order.takeProfit) ?
      hasPrice(order.stopLoss) ? 'stop' : 'target' : null;
    return { id: integer(row.dealId), brokerPositionId:positive(row.positionId), symbol: symbol(integer(row.symbolId)),
      side: executionSide === 'BUY' ? 'SELL' : executionSide === 'SELL' ? 'BUY' : null,
      units: volume ? volume / 100 : null, price: numeric(details.entryPrice), exit: numeric(row.executionPrice),
      closedAt: positive(row.executionTimestamp), gross, swap, commission, conversionFee: fee, ...(cause ? { cause } : {}) };
  }).sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0)) : null;
  const usedMargin = positions.every(row => row.margin != null) ? positions.reduce((sum, row) => sum + row.margin, 0) : null;
  return { at, currency, positions, orders, exits, usedMargin, historyTruncated: history?.hasMore === true };
}
