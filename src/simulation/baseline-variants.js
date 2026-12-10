import { MOMENTUM_FILTERS } from '../strategies/optimization.js';
import { atr } from '../indicators.js';
import { frames, GRACE, nyDate, session, tradingSession } from '../market.js';

export const BASELINE_VARIANTS = [
  ['baseline-no-range', 'Baseline · escludi lateralità'],
  ['baseline-stop-atr', 'Baseline · filtro stop/ATR'],
  ['baseline-spread', 'Baseline · filtro spread/stop'],
  ['baseline-weekend', 'Baseline · chiusura pre-weekend']
];
export const isOptimizedMomentum = id => Object.hasOwn(MOMENTUM_FILTERS, id);
export const isBaseline = id => id === 'baseline' || isOptimizedMomentum(id) || BASELINE_VARIANTS.some(([key]) => id === key);

export const DEFAULT_FILTERS = Object.freeze({ minStopATR: 1, maxStopATR: 2, maxSpreadStop: 0.1, latencyMinutes: 0 });
export function baselineFilters(options = {}) {
  const settings = { ...DEFAULT_FILTERS, ...options };
  const { minStopATR, maxStopATR, maxSpreadStop, latencyMinutes } = settings;
  if (![minStopATR, maxStopATR, maxSpreadStop, latencyMinutes].every(Number.isFinite) ||
      minStopATR < 0 || maxStopATR < minStopATR || maxSpreadStop < 0 || latencyMinutes < 0 ||
      latencyMinutes > 1440) throw new RangeError('Parametri di filtro o latenza non validi');
  return settings;
}

// Calendar-only pre-weekend deadline, including an ETF holiday on Friday.
export function weekendCutoff(instrument, frame, time) {
  const hours = tradingSession(instrument, time);
  if (!hours) return null;
  const day = nyDate(hours.end - 1);
  const weekday = new Date(day).getUTCDay();
  if (weekday < 1 || weekday > 5) return null;
  for (let offset = 1; weekday + offset <= 5; offset++) {
    if (session(instrument.market, day + offset * frames.D1.ms, instrument)) return null;
  }
  const step = frames[frame].ms;
  if (frame === 'D1') return hours.start;
  // H1/H4 can have provider-specific alignment or have the last straddling bar excluded.
  return Math.max(hours.start, hours.end - step * (frame === 'H1' || frame === 'H4' ? 2 : 1));
}

export function stopReferenceATR(history, current) {
  const prior = history.filter(bar => bar.t < current.t).slice(-300);
  const recent = atr(prior).slice(-50).filter(Number.isFinite).sort((a, b) => a - b);
  return recent.length === 50 ? (recent[24] + recent[25]) / 2 : null;
}

export function baselineQualityGate(variant, { result, context, referenceATR, spread, filters }) {
  const stopDistance = 1.5 * result.atr;
  switch (variant) {
    case 'baseline-no-range': return context?.dataQuality.status === 'good' && context.trend !== 'range';
    case 'baseline-stop-atr': {
      return referenceATR > 0 && stopDistance / referenceATR >= filters.minStopATR &&
        stopDistance / referenceATR <= filters.maxStopATR;
    }
    case 'baseline-spread': return stopDistance > 0 && spread / stopDistance <= filters.maxSpreadStop;
    default: return true;
  }
}

export function weekendEntryAllowed(instrument, frame, bar, executableAt) {
  const cutoff = weekendCutoff(instrument, frame, bar.t);
  return cutoff === null || Math.max(executableAt, bar.end + GRACE) < cutoff;
}
