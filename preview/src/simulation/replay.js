import { createFusion, evaluateFusion, mergeFusion, observeFusion, FUSION } from '../institutional/decision.js';
import { importedCalendarAt } from '../institutional/inputs.js';
import { prepareProfit, profitBar } from '../institutional/profit.js';
import { atr } from '../indicators.js';
import { CHART_LIMIT } from '../chart-viewport.js';
import { countEntryCheck, labScenarios, strategyExclusion } from './lab.js';
import { createPriceStudy, isPriceStudy, observeStructureStudy, priceStudyContext, STUDY_GATE } from '../price-action/modules.js';
import { ingestOpeningMinutes, openingSettings } from '../price-action/opening-pulse.js';
import { configure, initialState, processBatch } from '../engine.js';
import { frames, GRACE, hasGap, inspectBars, MINUTE } from '../market.js';
import { baselineFilters, baselineQualityGate, isBaseline, stopReferenceATR, weekendCutoff, weekendEntryAllowed } from './baseline-variants.js';
import { compareOutOfSample, expandingSelection, validationWindows } from './validation.js';
import { dailyEquity, outcomeDiagnostics, recordEntry, signalDiagnostics, trackExcursion, tradeDiagnostics } from '../capital/diagnostics.js';
import { marketContext } from '../intelligence/context.js';
import { multiTimeframeContext } from '../multi-timeframe/analysis.js';
import { createMultiData, ingestNative } from '../multi-timeframe/data.js';
import { baseline } from '../strategy.js';
import { evaluateDecision } from '../strategies/decision.js';
import { simulationFrames, simulationFrameSize, simulationRoles, ALL_VARIANTS } from './data.js';
import { allocateCapital, capitalSettings, capitalStatus, createCapitalBook, markCapital, settleCapital, settleCapitalPartial } from '../capital/engine.js';
import { dailySummary, observeDay } from '../capital/daily.js';
import { capitalScenarios, riskResearch } from '../capital/research.js';
import { performance, simulationCosts, sizePosition, valueTrade } from './performance.js';

