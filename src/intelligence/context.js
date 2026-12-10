import { atr } from '../indicators.js';
import { frames, hasGap, inspectBars } from '../market.js';
import { advanceStructure, createStructure, profiles } from './structure.js';
import { measureMomentum } from './momentum.js';
import { measureVolatility } from './volatility.js';
import { classifyRegime } from './regime.js';
import { measureSessions } from './sessions.js';
import { measureLevels } from './levels.js';
import { inspectPriceAction } from './price-action.js';

export const VERSION = 'market-context/3.2';
const RETAINED_BARS = 640;
export const CONTEXT_WARMUP = 44;
const METRIC_BARS = 300;

export function createMarketIntelligence(instrument, timeframe, { sensitivity = profiles.standard, toleranceATR = 0.3 } = {}) {
  if (!instrument || !frames[timeframe]) throw new RangeError('Serie Market Intelligence non valida');
  if (!Number.isFinite(toleranceATR) || toleranceATR < 0 || toleranceATR > 5) throw new RangeError('Tolleranza livelli non valida');
  const structures = Object.fromEntries([...Object.entries(profiles), ['custom', sensitivity]]
    .map(([name, setting]) => [name, createStructure(setting)]));
  return { version: VERSION, instrument: { ...instrument }, timeframe, toleranceATR, structures,
    history: [], cursor: null, observedAt: null, patterns: [], latestPatterns: [], gapCount: 0 };
}

const metricCache = new WeakMap(), candleOrigins = new WeakMap();

function restartSegment(state) {
  state.history = [];
  state.latestPatterns = [];
  for (const structure of Object.values(state.structures)) {
    for (const scale of Object.values(structure)) {
      scale.high = null;
      scale.low = null;
      scale.bias = 'unknown';
      scale.direction = 'unknown';
    }
  }
  state.gapCount++;
}

function valid(bar) {
  return Boolean(bar) && [bar.t, bar.end, bar.o, bar.h, bar.l, bar.c].every(Number.isFinite) &&
    bar.t < bar.end && bar.l > 0 && bar.l <= Math.min(bar.o, bar.c) && bar.h >= Math.max(bar.o, bar.c);
}

// Replay and live ingestion both pass final bars, in chronological order, with their actual availability time.
export function updateMarketIntelligence(state, bars, observedAt = null) {
  if (observedAt === null ? state.observedAt !== null :
      !Number.isFinite(observedAt) || observedAt < (state.observedAt ?? -Infinity)) {
    throw new RangeError('Orario di osservazione precedente al cursore');
  }
  let previousT = -Infinity;
  for (const bar of bars) {
    if (!valid(bar) || bar.t < previousT) throw new RangeError('Serie OHLC non valida o non ordinata');
    previousT = bar.t;
  }
  for (const bar of bars) {
    if (bar.provisional || (observedAt !== null && bar.end > observedAt) || bar.t <= (state.cursor?.t ?? -Infinity)) continue;
    if (state.cursor && hasGap(state.instrument, state.cursor.end, bar.t)) restartSegment(state);
    const previous = state.history.at(-1), reference = state.history.slice(-20);
    const high = reference.length ? Math.max(...reference.map(item => item.h)) : null;
    const low = reference.length ? Math.min(...reference.map(item => item.l)) : null;
    const priorATR = atr(state.history.slice(-(METRIC_BARS - 1))).at(-1);
    state.latestPatterns = inspectPriceAction(bar, previous, { high, low },
      state.latestPatterns.filter(item => item.type === 'breakout'), priorATR, observedAt);
    state.patterns.push(...state.latestPatterns);
    if (state.patterns.length > 256) state.patterns.splice(0, state.patterns.length - 256);
    const stored = { ...bar };
    candleOrigins.set(stored, bar);
    state.history.push(stored);
    if (state.history.length > RETAINED_BARS) state.history.shift();
    for (const structure of Object.values(state.structures)) advanceStructure(structure, state.history, observedAt);
    state.cursor = { t: bar.t, end: bar.end };
    state.observedAt = observedAt;
  }
  return state;
}

function snapshotScale(scale) {
  const high = scale.high && { ...scale.high }, low = scale.low && { ...scale.low };
  return { ...scale, high, low,
    swings: scale.swings.map(swing => swing === scale.high ? high : swing === scale.low ? low : { ...swing }),
    breaks: scale.breaks.map(event => ({ ...event })) };
}

export function marketContext(state, {
  asOf = state.observedAt ?? state.cursor?.end ?? 0, profile = 'standard', feed = null, sharedMetrics
} = {}) {
  if (!Number.isFinite(asOf) || asOf < Math.max(state.observedAt ?? 0, state.cursor?.end ?? 0)) {
    throw new RangeError('Per un contesto storico riprodurre solo le osservazioni già disponibili');
  }
  const structure = state.structures[profile];
  if (!structure) throw new RangeError('Profilo swing non valido');
  // A higher timeframe often shares its latest confirmed bar over several trigger observations.
  // Session, data freshness and the as-of timestamp still belong to each observation.
  const cursor = state.history.at(-1);
  const source = cursor && candleOrigins.get(cursor);
  const reusable = source && sharedMetrics;
  let metrics = reusable?.get?.(source) ?? metricCache.get(state);
  if (!metrics || metrics.cursor !== (source ?? cursor)) {
    const recent = state.history.slice(-METRIC_BARS);
    metrics = { cursor: source ?? cursor, momentum: measureMomentum(recent), volatility: measureVolatility(recent),
      previousVolatility: measureVolatility(recent.slice(0, -1)) };
    if (reusable) reusable.set(source, metrics);
    else metricCache.set(state, metrics);
  }
  const { momentum, volatility } = metrics;
  const { direction, trend, regime, reasons } = classifyRegime(momentum, volatility);
  const session = measureSessions(state.history, state.instrument, state.timeframe, asOf);
  const current = cursor;
  const quality = !current ? 'empty' : feed?.healthy === false ||
    inspectBars(state.instrument, state.timeframe, [current], asOf).stale ? 'degraded' :
    state.history.length < CONTEXT_WARMUP ? 'incomplete' : 'good';
  const diagnostics = { status: quality, confirmedBars: state.history.length, gapCount: state.gapCount,
    lastCloseAt: current?.end ?? null, lastObservedAt: state.observedAt, feedStatus: feed?.message ?? null };
  if (quality !== 'good') reasons.push(quality === 'degraded' ?
    'Feed degradato: il contesto usa le ultime barre accettate' : 'Storico confermato insufficiente o assente');
  if (state.gapCount) reasons.push('Analisi riavviata sul segmento continuo dopo una lacuna');
  return {
    lastBar: current ? { t: current.t, end: current.end, o: current.o, h: current.h, l: current.l, c: current.c } : null,
    version: VERSION, instrument: state.instrument.id, timeframe: state.timeframe, asOf, profile,
    direction, trend, regime, structure: { internal: snapshotScale(structure.internal), external: snapshotScale(structure.external) },
    levels: measureLevels(state.history, structure, session, volatility.atr, state.toleranceATR), momentum: { ...momentum },
    volatility: { ...volatility }, previousVolatility: { ...metrics.previousVolatility }, patterns: state.latestPatterns.map(event => ({ ...event })),
    patternHistory: state.patterns.map(event => ({ ...event })),
    session, dataQuality: diagnostics, reasons
  };
}
