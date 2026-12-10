import { dailyBlock, dailyRules, observeDay, recordDailyClose } from './daily.js';

export const PROFILES = Object.freeze({
  conservative: { name: 'Conservativo', percent: 0.5 },
  moderate: { name: 'Moderato', percent: 1 },
  dynamic: { name: 'Dinamico', percent: 2 },
  aggressive: { name: 'Aggressivo', percent: 3 },
  scalping: { name: 'Scalping aggressivo', percent: 5 },
  stress: { name: 'Scenario 10%', percent: 10 },
  custom: { name: 'Personalizzato', percent: 1 }
});
export const SIZING_MODES = Object.freeze({
  percent: 'Percentuale sul capitale', cash: 'Importo fisso in euro', lots: 'Lotto fisso',
  auto: 'Automatico da stop e specifiche'
});
export const DEFAULT_BROKER = Object.freeze({
  leverage: 1, contractSize: 1, marginCap: 0, minLot: 1, lotStep: 1, tickSize: 0.01,
  tickValue: 0, quoteToEur: 0, spreadTicks: 0, commissionPerLot: 0, slippageTicks: 0, overnightBps: 0
});
const DAY = 86_400_000;
const finite = (value, min, max = Infinity) => Number.isFinite(value) && value >= min && value <= max;

export function brokerSettings(options) {
  const spec = { ...DEFAULT_BROKER, ...options };
  for (const key of ['contractSize', 'minLot', 'lotStep', 'tickSize', 'quoteToEur']) {
    if (!finite(spec[key], 1e-12)) throw new RangeError('Specifica broker positiva richiesta: ' + key);
  }
  if (!finite(spec.leverage, 1, 10_000)) throw new RangeError('Leva non valida');
  for (const key of ['marginCap', 'tickValue', 'spreadTicks', 'commissionPerLot', 'slippageTicks', 'overnightBps']) {
    if (!finite(spec[key], 0)) throw new RangeError('Specifica broker non valida: ' + key);
  }
  if (spec.commissionQuotePerLot != null && !finite(spec.commissionQuotePerLot, 0)) throw new RangeError('Tariffa nella valuta quotata non valida');
  return { ...Object.fromEntries(Object.keys(DEFAULT_BROKER).map(key => [key, spec[key]])),
    ...(spec.commissionQuotePerLot != null ? { commissionQuotePerLot: spec.commissionQuotePerLot } : {}) };
}

export function capitalSettings(options = {}) {
  const { initial = 10_000, profile = 'moderate', mode = 'percent', cashRisk = 50, fixedLots = 1, profiles = {}, marginLimitPercent = 0 } = options;
  if (!finite(initial, 0.01) || !Object.hasOwn(PROFILES, profile) || !Object.hasOwn(SIZING_MODES, mode) ||
      !finite(cashRisk, mode === 'cash' ? 0.01 : 0) || !finite(fixedLots, 1e-12) || !finite(marginLimitPercent, 0, 100)) {
    throw new RangeError('Capitale, profilo o dimensionamento non valido');
  }
  const percentages = Object.fromEntries(Object.entries(PROFILES).map(([id, preset]) => {
    const value = profiles[id] ?? preset.percent;
    if (!finite(value, id === 'custom' ? Number.MIN_VALUE : 0.5, id === 'custom' ? 100 : 10)) throw new RangeError('Rischio non valido per ' + preset.name);
    return [id, value];
  }));
  return { initial, profile, mode, cashRisk, fixedLots, marginLimitPercent, compound: options.compound !== false, profiles: percentages, daily: dailyRules(options.daily),
    brokers: Object.fromEntries(Object.entries(options.brokers ?? {}).map(([instrument, spec]) => [instrument, brokerSettings(spec)])) };
}

export function createCapitalBook(initial) {
  return { initial, balance: initial, peakMargin: 0, open: {}, days: {}, trades: [], denied: 0, denials: {} };
}

export function capitalStatus(book, spec, at, rules, marginLimitPercent = 0) {
  const trades = Object.values(book.open);
  const used = trades.reduce((sum, trade) => sum + trade.margin, 0);
  const equity = book.balance + trades.reduce((sum, trade) => sum + (trade.markNet ?? 0), 0);
  // Unrealized profits do not raise available collateral in this paper model.
  const collateral = Math.min(book.balance, equity);
  const ceiling = marginLimitPercent > 0 ? collateral * marginLimitPercent / 100 : collateral;
  const free = Math.max(0, Math.min(ceiling, spec?.marginCap || Infinity) - used);
  const day = at == null ? null : observeDay(book, at);
  return { balance: book.balance, equity, collateral, used, free, day, block: dailyBlock(day, rules) };
}

function roundedExecution(raw, side, spec) {
  const ticks = raw / spec.tickSize + side * (spec.spreadTicks / 2 + spec.slippageTicks);
  const index = side > 0 ? Math.ceil(ticks - 1e-9) : Math.floor(ticks + 1e-9);
  return index * spec.tickSize;
}

