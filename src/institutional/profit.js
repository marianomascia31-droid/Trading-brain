import { valueCapitalTrade } from '../capital/engine.js';

export function profitSettings({ enabled = false, partialsEnabled = true, targets = [0.5, 1], fractions = [0.5, 0.5],
  breakEven = true, breakEvenR = 0, lockLadder = [], trailingATR = 0, trailingStructure = false, reduceOnAbnormal = 0 } = {}) {
  if (!Array.isArray(targets) || !Array.isArray(fractions) || targets.length < 2 || targets.length > 3 ||
      fractions.length !== targets.length || targets.at(-1) !== 1 || targets.some((value, i) =>
        !Number.isFinite(value) || value <= (targets[i - 1] ?? 0)) ||
      fractions.some(value => !Number.isFinite(value) || value <= 0) ||
      Math.abs(fractions.reduce((a, b) => a + b, 0) - 1) > 1e-8 ||
      !Number.isFinite(breakEvenR) || breakEvenR < 0 ||
      !Array.isArray(lockLadder) || lockLadder.some((row, i) => !Number.isFinite(row?.after) || !Number.isFinite(row?.lock) ||
        row.after <= (lockLadder[i - 1]?.after ?? 0) || row.lock < (lockLadder[i - 1]?.lock ?? 0) || row.lock >= row.after) ||
      !Number.isFinite(trailingATR) || trailingATR < 0 || trailingATR > 10 || !Number.isFinite(reduceOnAbnormal) || reduceOnAbnormal < 0 || reduceOnAbnormal >= 1) throw new RangeError('Piano di uscita parziale non valido');
  return { enabled: Boolean(enabled), partialsEnabled: Boolean(partialsEnabled), targets: [...targets], fractions: [...fractions], breakEven: Boolean(breakEven),
    breakEvenR, lockLadder: lockLadder.map(row => ({ ...row })), trailingATR, trailingStructure: Boolean(trailingStructure), reduceOnAbnormal };
}

export function prepareProfit(position, trade, settings) {
  const plan = profitSettings(settings);
  if (!trade || !plan.enabled) return null;
  const { direction, entry, target } = position;
  if (!entry || direction * (target - entry.price) <= 0) return null;
  return { plan, side: direction, baseLots: trade.lots, stop: position.stop, initialDistance: Math.abs(entry.price - position.stop),
    targets: plan.targets.map(fraction => entry.price + (target - entry.price) * fraction),
    next: 0, fills: [], audit: [], pendingStop: null, pendingReduction: null, lastCandle: null, breakEven: null };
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
  const { fees, overnight } = valueCapitalTrade(trade, entryPrice, at, quote);
  const costDistance = (fees + overnight) / (perPoint * lots);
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
    const previousStop = position.stop;
    position.stop = side > 0 ? Math.max(position.stop, state.pendingStop.price) : Math.min(position.stop, state.pendingStop.price);
    state.stop = position.stop;
    if (position.stop !== previousStop) (state.audit ??= []).push({ type: 'stop-effective', policy: state.pendingStop.policy,
      price: position.stop, observedAt: state.pendingStop.observedAt, effectiveAt: bar.t });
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
  while (plan.partialsEnabled !== false && state.next < state.targets.length - 1) {
    const target = state.targets[state.next];
    if (side > 0 ? (bar.quoteExit ?? bar.h) < target : (bar.quoteExit ?? bar.l) > target) break;
    const label = 'TP' + (state.next + 1);
    const size = partialLots({ ...trade, lots: remaining }, state.baseLots * plan.fractions[state.next]);
    const gap = side * (bar.o - target) >= 0;
    state.next++;
    if (size) record(label, size, bar.quoteExit == null ? target : target + side * bar.spreadPrice / 2, gap ? bar.t : bar.end);
    else (state.audit ??= []).push({ type: 'partial-skipped', label, observedAt, price: target,
      reason: 'Lotto minimo o residuo incompatibile con la griglia' });
  }
  if (!decision && reliable) {
    if (abnormal && plan.reduceOnAbnormal > 0 && !state.volatilityReduction &&
        queueReduction(state, plan.reduceOnAbnormal, observedAt)) state.volatilityReduction = true;
    const candidates = [];
    const distance = state.initialDistance ?? Math.abs(position.entry.price - position.risk?.stop);
    const excursionR = distance > 0 ? side * (bar.c - position.entry.price) / distance : 0;
    const ladder = plan.lockLadder?.findLast(step => excursionR >= step.after);
    if (plan.breakEven && state.fills.some(fill => fill.label.startsWith('TP')) ||
        plan.breakEvenR > 0 && excursionR >= plan.breakEvenR || ladder) {
      state.breakEven = breakEvenPrice({ ...trade, lots: remaining }, bar.end, bar);
      if (state.breakEven) candidates.push({ price: state.breakEven + side * (ladder ? ladder.lock * distance : 0),
        policy: ladder ? 'progressive-' + ladder.after + 'R' : 'breakeven' });
    }
    if (plan.trailingStructure) candidates.push({ price: swing, policy: 'structure' });
    if (plan.trailingATR > 0 && confirmedATR > 0) candidates.push({ price: bar.c - side * plan.trailingATR * confirmedATR, policy: 'atr' });
    const candidate = candidates.filter(({ price }) => price > 0 && side * (price - position.stop) > 0 &&
      side * (bar.c - price) > 0 && side * (position.target - price) > 0)
      .sort((a, b) => side * (b.price - a.price))[0];
    if (candidate && (!state.pendingStop || side * (candidate.price - state.pendingStop.price) > 0)) {
      state.pendingStop = { ...candidate, observedAt };
    }
  }
  return { exit: decision, fills };
}
