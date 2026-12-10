import { frames, GRACE, hasGap, inspectBars, MINUTE, sameBar } from '../market.js';
import { CONTEXT_WARMUP, createMarketIntelligence, marketContext, updateMarketIntelligence } from '../intelligence/context.js';
import { aggregateBars, compareBuckets, SOURCES } from './aggregation.js';

export const FRAME_ORDER = ['D1', 'H4', 'H1', 'M15', 'M5'];
const ASCENDING = [...FRAME_ORDER].reverse();
const LIMITS = { M1: 300, M5: 1600, M15: 1000, H1: 800, H4: 650, D1: 650 };
const VERIFIED = 3;
const RECHECK = 1440 * MINUTE;
const WARMUP_RETRY = 360 * MINUTE;

function segments(instrument, bars) {
  const groups = [];
  for (const bar of bars) {
    const group = groups.at(-1);
    if (!group || hasGap(instrument, group.at(-1).end, bar.t)) groups.push([bar]);
    else group.push(bar);
  }
  return groups;
}
const newSeries = () => ({
  native: [], requestedAt: -1, verified: {}, gap: false, lastDisputeAt: null, revisions: false,
  error: null, intelligence: null, receivedAt: null
});
export const createMultiData = instrument => ({
  instrument: { ...instrument }, asOf: 0,
  series: Object.fromEntries((instrument.brokerSource ? ['M1', ...ASCENDING] : ASCENDING).map(frame => [frame, newSeries()]))
});

function advanceClock(state, asOf) {
  if (!Number.isFinite(asOf) || asOf < state.asOf) throw new RangeError('Osservazioni multi-timeframe fuori sequenza');
  state.asOf = asOf;
}
function verify(series, candidates, source, asOf) {
  const proof = series.verified[source] ??= { count: 0, checkedThrough: -1, verifiedAt: null };
  let index = 0;
  for (const native of series.native) {
    if (native.t <= proof.checkedThrough) continue;
    while (candidates[index]?.end <= native.t) index++;
    const overlapping = candidates[index];
    if (!overlapping || overlapping.t >= native.end) continue;
    const outcome = compareBuckets(overlapping, native);
    proof.checkedThrough = native.t;
    if (outcome === 'conflict') {
      proof.verifiedAt = null;
      proof.count = 0;
      proof.conflictAt = native.t;
    } else {
      proof.count = Math.min(VERIFIED, proof.count + 1);
      if (proof.count === VERIFIED && proof.verifiedAt === null) {
        proof.verifiedAt = asOf;
        proof.conflictAt = null;
      }
    }
  }
  return proof;
}

function advanceSeries(state, frame, asOf, onUsed, warmup = CONTEXT_WARMUP) {
  const { instrument } = state, series = state.series[frame];
  const available = new Map(series.native.map(bar => [bar.t, bar]));
  for (const source of SOURCES[frame]) {
    const sourceSeries = state.series[source];
    if (sourceSeries.revisions || sourceSeries.validation?.blocked) continue;
    const candidates = aggregateBars(instrument, source, frame, sourceSeries.native, asOf);
    if (!candidates.length) continue;
    const proof = verify(series, candidates, source, asOf);
    if (proof.verifiedAt === null || series.receivedAt === null || asOf - series.receivedAt > RECHECK ||
        series.revisions || series.validation?.blocked) continue;
    let nativeIndex = 0;
    for (const bar of candidates) {
      while (series.native[nativeIndex]?.end <= bar.t) nativeIndex++;
      if (series.native[nativeIndex]?.t < bar.end || available.has(bar.t)) continue;
      available.set(bar.t, { ...bar, availableAt: Math.max(bar.availableAt, proof.verifiedAt) });
    }
  }
  const intelligence = series.intelligence ??= createMarketIntelligence(instrument, frame);
  function apply(rows) {
    updateMarketIntelligence(intelligence, rows, asOf);
    if (onUsed) for (const bar of rows) if (bar.source === 'local') onUsed(frame, bar, asOf);
  }
  const frozen = intelligence.history.filter(bar => bar.source === 'local');
  let next = 0;
  for (const native of series.native) {
    while (frozen[next]?.end <= native.t) next++;
    const before = frozen[next];
    if (before && compareBuckets(before, native) === 'conflict') {
      series.lastDisputeAt = Math.max(series.lastDisputeAt ?? -1, before.t);
    }
  }
  const ordered = [...available.values()].sort((a, b) => a.t - b.t);
  const nativeSegments = segments(instrument, series.native);
  const usableNative = nativeSegments.findLast(group => group.length >= CONTEXT_WARMUP);
  if (!intelligence.cursor) {
    const groups = segments(instrument, ordered);
    const initial = usableNative ?
      groups.find(group => group.some(bar => bar.t === usableNative.at(-1).t)) ?? usableNative :
      groups.findLast(group => group.length >= CONTEXT_WARMUP) ?? groups.at(-1);
    if (initial?.length) apply(initial);
    series.gap = Boolean(series.native.at(-1)?.t > (intelligence.cursor?.t ?? -Infinity));
    return;
  }

  // Late native history can warm indicators without rerunning emitted swing/BOS or signal events.
  if (intelligence.history.length < warmup) {
    const head = intelligence.history[0];
    const prefix = nativeSegments.findLast(group => group[0].t < head.t && (group.at(-1).t >= head.t ||
      !hasGap(instrument, group.at(-1).end, head.t)))?.filter(bar => bar.t < head.t) ?? [];
    if (prefix.length && !hasGap(instrument, prefix.at(-1).end, head.t)) {
      intelligence.history = [...prefix, ...intelligence.history].slice(-640);
    }
  }

  let previous = intelligence.history.at(-1), gap = false;
  const incoming = [];
  for (const bar of ordered) {
    if (bar.t <= intelligence.cursor.t) continue;
    if (hasGap(instrument, previous.end, bar.t)) {
      // A detached local suffix cannot displace a usable native segment.
      gap = series.native.at(-1)?.t >= bar.t;
      break;
    }
    incoming.push(bar);
    previous = bar;
  }
  if (incoming.length) apply(incoming);
  // A new native segment with full warm-up may recover an unresolved older gap.
  if (gap && usableNative && usableNative[0].t > intelligence.cursor.t) {
    apply(usableNative);
    gap = series.native.at(-1).t > intelligence.cursor.t;
  }
  series.gap = gap;
}