export function createSimulation(dataset, options) {
  const { instrument } = dataset;
  const { frame, start, end, profile = 'scalping', variant = 'baseline', threshold = 80, risk = {}, costMultiplier = 1 } = options;
  if (!instrument || !Object.hasOwn(frames, frame) || !Number.isFinite(start) || !Number.isFinite(end) || start >= end ||
      !ALL_VARIANTS.some(([id]) => id === variant) || ![70, 80, 90].includes(threshold)) throw new RangeError('Configurazione simulazione non valida');
  const costs = simulationCosts(options.costs);
  const studyMode = isPriceStudy(variant);
  const capital = !studyMode && options.capital ? capitalSettings(options.capital) : null;
  const quote = candle => capital && costMultiplier !== 1 && candle.spreadTicks != null ?
    { ...candle, spreadTicks: candle.spreadTicks * costMultiplier } : candle;
  const starting = capital?.initial ?? costs.capital;
  if (capital && !capital.brokers[instrument.id]) throw new RangeError('Specifiche broker richieste per ' + instrument.id);
  const fusionOptions = options.fusion ?? {};
  const usesFusion = variant === FUSION || variant === 'multi' && fusionOptions.multi;
  const experimental = !studyMode && !isBaseline(variant);
  const strategy = !studyMode && !experimental && variant !== 'baseline' ? { ...baseline, version: baseline.version + '+' + variant + '/1' } : undefined;
  const filters = baselineFilters(options.filters);
  const delay = filters.latencyMinutes * MINUTE;
  const roles = experimental || variant === 'structure-flow' ? simulationRoles(frame, profile) : null;
  const studyOptions = { operating: frame, guide: roles?.structure, opening: openingSettings(options.opening) };
  const needed = simulationFrames({ frame, profile, variants: [variant] });
  const missing = needed.filter(key => !dataset.series[key]?.length);
  const warnings = [...(dataset.warnings ?? [])];
  if (missing.length) warnings.push('Timeframe assenti: ' + missing.join(', '));
  if (studyMode) warnings.push(STUDY_GATE);
  if (experimental && !roles) warnings.push('Su D1 è disponibile la sola Baseline: manca un timeframe guida superiore.');
  const events = needed.flatMap(key => {
    let last = -Infinity;
    return (dataset.series[key] ?? []).flatMap(bar => {
      if (bar.displayOnly || bar.provisional) return [];
      if (bar.t <= last || ![bar.t, bar.end, bar.o, bar.h, bar.l, bar.c].every(Number.isFinite) || !(bar.t < bar.end) ||
          bar.l <= 0 || bar.l > Math.min(bar.o, bar.c) || bar.h < Math.max(bar.o, bar.c)) throw new RangeError('Serie canonica non valida: ' + key);
      for (const [field, minimum] of [['spreadTicks', 0], ['quoteToEur', Number.MIN_VALUE]]) {
        if (bar[field] !== undefined && (!Number.isFinite(bar[field]) || bar[field] < minimum)) {
          throw new RangeError('Metadato di esecuzione non valido: ' + field);
        }
      }
      last = bar.t;
      const at = bar.availableAt ?? bar.end + GRACE;
      if (!Number.isFinite(at) || at < bar.end + GRACE) throw new RangeError('Barra non ancora confermata: ' + key);
      return at <= end ? [{ bar, frame: key, at }] : [];
    });
  });
  events.sort((a, b) => a.at - b.at || Number(a.frame === frame) - Number(b.frame === frame) ||
    simulationFrameSize(b.frame) - simulationFrameSize(a.frame) || a.bar.t - b.bar.t);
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
  let state, archive, cursor, seen, gaps, gapLocked, lastTrigger, equity, trades, fill, balance, previous, snapshots, decisionChecks, book, observedDays, studies, study, openings, entryChecks, entryReasons, fusionModel;
  function reset() {
    state = initialState();
    configure(state, { enabled: true, threshold }, start - 1);
    archive = createMultiData(instrument);
    cursor = 0;
    seen = [];
    gaps = 0;
    gapLocked = false;
    lastTrigger = null;
    book = capital ? createCapitalBook(starting) : null;
    equity = [{ at: start, capital: starting }];
    trades = [];
    fill = null;
    balance = starting;
    previous = null;
    snapshots = new Map();
    observedDays = {};
    decisionChecks = 0;
    studies = studyMode ? createPriceStudy() : null;
    study = null;
    openings = new Map();
    entryChecks = {};
    entryReasons = {};
    fusionModel = usesFusion ? createFusion(fusionOptions.price) : null;
  }
  reset();

  function advance(item) {
    const { frame: current, bars, at } = item;
    if (current === 'M1') {
      if (variant === 'opening-pulse') ingestOpeningMinutes(studies.opening, bars, at);
      return false;
    }
    // Historical request time is modeled as availability, or supplied by the input.
    ingestNative(archive, current, { bars, requestedAt: at, observedAt: at }, { targets: needed.filter(interval => interval !== 'M1') });
    if (variant === 'structure-flow') observeStructureStudy(studies, archive, frame, roles?.structure, at);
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
    const newOperationIndex = state.operations.length;
    let snapshot;
    if (visible && !gapLocked) {
      observeDay({ days: observedDays }, at);
      if (book) observeDay(book, at);
    }
    let technical;
    function context() {
      const current = archive.series[frame].intelligence;
      return technical ??= current?.cursor ? marketContext(current, { asOf: at }) : null;
    }
    const broker = capital?.brokers[instrument.id];
    const getSnapshot = (config = { profile, roles }) =>
      snapshot ??= roles ? multiTimeframeContext(archive, at, config) : null;
    if (studyMode && visible) {
      study = priceStudyContext(studies, variant, instrument, at, studyOptions);
      for (const row of study.windows ?? []) if (row.open <= at && row.expires > start) openings.set(row.key, row);
    }
    if (!studyMode && !gapLocked) {
      processBatch(state, {
        instrument, frame, strategy, bars: accepted, observedAt: at, entryAfter: start - 1, allowEntries: visible,
        entryDecision: experimental ? (_bar, time) => {
          if (!roles) return { state: 'noTrade', reason: 'D1 senza timeframe guida superiore' };
          const settings = { ...risk, minimumScore: threshold };
          const current = getSnapshot();
          const ordinary = variant === FUSION ? null : evaluateDecision(current, { at: time, previous, settings,
            enabledStrategies: variant === 'multi' ? undefined : [variant] });
          if (!usesFusion) return ordinary;
          const trigger = current.frames[frame];
          if (trigger?.data.status === 'ready') observeFusion(fusionModel, instrument,
            archive.series[frame].intelligence.history, time, trigger.context, fusionOptions.setups);
          const macro = importedCalendarAt(fusionOptions.calendar, time);
          const fusion = evaluateFusion(fusionModel, current, { mode: fusionOptions.mode, at: time, settings,
            adaptive: fusionOptions.adaptive, enabledSetups: fusionOptions.setups?.enabled, macro, macroRules: { required: fusionOptions.requireCalendar, before: fusionOptions.macroBefore, after: fusionOptions.macroAfter,
              currencies: instrument.id === 'EUR/USD' ? ['USD', 'EUR'] : ['USD'] },
            account: book ? { enabled: true, settings: capital, book } : null, requireAccount: true,
            spreadTicks: quote(_bar).spreadTicks ?? broker?.spreadTicks, tickSize: broker?.tickSize });
          return ordinary ? mergeFusion(ordinary, fusion) : fusion;
        } : undefined,
        onEntryCheck: visible ? code => countEntryCheck(entryChecks, code) : undefined,
        onDecision: decision => {
          if (visible) for (const row of decision.strategies ?? []) strategyExclusion(entryReasons, row);
          previous = decision;
          // Count trigger observations with a usable snapshot, including legitimate NO TRADE.
          if (getSnapshot() && !getSnapshot().confluence.missing.length) decisionChecks++;
        },
        contextForExit: position => getSnapshot({ profile: position.setup.profile, roles: position.setup.roles }),
        decisionDelay: delay,
        entryFilter: variant === 'baseline' ? undefined : (candle, result) => {
          if (variant === 'baseline-weekend') return weekendEntryAllowed(instrument, frame, candle, at + delay);
          const spread = broker ? (quote(candle).spreadTicks ?? broker.spreadTicks) * broker.tickSize : candle.c * costs.spreadBps / 10_000;
          const referenceATR = variant === 'baseline-stop-atr' ?
            stopReferenceATR(archive.series[frame].intelligence.history, candle) : null;
          return baselineQualityGate(variant, { result, context: variant === 'baseline-no-range' ? context() : null,
            referenceATR, spread, filters });
        },
        scheduledExit: variant === 'baseline-weekend' ? (_position, candle) => {
          const cutoff = weekendCutoff(instrument, frame, candle.t);
          return cutoff !== null && candle.t >= cutoff ? 'PRE_WEEKEND' : null;
        } : undefined,
        onSignal: (signal, position) => {
          snapshots.set(position.id, signalDiagnostics(signal, position, context()?.regime));
        },
        onFill: (position, candle, observedAt) => {
          const snapshot = snapshots.get(position.id);
          recordEntry(snapshot, candle, instrument, frame, archive.series[frame].intelligence.history);
          if (variant === 'baseline-weekend' && !weekendEntryAllowed(instrument, frame, candle, candle.t) &&
              candle.t >= (weekendCutoff(instrument, frame, candle.t) ?? Infinity)) return false;
          if (book) {
            const result = allocateCapital(book, position, candle.t, capital, quote(candle));
            if (result.trade) {
              result.trade.regime = snapshot.signal.signalRegime;
              position.capitalStatus = 'allocated';
              const profit = prepareProfit(position, result.trade, fusionOptions.profit);
              if (profit) position.profit = profit;
            } else {
              position.capitalStatus = 'denied';
              position.capitalReason = result.reason;
            }
            return true; // Keep the technical sequence identical across risk profiles.
          }
          fill = sizePosition(position, balance, costs, snapshot.signal.signalRegime);
          return Boolean(fill);
        },
        manageProfit: (position, candle, observedAt, { evaluateExit, decisionDelay, reliable }) => {
          const trade = book?.open[position.id];
          if (!trade) return evaluateExit();
          const technical = context();
          const pivot = position.direction > 0 ? technical?.structure.internal.low : technical?.structure.internal.high;
          const result = profitBar(position, trade, quote(candle), observedAt, { delay: decisionDelay, reliable,
            confirmedATR: technical?.volatility.atr, swing: pivot?.price, abnormal: technical?.volatility.abnormal, exit: evaluateExit });
          for (const fill of result.fills) settleCapitalPartial(book, position.id, fill, quote(candle));
          return result.exit;
        },
        onPositionClosed: (position, candle, observedAt) => {
          const snapshot = snapshots.get(position.id);
          trackExcursion(snapshot, position, candle, true);
          const closed = book ? settleCapital(book, position, quote(candle), observedAt) :
            fill?.id === position.id ? { ...fill, ...valueTrade(fill, position.exit.price, position.exit.at ?? candle.end, costs),
              reason: position.exit.reason, observedAt } : null;
          if (closed) {
            Object.assign(closed, tradeDiagnostics(snapshot, closed));
            if (!book) {
              trades.push(closed);
              balance += closed.net;
              fill = null;
            }
          }
        },
        onPositionMark: (position, candle) => {
          trackExcursion(snapshots.get(position.id), position, candle);
          if (book) markCapital(book, position.id, candle.c, candle.end, quote(candle));
        }
      });
      if (!experimental) {
        const series = state.series[instrument.id + '|' + frame];
        if (visible && series?.info?.healthy) decisionChecks++;
      }
      for (const position of state.operations.slice(newOperationIndex)) snapshots.delete(position.id);
    }
    if (!visible) return false;
    seen.push(...accepted);
    if (!gapLocked) equity.push({ at, capital: book ? capitalStatus(book).equity :
      balance + (fill ? valueTrade(fill, bar.c, bar.end, costs).net : 0) });
    return true;
  }

  function step() {
    while (cursor < batches.length && seen.length < total) {
      if (advance(batches[cursor++])) return true;
    }
    return false;
  }
  function report({ lightweight = false } = {}) {
    const closed = book?.trades ?? trades;
    const active = book ? Object.keys(book.open).length : state.positions[instrument.id]?.entry ? 1 : 0;
    const stats = performance(starting, equity, closed, active, { groups: !lightweight });
    const coverageComplete = !lightweight && seen.length === total && Boolean(seen.length &&
      !hasGap(instrument, start, Math.max(start, seen[0].t - frames[frame].ms)) &&
      !inspectBars(instrument, frame, [seen.at(-1)], end).stale);
    const analysis = lightweight ? null : { ...outcomeDiagnostics(closed, Object.keys(observedDays)),
      equityDays: dailyEquity(equity, starting) };
    const details = book ? { currency: 'EUR', capitalProfile: options.capitalLabel ?? capital.profile,
      peakMargin: book.peakMargin, denied: book.denied, denials: { ...book.denials }, lastCapitalReason: state.positions[instrument.id]?.capitalReason ?? null,
      ...(lightweight ? {} : { daily: dailySummary(book, capital.daily),
        research: options.researchEnabled === false ? null : riskResearch(closed, capital, options.research,
          Boolean(gapLocked || gaps || missing.length || warnings.length || !coverageComplete)) }) } : {};
    const studyReport = studyMode ? { analysisOnly: true, study, openingCoverage: {
      sessions: openings.size, complete: [...openings.values()].filter(row => row.range).length
    } } : {};
    return { variant, ...(options.labLabel ? { labLabel: options.labLabel } : {}),
      ...(usesFusion ? { fusion: { mode: fusionOptions.mode ?? 'structure', decision: previous?.fusion ?? previous,
        activeZones: fusionModel.analysis.zones.filter(row => row.status === 'active').length } } : {}),
      ...(!lightweight ? { entryChecks: { ...entryChecks }, entryReasons: structuredClone(entryReasons) } : {}), ...studyReport, ...details, analysis, coverageComplete, source: dataset.source, frame, instrument: instrument.id, start, end, total, processed: seen.length,
      equity: [...equity], trades: [...closed], stats, gaps, gapLocked, decisionChecks,
      cancellations: state.operations.filter(operation => operation.status === 'cancelled').length,
      warnings: [...warnings, ...(gaps ? ['Lacune di mercato sul trigger: ' + gaps] : []),
        ...(gapLocked ? ['Posizione sospesa: percorso dei prezzi mancante dopo l’ingresso'] : [])] };
  }
  function view() {
    const from = seen[Math.max(0, seen.length - CHART_LIMIT)]?.t ?? Infinity;
    return {
      bars: seen.slice(-CHART_LIMIT), marks: state.signals.filter(event => event.candleAt >= from),
      position: state.positions[instrument.id] ? structuredClone(state.positions[instrument.id]) : null,
      progress: seen.length, total, previous, warnings, gapLocked, ...(studyMode ? { study } : {})
    };
  }
  return { step, reset, view, report };
}

