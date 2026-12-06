import { valueCapitalTrade } from '../capital/engine.js';

export function profitSettings({ enabled = false, targets = [0.5, 1], fractions = [0.5, 0.5],
  breakEven = true, trailingATR = 0, trailingStructure = false, reduceOnAbnormal = 0 } = {}) {
  if (!Array.isArray(targets) || !Array.isArray(fractions) || targets.length < 2 || targets.length > 3 ||
      fractions.length !== targets.length || targets.at(-1) !== 1 || targets.some((value, i) =>
        !Number.isFinite(value) || value <= (targets[i - 1] ?? 0)) ||
      fractions.some(value => !Number.isFinite(value) || value <= 0) ||
      Math.abs(fractions.reduce((a, b) => a + b, 0) - 1) > 1e-8 ||
      !Number.isFinite(trailingATR) || trailingATR < 0 || trailingATR > 10 || !Number.isFinite(reduceOnAbnormal) || reduceOnAbnormal < 0 || reduceOnAbnormal >= 1) throw new RangeError('Piano di uscita parziale non valido');
  return { enabled: Boolean(enabled), targets: [...targets], fractions: [...fractions], breakEven: Boolean(breakEven),
    trailingATR, trailingStructure: Boolean(trailingStructure), reduceOnAbnormal };
}

export function prepareProfit(position, trade, settings) {
  const plan = profitSettings(settings);
  if (!trade || !plan.enabled) return null;
  const { direction, entry, target } = position;
  if (!entry || direction * (target - entry.price) <= 0) return null;
  return { plan, side: direction, baseLots: trade.lots, stop: position.stop,
    targets: plan.targets.map(fraction => entry.price + (target - entry.price) * fraction),
    next: 0, fills: [], pendingStop: null, pendingReduction: null, lastCandle: null, breakEven: null };
}

export function partialLots(trade, requested) {
  const { minLot, lotStep } = trade.spec;
  const available = Math.min(requested, trade.lots - minLot);
  if (available + 1e-9 < minLot) return 0;
  // Both the executed amount and the residual must be admissible on the quantity grid.
  let close = Number((minLot + Math.floor((available - minLot) / lotStep + 1e-9) * lotStep).toFixed(12));
  if (close > available + 1e-8) return 0;
  const remaining = trade.lots - close;
  const residualSteps = (remaining - minLot) / lotStep;
  if (residualSteps < -1e-8 || Math.abs(residualSteps - Math.round(residualSteps)) > 1e-7) close = 0;
  return close;
}

export function breakEvenPrice(trade, at, quote = {}) {
  const { direction, spec, entryPrice, lots, pointEur } = trade;
  const rate = quote.quoteToEur ?? trade.fallbackQuoteToEur ?? spec.quoteToEur;
  const spread = quote.spreadTicks ?? trade.fallbackSpreadTicks ?? spec.spreadTicks;
  if (!(rate > 0) || !(spread >= 0)) return null;
  const perPoint = pointEur / spec.quoteToEur * rate;
  const overnight = valueCapitalTrade(trade, entryPrice, at, quote).overnight;
  const costDistance = (2 * lots * spec.commissionPerLot + overnight) / (perPoint * lots);
  const target = entryPrice + direction * (costDistance + (spread / 2 + spec.slippageTicks) * spec.tickSize);
  const units = target / spec.tickSize;
  const candidate = (direction > 0 ? Math.ceil(units - 1e-9) : Math.floor(units + 1e-9)) * spec.tickSize;
  return candidate > 0 ? candidate : null;
}

export function queueReduction(state, fraction, observedAt) {
  if (!(fraction > 0 && fraction < 1 && Number.isFinite(observedAt)) || state.pendingReduction) return false;
  state.pendingReduction = { fraction, observedAt };
  return true;
}

export function profitBar(position, trade, bar, observedAt, { delay = 0, confirmedATR, swing, abnormal, reliable = true, exit } = {}) {
  const state = position.profit;
  if (!state || !trade || bar.t <= (state.lastCandle ?? -Infinity)) return { fills: [] };
  state.lastCandle = bar.t;
  const { side, plan } = state;
  if (state.pendingStop && bar.t >= state.pendingStop.observedAt + delay) {
    position.stop = side > 0 ? Math.max(position.stop, state.pendingStop.price) : Math.min(position.stop, state.pendingStop.price);
    state.stop = position.stop;
    state.pendingStop = null;
  }
  const decision = exit?.();
  const eligible = decision?.reason === 'TARGET' || decision?.reason === 'TARGET_GAP' || !decision;
  if (!eligible) return { exit: decision, fills: [] };
  let remaining = trade.lots;
  const fills = [];
  function record(label, size, price, at) {
    const fill = { id: position.id + ':' + label + ':' + bar.t, label, lots: size, price, at, observedAt };
    fills.push(fill);
    state.fills.push(fill);
    remaining = Number((remaining - size).toFixed(12));
  }
  if (state.pendingReduction && bar.t >= state.pendingReduction.observedAt + delay) {
    const size = partialLots({ ...trade, lots: remaining }, remaining * state.pendingReduction.fraction);
    if (size) record('Riduzione', size, bar.o, bar.t);
    state.pendingReduction = null;
  }
  while (state.next < state.targets.length - 1) {
    const target = state.targets[state.next];
    if (side > 0 ? bar.h < target : bar.l > target) break;
    const label = 'TP' + (state.next + 1);
    const size = partialLots({ ...trade, lots: remaining }, state.baseLots * plan.fractions[state.next]);
    const gap = side * (bar.o - target) >= 0;
    state.next++;
    if (size) record(label, size, target, gap ? bar.t : bar.end);
  }
  if (!decision && reliable) {
    if (abnormal && plan.reduceOnAbnormal > 0 && !state.volatilityReduction &&
        queueReduction(state, plan.reduceOnAbnormal, observedAt)) state.volatilityReduction = true;
    const values = [];
    if (plan.breakEven && state.fills.some(fill => fill.label.startsWith('TP'))) {
      state.breakEven = breakEvenPrice({ ...trade, lots: remaining }, bar.end, bar);
      values.push(state.breakEven);
    }
    if (plan.trailingStructure) values.push(swing);
    if (plan.trailingATR > 0 && confirmedATR > 0) values.push(bar.c - side * plan.trailingATR * confirmedATR);
    const candidate = values.filter(price => price > 0 && side * (price - position.stop) > 0 &&
      side * (bar.c - price) > 0 && side * (position.target - price) > 0)
      .sort((a, b) => side * (b - a))[0];
    if (candidate != null && (!state.pendingStop || side * (candidate - state.pendingStop.price) > 0)) {
      state.pendingStop = { price: candidate, observedAt };
    }
  }
  return { exit: decision, fills };
}