export function ingestNative(state, frame, { bars, displayBars, validation, requestedAt, observedAt }, { asOf = observedAt, targets = ASCENDING, onUsed, warmups } = {}) {
  const series = frame === 'M1' && state.instrument.brokerSource ? state.series.M1 ??= newSeries() : state.series[frame];
  if (!series || !Number.isFinite(requestedAt) || !Number.isFinite(observedAt) ||
      requestedAt > observedAt || asOf < observedAt) throw new RangeError('Batch multi-timeframe non valido');
  if (series.requestedAt >= requestedAt) return false;
  for (const [index, bar] of bars.entries()) {
    if (!bar || ![bar.t, bar.end, bar.o, bar.h, bar.l, bar.c].every(Number.isFinite) ||
        bar.t >= bar.end || bar.l <= 0 || bar.l > Math.min(bar.o, bar.c) || bar.h < Math.max(bar.o, bar.c) ||
        index > 0 && bars[index - 1].t >= bar.t) throw new RangeError('Barre native non canoniche');
  }
  advanceClock(state, asOf);
  const accepted = new Map(series.native.map(bar => [bar.t, bar]));
  let revisions = false;
  for (const bar of bars) {
    if (bar.provisional || bar.displayOnly || bar.end + GRACE > requestedAt) continue;
    const old = accepted.get(bar.t);
    if (old) revisions ||= !sameBar(old, bar);
    else accepted.set(bar.t, { ...bar, source: 'native', availableAt: observedAt });
  }
  series.native = [...accepted.values()].sort((a, b) => a.t - b.t).slice(-LIMITS[frame]);
  series.requestedAt = requestedAt;
  const latest = (displayBars ?? bars).at(-1);
  series.lastResponse = { at: observedAt, requestedAt,
    bar: latest ? { t: latest.t, end: latest.end, displayOnly: Boolean(latest.displayOnly), dateLabel: latest.dateLabel } : null };
  if (displayBars?.length) {
    const cached = new Map((series.display ?? []).map(bar => [bar.sourceAt ?? bar.t, bar]));
    for (const bar of displayBars) cached.set(bar.sourceAt ?? bar.t, bar);
    series.display = [...cached.values()].sort((a, b) => a.t - b.t).slice(-300);
  }
  series.validation = validation ?? null;
  // Verification ages from the latest native confirmation actually returned.
  if (series.native.length && bars.some(bar => !bar.provisional && !bar.displayOnly && bar.t === series.native.at(-1).t &&
      bar.end + GRACE <= requestedAt)) series.receivedAt = observedAt;
  series.revisions = revisions;
  series.error = null;
  if (frame === 'M1') return true;
  for (const target of targets) {
    if (target === frame || SOURCES[target].includes(frame)) advanceSeries(state, target, asOf, onUsed, Math.max(CONTEXT_WARMUP, warmups?.[target] ?? 0));
  }
  return true;
}

export function recordFeedFailure(state, frame, error, now, priority = 'analysis') {
  const series = state.series[frame] ??= newSeries();
  const attempts = (series.error?.attempts ?? 0) + 1;
  const access = [401, 403, 404].includes(error.status);
  const delay = Math.min(60, (access ? 15 : 3) * 2 ** Math.min(5, attempts - 1)) * MINUTE;
  series.error = {
    status: error.status ?? null, kind: access ? 'access' : error.kind ?? 'provider',
    message: error.message, attempts, priority, at: now, retryAt: error.retryAt ?? now + delay
  };
}