export function runValidation(dataset, options, onProgress) {
  if (options.lab || options.capitalComparison) throw new RangeError('La validazione richiede scenari di soglia, costi e rischio fissati');
  const windows = validationWindows({ ...options, ...options.validation });
  const variants = [...new Set(['baseline', ...options.variants])];
  const base = { ...options, capitalComparison: false, validation: null, researchEnabled: false };
  const training = runComparison(dataset, { ...base, variants, end: windows[0].start - 1 }, onProgress);
  const runs = variants.map(variant => ({ variant, windows: [] }));
  for (const window of windows) {
    const reports = runComparison(dataset, { ...base, ...window, end: window.end - 1, variants }, onProgress);
    reports.forEach((item, index) => {
      const { equity, trades, ...statistics } = item;
      runs[index].windows.push(statistics);
    });
  }
  return { training, windows, runs, comparison: compareOutOfSample(runs),
    selection: options.validation.outOfSampleOnly ? null : expandingSelection(training, runs, windows) };
}

export function runComparison(dataset, options, onProgress) {
  const variants = labScenarios(options) ?? (options.capitalComparison && options.capital ?
    capitalScenarios(capitalSettings(options.capital)).map(item => ({
      variant: options.variant ?? options.variants[0], capital: item.settings, capitalLabel: item.label
    })) : options.variants.map(variant => ({ variant })));
  return variants.map(run => {
    const variant = run.variant;
    const replay = createSimulation(dataset, { ...options, ...run });
    let count = 0;
    while (replay.step()) if (++count % 250 === 0) onProgress?.(variant, count);
    onProgress?.(variant, count);
    return replay.report();
  });
}