export function capitalBudget(balance, settings) {
  if (settings.mode === 'cash') return settings.cashRisk;
  const percent = Math.max(0, settings.compound === false ? settings.initial : balance) * settings.profiles[settings.profile] / 100;
  return settings.mode === 'auto' && settings.cashRisk > 0 ? Math.min(percent, settings.cashRisk) : percent;
}

const commissionAt = (spec, rate) => spec.commissionQuotePerLot == null ?
  spec.commissionPerLot : spec.commissionQuotePerLot * rate;

export function sizeCapitalPosition(position, settings, free, balance, quote = {}) {
  const broker = settings.brokers[position.instrument];
  if (!broker) return { reason: 'Specifiche broker assenti per ' + position.instrument };
  const spec = { ...broker, spreadTicks: quote.spreadTicks ?? broker.spreadTicks, quoteToEur: quote.quoteToEur ?? broker.quoteToEur };
  const spreadLimit = position.setup?.maxSpreadTicks ?? 0;
  if (spreadLimit > 0 && spec.spreadTicks > spreadLimit) return { reason: 'Spread al fill oltre il massimo configurato' };
  const entry = position.entry?.price, stop = position.stop, side = position.direction;
  if (![1, -1].includes(side) || !finite(entry, 1e-12) || !finite(stop, 1e-12) || side * (entry - stop) <= 0) {
    return { reason: 'Stop o prezzo d’ingresso non valido' };
  }
  const entryPrice = roundedExecution(entry, side, spec);
  const stopPrice = roundedExecution(stop, -side, spec);
  const pointEur = (spec.tickValue > 0 ? spec.tickValue / spec.tickSize : spec.contractSize) * spec.quoteToEur;
  const notional = entryPrice * spec.contractSize * spec.quoteToEur;
  const marginPerLot = notional / spec.leverage;
  const commission = commissionAt(spec, spec.quoteToEur);
  const lossPerLot = side * (entryPrice - stopPrice) * pointEur + commission * 2;
  const marginLots = free / (marginPerLot + commission);
  const factor = position.setup?.riskFactor ?? 1;
  if (!finite(factor, Number.MIN_VALUE, 1)) return { reason: 'Riduzione del rischio non valida' };
  const budget = settings.mode === 'lots' ? null : capitalBudget(balance, settings) * factor;
  if (!(entryPrice > 0 && stopPrice > 0 && lossPerLot > 0 && Number.isFinite(lossPerLot) && marginPerLot > 0)) {
    return { reason: 'Prezzi arrotondati o rischio per lotto non validi' };
  }
  const cap = settings.mode === 'lots' ? settings.fixedLots * factor : Math.min(marginLots, budget / lossPerLot);
  if (!(cap + 1e-12 >= spec.minLot)) return {
    reason: marginLots < spec.minLot ? 'Margine insufficiente per il lotto minimo' : 'Rischio disponibile sotto il lotto minimo'
  };
  const steps = Math.max(0, Math.floor((cap - spec.minLot) / spec.lotStep + 1e-10));
  const lots = Number((spec.minLot + steps * spec.lotStep).toFixed(12));
  if (settings.mode === 'lots' && lots > marginLots + 1e-10) {
    return { reason: 'Margine insufficiente per il lotto fisso' };
  }
  if (!Number.isFinite(lots) || lots <= 0 || lots * (marginPerLot + commission) > free + 1e-7 ||
      (budget !== null && lots * lossPerLot > budget + 1e-7)) return { reason: 'Dimensionamento fuori dai limiti' };
  return { trade: {
    id: position.id, strategy: position.setup?.strategyId ?? 'baseline', instrument: position.instrument,
    frame: position.frame, regime: position.setup?.regime ?? 'unknown', direction: side, profile: settings.profile,
    entryAt: position.entry.at, entryRaw: entry, entryPrice, initialStop: stop,
    lots, size: lots * spec.contractSize, margin: lots * marginPerLot, notional: lots * notional,
    initialRisk: lots * lossPerLot, riskBudget: budget, pointEur, spec: { ...spec },
    fallbackSpreadTicks: broker.spreadTicks, fallbackQuoteToEur: broker.quoteToEur
  } };
}