export function dataStatus(state, frame, asOf) {
  if (!Number.isFinite(asOf) || asOf < state.asOf) throw new RangeError('Riprodurre le osservazioni prima di leggere uno snapshot storico');
  const series = state.series[frame] ?? newSeries();
  const history = frame === 'M1' ? series.native : series.intelligence?.history ?? [];
  const last = history.at(-1), quote = series.display?.find(bar => bar.t > (last?.t ?? Infinity));
  const inspection = last && inspectBars(state.instrument, frame, quote && state.instrument.brokerSource ? [last, { ...quote, provisional: true }] : [last], asOf);
  const requiredBars = frame === 'M1' ? 1 : CONTEXT_WARMUP;
  const stale = Boolean(inspection?.stale);
  const disputed = series.lastDisputeAt !== null &&
    history.slice(-300)[0]?.t <= series.lastDisputeAt;
  const localFresh = last?.source === 'local' && !stale && !disputed &&
    series.verified[last.sourceFrame]?.verifiedAt != null && !state.series[last.sourceFrame].revisions && series.receivedAt !== null && asOf - series.receivedAt <= RECHECK;
  const error = localFresh ? null : series.error;
  const unhealthy = disputed || series.revisions || series.gap || stale || series.validation?.blocked || Boolean(error) ||
    Boolean(last?.source === 'local' && !localFresh);
  const message = disputed ? 'Divergenza tra aggregato e dato nativo' :
    series.validation?.blocked ? 'Validazione locale · segnali sospesi' : series.revisions ? 'Revisioni del dato nativo' : series.gap ? 'Lacuna nel feed' :
    error?.message ?? (stale ? 'Dati obsoleti' : last?.source === 'local' && !localFresh ? 'Verifica nativa scaduta' :
      !last ? 'In attesa di dati' : history.length < requiredBars ? 'Storico insufficiente' :
      inspection.message);
  return { status: unhealthy ? 'degraded' : !last ? 'missing' : history.length < requiredBars ? 'warming' : 'ready',
    availableBars: history.length, requiredBars,
    provider: state.instrument.brokerSource ? 'cTrader demo' : 'Twelve Data',
    expectedCloseAt: inspection?.expectedEnd ?? null,
    nativeBars: series.native.length,
    message, stale, source: last?.source ?? null, sourceFrame: last?.sourceFrame ?? null, lastPrice: last?.c ?? null,
    lastCloseAt: last?.end ?? null, lastConfirmedBars: history.slice(-3).map(bar => bar.end), lastObservationAt: series.intelligence?.observedAt ?? series.receivedAt,
    ageMs: last ? asOf - last.end : null, retryAt: series.error?.retryAt ?? null };
}

export function synchronizedFrames(state, asOf, sharedMetrics) {
  return Object.fromEntries(FRAME_ORDER.map(frame => {
    const data = dataStatus(state, frame, asOf);
    const intelligence = state.series[frame].intelligence;
    return [frame, { data, context: intelligence?.cursor ? marketContext(intelligence, {
      asOf, sharedMetrics, feed: { healthy: data.status !== 'degraded', message: data.message }
    }) : null }];
  }));
}

export function refreshDue(state, frame, now) {
  const series = state.series[frame];
  if (!series) return true;
  if (series.error?.retryAt > now) return false;
  if (warmupRequest(state, frame, now)) return true;
  if (['H4', 'D1'].includes(frame) && (series.validation?.blocked || series.gap) &&
      now - series.requestedAt < 30 * MINUTE) return false;
  if (series.receivedAt === null || now - series.receivedAt >= RECHECK) return true;
  return ['degraded', 'missing'].includes(dataStatus(state, frame, now).status);
}

export function requestAnchor(state, frame) {
  // Before recovering a gap, retain the last contiguous candle as the paging anchor.
  return frame === 'M1' ? state.series.M1?.native.at(-1) : state.series[frame].intelligence?.history.at(-1);
}

export function warmupRequest(state, frame, now) {
  const series = state.series[frame];
  if (frame === 'M1') return 0;
  if (series.warmupAttemptAt != null && now - series.warmupAttemptAt < WARMUP_RETRY) return 0;
  if (frame === 'H4' || frame === 'D1') {
    return (series.intelligence?.history.length ?? 0) < CONTEXT_WARMUP ? 600 : 0;
  }
  if (!state.instrument.brokerSource && frame === 'H1' && (state.series.H4.intelligence?.history.length ?? 0) < CONTEXT_WARMUP &&
      series.native.length < 4 * CONTEXT_WARMUP) return 480;
  return 0;
}
