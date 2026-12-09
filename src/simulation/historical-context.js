import { brokerCalendarLabel, brokerWindows } from '../broker/calendar.js';
import { frames, GRACE, hasGap, inspectBars, nyDate, session } from '../market.js';
import { CONTEXT_WARMUP, createMarketIntelligence, updateMarketIntelligence } from '../intelligence/context.js';
import { aggregateBars, SOURCES } from '../multi-timeframe/aggregation.js';
import { isMomentum, requiresMomentumGuide } from '../momentum/variants.js';
import { isBaseline } from './baseline-variants.js';
import { simulationFrames, simulationRoles } from './data.js';

const DAY = frames.D1.ms;
const DERIVED = 'historical-aggregate';
const arrival = bar => bar.availableAt ?? bar.end + GRACE;
const confirmed = (bar, end) => !bar.displayOnly && !bar.provisional && arrival(bar) <= end;

export function localHistoryPossible(source, target, instrument) {
  // Fixed intraday buckets have an explicit convention. Native H4 and D1 remain required.
  return !instrument?.brokerSource && ['M15', 'H1'].includes(target) && SOURCES[target].includes(source);
}

export function historicalWarmup(instrument, timeframe, start) {
  const size = timeframe === 'M1' ? null : frames[timeframe]?.ms;
  if (!size) return start - 5 * DAY;
  if (instrument.brokerSource) {
    if (!instrument.brokerCalendar) throw new RangeError(brokerCalendarLabel(instrument));
    const limit = start - GRACE, floor = limit - 365 * DAY;
    const windows = brokerWindows(instrument.brokerCalendar, floor, limit);
    const coarse = ['H1', 'H4', 'D1'].includes(timeframe);
    const slots = new Set();
    for (const window of windows.reverse()) {
      const first = (coarse ? Math.floor : Math.ceil)(Math.max(floor, window.start) / size) * size;
      const last = Math.min(limit - size, coarse ? window.end - 1 : window.end - size);
      for (let t = Math.floor(last / size) * size; t >= first; t -= size) {
        slots.add(t);
        // Keep extra history for broker periods whose opening tick differs from the bucket edge.
        if (slots.size >= CONTEXT_WARMUP + 5) return Math.max(floor, t - size);
      }
    }
    throw new RangeError('Calendario cTrader insufficiente per il warm-up ' + timeframe);
  }
  let remaining = CONTEXT_WARMUP + 1;
  for (let day = nyDate(start) + DAY; day >= nyDate(start) - 370 * DAY; day -= DAY) {
    const hours = session(instrument.market, day, instrument);
    if (!hours) continue;
    const availableUntil = Math.min(hours.end, start - GRACE);
    if (availableUntil <= hours.start) continue;
    if (timeframe === 'D1') remaining -= Number(availableUntil === hours.end);
    else remaining -= Math.floor(Math.max(0, availableUntil - Math.ceil(hours.start / size) * size) / size);
    if (remaining <= 0) return hours.start;
  }
  throw new RangeError('Calendario insufficiente per calcolare il warm-up ' + timeframe);
}

export function requiresHistoricalContext(variant) {
  return !isBaseline(variant) && (!isMomentum(variant) || requiresMomentumGuide(variant)) &&
    variant !== 'opening-pulse' && variant !== 'structure-flow';
}

export function prepareHistoricalContext(dataset, options) {
  const { instrument } = dataset;
  const { frame, start, end, profile = 'scalping' } = options;
  const required = simulationFrames({ ...options, profile });
  const mtf = options.variants.some(requiresHistoricalContext) && Boolean(simulationRoles(frame, profile));
  const stats = {}, series = {};
  for (const target of required) {
    const input = (dataset.series[target] ?? []).filter(bar => confirmed(bar, end));
    const native = input.map(bar => ({ ...bar, source: 'native', availableAt: arrival(bar) }));
    const lower = (dataset.series[frame] ?? []).filter(bar => confirmed(bar, end));
    const derived = !native.length && localHistoryPossible(frame, target, instrument) ?
      aggregateBars(instrument, frame, target, lower.map(bar => ({ ...bar, availableAt: arrival(bar) })), end)
        .map(bar => ({ ...bar, source: DERIVED, availableAt: Math.max(bar.availableAt, bar.end + GRACE) })) : [];
    const rows = native.length ? native : derived;
    const ordered = [...rows].sort((a, b) => a.availableAt - b.availableAt || a.t - b.t);
    let active = null, consecutive = 0, prior = null, processed = 0;
    stats[target] = {
      native: native.length, aggregate: derived.length, total: rows.length, required: mtf ? CONTEXT_WARMUP : 0,
      warmup: rows.filter(bar => bar.availableAt < start).length, concurrentReady: 0,
      hasOperational: rows.some(bar => bar.availableAt >= start),
      source: native.length ? 'native' : derived.length ? 'aggregate' : 'missing'
    };
    series[target] = {
      bars: rows,
      readiness(at) {
        while (processed < ordered.length && ordered[processed].availableAt <= at) {
          const bar = ordered[processed++];
          if (prior && bar.t <= prior.t) continue;
          consecutive = !prior || hasGap(instrument, prior.end, bar.t) ? 1 : consecutive + 1;
          prior = bar;
          active = bar;
        }
        return consecutive >= CONTEXT_WARMUP && !inspectBars(instrument, target, [active], at).stale;
      }
    };
  }
  // Test in decision time, before any strategy runs. An isolated window may still become ready after an incomplete warm-up.
  let ready = 0, sampled = 0;
  if (mtf) for (const trigger of [...series[frame].bars].sort((a, b) => a.availableAt - b.availableAt || a.t - b.t)) {
    const at = trigger.availableAt;
    if (at < start) continue;
    sampled++;
    let aligned = true;
    for (const target of required.filter(key => key !== 'M1')) {
      if (series[target].readiness(at)) stats[target].concurrentReady++;
      else aligned = false;
    }
    if (aligned) ready++;
  }
  return { series: Object.fromEntries(Object.entries(series).map(([key, value]) => [key, value.bars])), stats, mtf, ready, sampled };
}

export function historicalContextError(plan, dataset, options) {
  if (!plan.mtf && options.variants.some(requiresHistoricalContext)) {
    return 'Contesto storico non disponibile: D1 non ha un timeframe guida superiore';
  }
  if (!plan.mtf || plan.ready) return null;
  const explanations = Object.entries(plan.stats).filter(([frame]) => frame !== 'M1').map(([frame, row]) =>
    frame + ': ' + (row.total === 0 ? 'assente' : row.concurrentReady === 0 ?
      'copertura insufficiente (' + row.warmup + ' warm-up, ' + row.total + ' disponibili, ' + row.required + ' consecutive richieste)' :
      'disponibile (' + row.total + ', ' + row.warmup + ' warm-up)'));
  return 'Backtest non avviato: nessun contesto causale sincronizzato · ' +
    [...explanations, ...(dataset.warnings ?? [])].join(' · ');
}

export function ingestHistorical(archive, frame, bars, at, onUsed) {
  const series = archive.series[frame];
  const intelligence = series.intelligence ??= createMarketIntelligence(archive.instrument, frame);
  const incoming = bars.filter(bar => bar.t > (intelligence.cursor?.t ?? -Infinity));
  updateMarketIntelligence(intelligence, incoming, at);
  archive.asOf = at;
  for (const bar of incoming) if (bar.source === DERIVED) onUsed?.(frame, bar, at);
}
