import { configure, initialState, processBatch } from '../engine.js';
import { frames, GRACE, hasGap } from '../market.js';
import { marketContext } from '../intelligence/context.js';
import { multiTimeframeContext } from '../multi-timeframe/analysis.js';
import { createMultiData, ingestNative } from '../multi-timeframe/data.js';
import { evaluateDecision } from '../strategies/decision.js';
import { simulationFrames, simulationRoles, VARIANTS } from './data.js';
import { performance, simulationCosts, sizePosition, valueTrade } from './performance.js';

export function createSimulation(dataset, options) {
  const { instrument } = dataset;
  const { frame, start, end, profile = 'scalping', variant = 'baseline', threshold = 80, risk = {} } = options;
  if (!instrument || !Object.hasOwn(frames, frame) || !Number.isFinite(start) || !Number.isFinite(end) || start >= end ||
      !VARIANTS.some(([id]) => id === variant) || ![70, 80, 90].includes(threshold)) throw new RangeError('Configurazione simulazione non valida');
  const costs = simulationCosts(options.costs);
  const experimental = variant !== 'baseline';
  const roles = experimental ? simulationRoles(frame, profile) : null;
  const needed = simulationFrames({ frame, profile, variants: [variant] });
  const missing = needed.filter(key => !dataset.series[key]?.length);
  const warnings = [...(dataset.warnings ?? [])];
  if (missing.length) warnings.push('Timeframe assenti: ' + missing.join(', '));
  if (experimental && !roles) warnings.push('Su D1 è disponibile la sola Baseline: manca un timeframe guida superiore.');
  const events = needed.flatMap(key => {
    let last = -Infinity;
    return (dataset.series[key] ?? []).flatMap(bar => {
      if (bar.displayOnly || bar.provisional) return [];
      if (bar.t <= last || ![bar.t, bar.end, bar.o, bar.h, bar.l, bar.c].every(Number.isFinite) || !(bar.t < bar.end) ||
          bar.l <= 0 || bar.l > Math.min(bar.o, bar.c) || bar.h < Math.max(bar.o, bar.c)) throw new RangeError('Serie canonica non valida: ' + key);
      last = bar.t;
      const at = bar.availableAt ?? bar.end + GRACE;
      if (!Number.isFinite(at) || at < bar.end + GRACE) throw new RangeError('Barra non ancora confermata: ' + key);
      return at <= end ? [{ bar, frame: key, at }] : [];
    });
  });
  events.sort((a, b) => a.at - b.at || Number(a.frame === frame) - Number(b.frame === frame) ||
    frames[b.frame].ms - frames[a.frame].ms || a.bar.t - b.bar.t);
  const batches = [];
  let lastCounted = -Infinity, total = 0;
  for (const event of events) {
    const group = batches.at(-1);
    if (group?.at === event.at && group.frame === event.frame) group.bars.push(event.bar);
    else batches.push({ frame: event.frame, at: event.at, bars: [event.bar] });
    if (event.frame === frame && event.bar.t > lastCounted) {
      lastCounted = event.bar.t;
      if (event.at >= start) total++;
    }
  }
  let state, archive, cursor, seen, gaps, gapLocked, lastTrigger, equity, trades, fill, balance, previous, regimes, decisionChecks;
  function reset() {
    state = initialState();
    configure(state, { enabled: true, threshold }, start - 1);
    archive = createMultiData(instrument);
    cursor = 0;
    seen = [];
    gaps = 0;
    gapLocked = false;
    lastTrigger = null;
    equity = [{ at: start, capital: costs.capital }];
    trades = [];
    fill = null;
    balance = costs.capital;
    previous = null;
    regimes = new Map();
    decisionChecks = 0;
  }
  reset();

  function advance(item) {
    const { frame: current, bars, at } = item;
    // Historical request time is modeled as availability, or supplied by the input.
    ingestNative(archive, current, { bars, requestedAt: at, observedAt: at }, { targets: needed });
    if (current !== frame) return false;
    const visible = at >= start;
    let accepted = [];
    for (const bar of bars) {
      if (lastTrigger && bar.t <= lastTrigger.t) continue;
      if (lastTrigger && hasGap(instrument, lastTrigger.end, bar.t)) {
        if (visible) gaps++;
        if (state.positions[instrument.id]) gapLocked = true;
        else {
          // No fill is invented inside an unknown segment.
          delete state.series[instrument.id + '|' + frame];
          previous = null;
          if (!visible) accepted = [];
        }
      }
      lastTrigger = bar;
      accepted.push(bar);
    }
    const bar = accepted.at(-1);
    if (!bar) return false;
    const newSignalIndex = state.signals.length, newOperationIndex = state.operations.length;
    let snapshot;
    const getSnapshot = (config = { profile, roles }) =>
      snapshot ??= roles ? multiTimeframeContext(archive, at, config) : null;
    if (!gapLocked) {
      processBatch(state, {
        instrument, frame, bars: accepted, observedAt: at, entryAfter: start - 1, allowEntries: visible,
        entryDecision: experimental ? (_bar, time) => {
          if (!roles) return { state: 'noTrade', reason: 'D1 senza timeframe guida superiore' };
          return evaluateDecision(getSnapshot(), { at: time, previous, settings: { ...risk, minimumScore: threshold },
            enabledStrategies: variant === 'multi' ? undefined : [variant] });
        } : undefined,
        onDecision: decision => {
          previous = decision;
          // Count trigger observations with a usable snapshot, including legitimate NO TRADE.
          if (getSnapshot() && !getSnapshot().confluence.missing.length) decisionChecks++;
        },
        contextForExit: position => getSnapshot({ profile: position.setup.profile, roles: position.setup.roles }),
        onFill: position => {
          fill = sizePosition(position, balance, costs, regimes.get(position.id));
          return Boolean(fill);
        }
      });
      if (!experimental) {
        const series = state.series[instrument.id + '|' + frame];
        if (visible && series?.info?.healthy) decisionChecks++;
        for (const signal of state.signals.slice(newSignalIndex)) {
          if (signal.type === 'CLOSE') continue;
          const intel = archive.series[frame].intelligence;
          regimes.set(signal.positionId, intel?.cursor ? marketContext(intel, { asOf: at }).regime : 'unknown');
        }
      }
      for (const position of state.operations.slice(newOperationIndex)) {
        if (!position.exit || fill?.id !== position.id) continue;
        // Intrabar time is unknown. Use bar close for overnight accrual in that case.
        const trade = { ...fill, ...valueTrade(fill, position.exit.price, position.exit.at ?? bar.end, costs), reason: position.exit.reason };
        trades.push(trade);
        balance += trade.net;
        fill = null;
      }
    }
    if (!visible) return false;
    seen.push(...accepted);
    if (!gapLocked) equity.push({ at, capital: balance + (fill ? valueTrade(fill, bar.c, bar.end, costs).net : 0) });
    return true;
  }

  function step() {
    while (cursor < batches.length && seen.length < total) {
      if (advance(batches[cursor++])) return true;
    }
    return false;
  }
  function report({ lightweight = false } = {}) {
    const stats = performance(costs.capital, equity, trades, state.positions[instrument.id]?.entry ? 1 : 0, { groups: !lightweight });
    return { variant, source: dataset.source, frame, instrument: instrument.id, start, end, total, processed: seen.length,
      equity: [...equity], trades: [...trades], stats, gaps, gapLocked, decisionChecks,
      cancellations: state.operations.filter(operation => operation.status === 'cancelled').length,
      warnings: [...warnings, ...(gaps ? ['Lacune di mercato sul trigger: ' + gaps] : []),
        ...(gapLocked ? ['Posizione sospesa: percorso dei prezzi mancante dopo l’ingresso'] : [])] };
  }
  function view() {
    const from = seen[Math.max(0, seen.length - 300)]?.t ?? Infinity;
    return {
      bars: seen.slice(-300), marks: state.signals.filter(event => event.candleAt >= from),
      position: state.positions[instrument.id] ? structuredClone(state.positions[instrument.id]) : null,
      progress: seen.length, total, previous, warnings, gapLocked
    };
  }
  return { step, reset, view, report };
}

export function runComparison(dataset, options, onProgress) {
  return options.variants.map(variant => {
    const replay = createSimulation(dataset, { ...options, variant });
    let count = 0;
    while (replay.step()) if (++count % 250 === 0) onProgress?.(variant, count);
    onProgress?.(variant, count);
    return replay.report();
  });
}
