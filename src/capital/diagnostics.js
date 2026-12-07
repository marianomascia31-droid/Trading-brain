import { dayKey } from './daily.js';
import { measureMomentum } from '../intelligence/momentum.js';
import { measureVolatility } from '../intelligence/volatility.js';
import { classifyRegime } from '../intelligence/regime.js';
import { measureSessions } from '../intelligence/sessions.js';
import { GRACE } from '../market.js';

export function signalDiagnostics(signal, position, regime) {
  return { signal: { signalAt: signal.observedAt, signalCandleAt: signal.candleAt, signalReference: signal.reference,
    strategyVersion: signal.strategyVersion, score: signal.score, contributions: structuredClone(signal.contributions),
    signalRegime: position.setup?.regime ?? regime ?? 'unknown', signalATR: position.atr } };
}

export function recordEntry(snapshot, bar, instrument, frame, history) {
  const known = history.filter(row => (row.availableAt ?? row.end + GRACE) <= bar.t).slice(-300);
  const volatility = measureVolatility(known);
  snapshot.signal.entryATR = volatility.atr;
  snapshot.signal.entryNATR = volatility.natr;
  snapshot.signal.entryVolatilityPercentile = volatility.percentile;
  snapshot.entryRegime = classifyRegime(measureMomentum(known), volatility).regime;
  snapshot.entrySession = measureSessions([], instrument, frame, bar.t).named.filter(session => session.active)
    .map(session => session.id).join('+') || 'fuori finestre';
}


export function trackExcursion(snapshot, position, bar, closed = false) {
  const excursion = snapshot.excursion ??= { favorable: 0, adverse: 0 };
  // On the exit bar, price extremes can occur after the exit. Record only the open (when occupied)
  // and exit price. The resulting excursions are lower bounds on the observed path.
  const prices = closed ? (position.exit.at === bar.t ? [position.exit.price] : [bar.o, position.exit.price]) : [bar.h, bar.l];
  for (const price of prices) {
    const move = position.direction * (price - position.entry.price);
    if (move > excursion.favorable) {
      excursion.favorable = move;
      excursion.favorableCandleAt = bar.t;
    }
    excursion.adverse = Math.max(excursion.adverse, -move);
  }
}

export function tradeDiagnostics(snapshot, trade) {
  const distance = Math.abs(trade.entryRaw - trade.initialStop);
  return { ...snapshot.signal, entrySession: snapshot.entrySession, entryRegime: snapshot.entryRegime,
    initialStopDistance: distance, initialStopATR: snapshot.signal.entryATR > 0 ? distance / snapshot.signal.entryATR : null,
    mfeCandleAt: snapshot.excursion?.favorableCandleAt ?? null,
    mfe: snapshot.excursion?.favorable ?? null, mae: snapshot.excursion?.adverse ?? null,
    mfeR: distance > 0 ? (snapshot.excursion?.favorable ?? 0) / distance : null,
    maeR: distance > 0 ? (snapshot.excursion?.adverse ?? 0) / distance : null,
    durationMinutes: (trade.exitAt - trade.entryAt) / 60_000 };
}

export function dailyEquity(points, initial) {
  const close = new Map();
  for (const point of points.slice(1)) close.set(dayKey(point.at), point);
  let balance = initial;
  return [...close].map(([day, { capital: equity, at: closingAt }]) => {
    const openingEquity = balance, net = equity - openingEquity;
    balance = equity;
    return { day, net, openingEquity, closingEquity: equity, closingAt };
  });
}

export function outcomeDiagnostics(trades, observedDays = []) {
  const best = trades.filter(trade => trade.net > 0).sort((a, b) => b.net - a.net);
  const gross = best.reduce((sum, trade) => sum + trade.net, 0);
  const net = trades.reduce((sum, trade) => sum + trade.net, 0);
  const top = best.slice(0, 5).reduce((sum, trade) => sum + trade.net, 0);
  const side = direction => {
    const subset = trades.filter(trade => trade.direction === direction);
    return { count: subset.length, net: subset.reduce((sum, trade) => sum + trade.net, 0),
      meanR: subset.length ? subset.reduce((sum, trade) => sum + trade.r, 0) / subset.length : null };
  };
  const days = new Map(observedDays.map(day => [day, 0]));
  for (const trade of trades) {
    const day = dayKey(trade.observedAt ?? trade.exitAt);
    days.set(day, (days.get(day) ?? 0) + trade.net);
  }
  return { best: best[0]?.net ?? null, topFiveShare: gross ? top / gross : null,
    bestShare: gross ? best[0].net / gross : null, withoutBest: net - (best[0]?.net ?? 0),
    buy: side(1), sell: side(-1), days: [...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, net]) => ({ day, net })) };
}