export function valueCapitalTrade(trade, price, at, quote = {}) {
  const { direction, spec, lots } = trade;
  const exitSpec = { ...spec, spreadTicks: quote.spreadTicks ?? trade.fallbackSpreadTicks ?? spec.spreadTicks };
  const exitRate = quote.quoteToEur ?? trade.fallbackQuoteToEur ?? spec.quoteToEur;
  const pointEur = trade.pointEur / spec.quoteToEur * exitRate;
  // A positive source quote smaller than friction can model an effective zero bid, never a negative one.
  const exitPrice = Math.max(0, roundedExecution(price, -direction, exitSpec));
  const gross = direction * (price - trade.entryRaw) * pointEur * lots;
  const friction = gross - direction * (exitPrice - trade.entryPrice) * pointEur * lots;
  const fees = lots * (commissionAt(spec, spec.quoteToEur) + commissionAt(spec, exitRate));
  const nights = Math.max(0, Math.floor(at / DAY) - Math.floor(trade.entryAt / DAY));
  const overnight = nights * trade.notional * spec.overnightBps / 10_000;
  const net = gross - friction - fees - overnight;
  return { exitPrice, exitRaw: price, exitAt: at, exitRate, exitSpreadTicks: exitSpec.spreadTicks, fees, overnight, nights, friction, gross, net, r: net / trade.initialRisk };
}

export function allocateCapital(book, position, at, settings, quote, guard) {
  if (book.open[position.id]) return { trade: book.open[position.id] };
  const status = capitalStatus(book, settings.brokers[position.instrument], at, settings.daily, settings.marginLimitPercent);
  const allocation = status.block ? { reason: status.block } : sizeCapitalPosition(position, settings, status.free, book.balance, quote);
  const reason = allocation.reason ?? guard?.(allocation.trade);
  if (reason) {
    book.denied++;
    const denials = book.denials ??= {};
    denials[reason] = (denials[reason] ?? 0) + 1;
    return { reason };
  }
  const { trade } = allocation;
  trade.marginUtilizationAtEntry = status.collateral > 0 ? 100 * (status.used + trade.margin) / status.collateral : null;
  book.peakMarginPercent = Math.max(book.peakMarginPercent ?? 0, trade.marginUtilizationAtEntry ?? 0);
  book.open[trade.id] = trade;
  markCapital(book, trade.id, position.entry.price, position.entry.at, quote, at);
  status.day.entries++;
  book.peakMargin = Math.max(book.peakMargin, status.used + trade.margin);
  return allocation;
}

export function markCapital(book, id, price, at, quote, observedAt = at) {
  const trade = book.open[id];
  if (trade) {
    trade.markNet = valueCapitalTrade(trade, price, at, quote).net;
    trade.markAt = at;
    trade.markObservedAt = observedAt;
    trade.markPrice = price;
  }
}

const splitTrade = (trade, lots) => {
  const ratio = lots / trade.lots;
  return { ...trade, lots, size: trade.size * ratio, margin: trade.margin * ratio,
    notional: trade.notional * ratio, initialRisk: trade.initialRisk * ratio };
};

export function settleCapitalPartial(book, id, fill, quote = {}) {
  const trade = book.open[id];
  if (!trade || !(fill.lots > 0) || fill.lots >= trade.lots || trade.partials?.some(row => row.id === fill.id)) return null;
  const { minLot, lotStep } = trade.spec;
  const validLot = value => value >= minLot - 1e-8 &&
    Math.abs((value - minLot) / lotStep - Math.round((value - minLot) / lotStep)) < 1e-7;
  if (!validLot(fill.lots) || !validLot(trade.lots - fill.lots) || !finite(fill.price, Number.MIN_VALUE) ||
      !Number.isFinite(fill.at) || fill.at < trade.entryAt || !Number.isFinite(fill.observedAt) || fill.observedAt < fill.at) return null;
  trade.original ??= { lots: trade.lots, size: trade.size, margin: trade.margin, notional: trade.notional, initialRisk: trade.initialRisk };
  const closed = { ...fill, ...valueCapitalTrade(splitTrade(trade, fill.lots), fill.price, fill.at, quote) };
  const remaining = splitTrade(trade, Number((trade.lots - fill.lots).toFixed(12)));
  remaining.partials = [...(trade.partials ?? []), closed];
  remaining.markNet = valueCapitalTrade(remaining, fill.price, fill.at, quote).net;
  book.open[id] = remaining;
  book.balance += closed.net;
  book.peakBalance = Math.max(book.peakBalance ?? book.initial, book.balance);
  recordDailyClose(observeDay(book, fill.observedAt), closed.net);
  return closed;
}

export function settleCapital(book, position, bar, observedAt) {
  const trade = book.open[position.id];
  if (!trade) return null;
  const { markNet: ignored, ...details } = trade;
  const exit = valueCapitalTrade(trade, position.exit.price, position.exit.at ?? bar.end, bar);
  const closed = { ...details, ...trade.original, ...exit, reason: position.exit.reason, observedAt };
  for (const partial of trade.partials ?? []) {
    for (const field of ['fees', 'overnight', 'friction', 'gross', 'net']) closed[field] += partial[field];
  }
  closed.r = closed.net / closed.initialRisk;
  delete book.open[position.id];
  book.balance += exit.net;
  book.peakBalance = Math.max(book.peakBalance ?? book.initial, book.balance);
  book.trades.push(closed);
  recordDailyClose(observeDay(book, observedAt), exit.net);
  return closed;
}
