import { extractFeatures, researchPrediction } from '../research/ml.js';
import { intelligenceAssessment } from '../research/intelligence.js';
import { ADAPTIVE_SELECTOR, evaluateAdaptiveSelector, momentumFilter } from '../strategies/optimization.js';
import { commonWindow } from './common-window.js';
import { quantitativeTradeAudit } from './quantitative-audit.js';
import { createMomentumAudit } from '../momentum/audit.js';
import { evaluateMomentum, isMomentum, requiresMomentumGuide, momentumFillIssue, momentumProfitPlan, momentumScheduledExit, momentumSpread } from '../momentum/variants.js';
import { managementPlan, observeResearchExit, researchRisk } from './management.js';
import { historicalContextError, ingestHistorical, prepareHistoricalContext, requiresHistoricalContext } from './historical-context.js';
import { contextAvailability } from '../multi-timeframe/availability.js';
import { enabledFusionSetups } from '../institutional/setups.js';
import { createFusion, evaluateFusion, mergeFusion, observeFusion, FUSION } from '../institutional/decision.js';
import { importedCalendarAt } from '../institutional/inputs.js';
import { prepareProfit, profitBar } from '../institutional/profit.js';
import { atr } from '../indicators.js';
import { CHART_LIMIT } from '../chart-viewport.js';
import { auditLabs, momentumLabs, countEntryCheck, createFunnel, ENTRY_CHECKS, labScenarios, GLOBAL_AUDIT_LAB, OPTIMIZATION_LAB, ORIGINAL_RISK_LAB, strategyExclusion } from './lab.js';
import { createPriceStudy, isPriceStudy, observeStructureStudy, priceStudyContext, STUDY_GATE } from '../price-action/modules.js';
import { ingestOpeningMinutes, openingSettings } from '../price-action/opening-pulse.js';
import { configure, initialState, processBatch } from '../engine.js';
import { frames, GRACE, hasGap, inspectBars, MINUTE } from '../market.js';
import { baselineFilters, baselineQualityGate, isBaseline, isOptimizedMomentum, stopReferenceATR, weekendCutoff, weekendEntryAllowed } from './baseline-variants.js';
import { compareOutOfSample, expandingSelection, LAST_AUDITED_EXCLUSIVE, overlapsAuditArchive, validationWindows, withoutReviewedSample } from './validation.js';
import { dailyEquity, outcomeDiagnostics, recordEntry, signalDiagnostics, trackExcursion, tradeDiagnostics } from '../capital/diagnostics.js';
import { marketContext } from '../intelligence/context.js';
import { multiTimeframeContext } from '../multi-timeframe/analysis.js';
import { createMultiData, ingestNative } from '../multi-timeframe/data.js';
import { baseline } from '../strategy.js';
import { strategies } from '../strategies/registry.js';
import { riskSettings } from '../strategies/risk.js';
import { evaluateDecision } from '../strategies/decision.js';
import { simulationFrames, simulationFrameSize, simulationRoles, ALL_VARIANTS, fusionVariantSetup } from './data.js';
import { allocateCapital, capitalSettings, capitalStatus, createCapitalBook, markCapital, settleCapital, settleCapitalPartial } from '../capital/engine.js';
import { dailySummary, observeDay } from '../capital/daily.js';
import { capitalScenarios, riskResearch } from '../capital/research.js';
import { performance, simulationCosts, sizePosition, valueTrade } from './performance.js';

function compileTimeline(input, needed, frame, start, end) {
  const events = needed.flatMap(key => {
    let last = -Infinity;
    return (input[key] ?? []).flatMap(bar => {
      if (bar.displayOnly || bar.provisional) return [];
      if (bar.t <= last || ![bar.t, bar.end, bar.o, bar.h, bar.l, bar.c].every(Number.isFinite) || !(bar.t < bar.end) ||
          bar.l <= 0 || bar.l > Math.min(bar.o, bar.c) || bar.h < Math.max(bar.o, bar.c)) throw new RangeError('Serie canonica non valida: ' + key);
      if (bar.quoteAvailableAt != null && (!Number.isFinite(bar.quoteAvailableAt) ||
          bar.quoteAvailableAt > bar.t || !Number.isFinite(bar.quoteToEur))) throw new RangeError('Cambio storico non osservabile alla candela');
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
  return { batches, total, metrics: new WeakMap() };
}

export function createSimulation(dataset, options) {
  const { instrument } = dataset;
  const { frame, start, end, profile = 'scalping', variant = 'baseline', threshold = 80, risk = {}, costMultiplier = 1 } = options;
  if (!instrument || !Object.hasOwn(frames, frame) || !Number.isFinite(start) || !Number.isFinite(end) || start >= end ||
      !ALL_VARIANTS.some(([id]) => id === variant) || ![70, 80, 90].includes(threshold)) throw new RangeError('Configurazione simulazione non valida');
  const costs = simulationCosts(options.costs);
  const studyMode = isPriceStudy(variant);
  const stopAtUnknownPosition = options.stopAtUnknownPosition === true;
  const capitalModel = studyMode ? 'observational' : options.capitalModel ?? (options.capital ? 'advanced' : 'standard');
  if (!studyMode && (!['advanced', 'standard'].includes(capitalModel) ||
      (capitalModel === 'advanced') !== Boolean(options.capital))) throw new RangeError('Configurazione del modello di capitale incoerente');
  if (capitalModel === 'advanced' && !Number.isFinite(options.capital.initial)) throw new RangeError('Capitale iniziale in euro richiesto');
  const capital = capitalModel === 'advanced' ? capitalSettings(options.capital) : null;
  const quote = candle => capital && costMultiplier !== 1 && candle.spreadTicks != null ?
    { ...candle, spreadTicks: candle.spreadTicks * costMultiplier } : candle;
  const starting = capital?.initial ?? costs.capital;
  if (capital && !capital.brokers[instrument.id]) throw new RangeError('Specifiche broker richieste per ' + instrument.id);
  const fusionOptions = options.fusion ?? {};
  const momentum = isMomentum(variant);
  const researchManagement = options.researchManagement;
  const needsResearchRisk = ['atr-stop', 'structural-target'].includes(researchManagement);
  const researchSettings = needsResearchRisk ? riskSettings(risk) : null;
  const planProfit = momentum ? undefined : options.management ? managementPlan(options.management) : fusionOptions.profit;
  const regimePair = snapshot => {
    const { roles, frames } = snapshot ?? {};
    const guide = frames?.[roles.structure]?.context?.regime;
    const trigger = frames?.[roles.trigger ?? roles.setup]?.context?.regime;
    return guide && trigger ? guide + ' / ' + trigger : null;
  };
  const isolated = fusionVariantSetup(variant);
  const fusionOnly = variant === FUSION || Boolean(isolated);
  const usesFusion = fusionOnly || variant === 'multi' && fusionOptions.multi;
  const setupSettings = isolated ? { ...fusionOptions.setups, enabled: [isolated] } : fusionOptions.setups;
  const fusionEnabled = usesFusion ? [...enabledFusionSetups(setupSettings?.enabled)] : [];
  const strategyKey = position => position.setup?.setupId ? FUSION + '/' + position.setup.setupId : position.setup?.strategyId ?? variant;
  const experimental = !studyMode && !isBaseline(variant) && !momentum;
  const strategy = !studyMode && !experimental && !momentum && variant !== 'baseline' ? { ...baseline, version: baseline.version + '+' + variant + '/1' } : undefined;
  const filters = baselineFilters(options.filters);
  const delay = filters.latencyMinutes * MINUTE;
  const roles = experimental || requiresMomentumGuide(variant) || variant === 'structure-flow' ? simulationRoles(frame, profile) : null;
  const studyOptions = { operating: frame, guide: roles?.structure, opening: openingSettings(options.opening) };
  const needed = simulationFrames({ frame, profile, variants: [variant] });
  const historical = options.historicalPlan;
  const input = historical?.series ?? dataset.series;
  const missing = needed.filter(key => !input[key]?.length);
  const warnings = [...(dataset.warnings ?? [])];
  if (missing.length) warnings.push('Timeframe assenti: ' + missing.join(', '));
  if (studyMode) warnings.push(STUDY_GATE);
  if (usesFusion && !capital && fusionOptions.mode !== 'macro') warnings.push('Fusion può essere analizzata, ma gli ingressi richiedono capitale avanzato in euro');
  if (experimental && !roles) warnings.push('Su D1 è disponibile la sola Baseline: manca un timeframe guida superiore.');
  const timelineKey = JSON.stringify([frame, start, end, needed]);
  let timeline = options.timelineCache?.get(timelineKey);
  if (!timeline) {
    const started = options.telemetry && globalThis.performance.now();
    timeline = compileTimeline(input, needed, frame, start, end);
    options.timelineCache?.set(timelineKey, timeline);
    if (options.telemetry) options.telemetry.prepareMs += globalThis.performance.now() - started;
  }
  const { batches, total } = timeline;
  const sharedMetrics = historical ? timeline.metrics : undefined;
  let state, archive, cursor, seen, gaps, gapLocked, firstFrozenGap, lastTrigger, lastMonitoredBar, equity, trades, fill, balance, previous, snapshots, decisionChecks, book, observedDays, studies, study, openings, entryChecks, entryReasons, fusionModel, funnel, executions, history, contexts, regimes, entryCancellations, coreAudit;
  function reset() {
    state = initialState();
    coreAudit = variant === 'baseline' ? createMomentumAudit(instrument, threshold) : null;
    configure(state, { enabled: true, threshold }, start - 1);
    archive = createMultiData(instrument);
    cursor = 0;
    seen = [];
    gaps = 0;
    gapLocked = false;
    firstFrozenGap = null;
    lastTrigger = lastMonitoredBar = null;
    book = capital ? createCapitalBook(starting) : null;
    equity = [{ at: start, capital: starting }];
    trades = [];
    fill = null;
    balance = starting;
    previous = null;
    snapshots = new Map();
    observedDays = {};
    decisionChecks = 0;
    regimes = {};
    entryCancellations = [];
    contexts = { valid: 0, neutral: 0, conflict: 0, missing: 0, warming: 0, degraded: 0, evaluated: 0 };
    studies = studyMode ? createPriceStudy() : null;
    study = null;
    openings = new Map();
    entryChecks = {};
    entryReasons = {};
    fusionModel = usesFusion ? createFusion(fusionOptions.price) : null;
    funnel = createFunnel();
    history = options.captureHistory ? [] : null;
    executions = { signals: 0, entries: 0, cancelled: 0 };
    if (!studyMode) {
      if (!experimental) funnel.add(variant);
      else if (!fusionOnly) for (const item of strategies) if (variant === 'multi' || variant === item.id) funnel.add(item.id);
      if (variant === 'multi' || variant === 'compression-breakout') {
        funnel.constraint('compression-breakout', 'Score massimo 85: l’espansione è obbligatoria e non attribuisce altri 15 punti');
      }
      for (const key of fusionEnabled) {
        const id = FUSION + '/' + key;
        funnel.add(id);
        if (!capital && fusionOptions.mode !== 'macro') funnel.constraint(id, 'Conto avanzato EUR richiesto per gli ingressi Fusion');
        if (fusionOptions.mode === 'macro') funnel.constraint(id, 'Macro è una modalità osservativa');
      }
    }
  }
  reset();

  function advance(item) {
    const { frame: current, bars, at } = item;
    if (current === 'M1') {
      if (variant === 'opening-pulse') ingestOpeningMinutes(studies.opening, bars, at);
      return false;
    }
    const onUsed = history ? (frame, bar, observedAt) => history.push({ frame, bar, observedAt }) : undefined;
    const indicatorStart = options.telemetry && globalThis.performance.now();
    if (historical) ingestHistorical(archive, current, bars, at, onUsed);
    else ingestNative(archive, current, { bars, requestedAt: at, observedAt: at },
      { targets: needed.filter(interval => interval !== 'M1'), onUsed });
    if (options.telemetry) options.telemetry.indicatorsMs += globalThis.performance.now() - indicatorStart;
    if (variant === 'structure-flow') observeStructureStudy(studies, archive, frame, roles?.structure, at);
    if (current !== frame) return false;
    const visible = at >= start;
    let accepted = [];
    for (const bar of bars) {
      if (lastTrigger && bar.t <= lastTrigger.t) continue;
      if (lastTrigger && hasGap(instrument, lastTrigger.end, bar.t)) {
        if (visible && bar.t > start && hasGap(instrument, Math.max(lastTrigger.end, start), bar.t)) gaps++;
        if (state.positions[instrument.id]) {
          gapLocked = true;
          firstFrozenGap ??= { from: lastTrigger.end, to: bar.t, detectedAt: at };
          // Comparisons return the partial scenario immediately. Replay can still inspect the remaining chart.
          if (stopAtUnknownPosition) return false;
        }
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
      if (technical) return technical;
      const cache = options.momentumContextCache;
      if (cache?.has(at)) return technical = cache.get(at);
      const current = archive.series[frame].intelligence;
      if (!current?.cursor) return null;
      const started = options.telemetry && globalThis.performance.now();
      const observed = marketContext(current, { asOf: at, sharedMetrics });
      if (options.telemetry) options.telemetry.indicatorsMs += globalThis.performance.now() - started;
      if (!cache) return technical = observed;
      // Each scenario sees the same confirmed input at this observation time.
      const { structure, lastBar, asOf, dataQuality, momentum, volatility, trend, regime, patterns, levels } = observed;
      const { low, high, direction, breaks } = structure.internal;
      technical = { lastBar, asOf, dataQuality, momentum, volatility, trend, regime, patterns, levels,
        structure: { internal: { low, high, direction, breaks: breaks.filter(item => item.candleAt === lastBar.t) },
          external: { direction: structure.external.direction } } };
      if (cache.size < 6000) cache.set(at, technical);
      return technical;
    }
    if (visible && coreAudit) coreAudit.observe(archive.series[frame].intelligence.history, context, bar);
    const broker = capital?.brokers[instrument.id];
    const getSnapshot = (config = { profile, roles }) => {
      if (snapshot || !roles) return snapshot ?? null;
      const started = options.telemetry && globalThis.performance.now();
      snapshot = multiTimeframeContext(archive, at, config, sharedMetrics);
      if (options.telemetry) options.telemetry.indicatorsMs += globalThis.performance.now() - started;
      return snapshot;
    };
    if (studyMode && visible) {
      study = priceStudyContext(studies, variant, instrument, at, studyOptions);
      for (const row of study.windows ?? []) if (row.open <= at && row.expires > start) openings.set(row.key, row);
    }
    const triggers = [];
    let entryCheck, evaluatedFusion, evaluatedRegimes, signalledSetup;
    if (usesFusion && !gapLocked) {
      observeFusion(fusionModel, instrument, accepted, at, context(), setupSettings, (_candle, patterns, outcomes) => {
        if (!visible) return;
        for (const { key, name } of patterns) funnel.pattern(FUSION + '/' + key, name);
        for (const item of outcomes) {
          funnel.transition(FUSION + '/' + item.key, item.state, item.reason);
          if (item.state === 'confirmed') triggers.push(item);
        }
      });
    }
    const filled = position => {
      executions.entries++;
      funnel.execution(strategyKey(position), 'entries');
    };
    const cancelled = (position, reason, candle) => {
      if (candle) entryCancellations.push({ setup: strategyKey(position), signalAt: position.signalAt,
        reference: position.reference, attemptAt: candle.t, open: candle.o, stop: position.stop,
        target: position.target, anchor: position.risk?.anchor, minimumRR: position.risk?.minimumRR,
        executionRR: position.executionRR, reason });
      executions.cancelled++;
      funnel.execution(strategyKey(position), 'cancelled', reason);
    };
    if (!studyMode && !gapLocked) {
      processBatch(state, {
        instrument, frame, strategy, bars: accepted, observedAt: at, entryAfter: start - 1, allowEntries: visible,
        entryGate: options.model || options.intelligence?.mode && options.intelligence.mode!=='technical' ? (bar,time,choice) => {
          const assessment = intelligenceAssessment({ ...options.intelligence, historicalCalendar:fusionOptions.calendar,
            instrument:instrument.id, at:time, score:choice.score, primary:archive.series[frame].intelligence.history });
          if(options.model && !assessment.blocked){
            const features=extractFeatures(archive.series[frame].intelligence.history,{at:time,direction:choice.direction,
              context:context(),intelligence:assessment,score:choice.score});
            const inference=researchPrediction(options.model,features,time);
            if(inference.status!=='research'||inference.score<50){
              assessment.blocked=true;
              assessment.reason=inference.status==='research'?'Filtro ML sperimentale sotto soglia 50':'Feature ML o modello non disponibili';
            }
          }
          if(visible && assessment.degraded)countEntryCheck(regimes,'Intelligence · dati parziali');
          if(visible && assessment.blocked)countEntryCheck(regimes,'Intelligence · '+assessment.reason);
          return assessment;
        } : undefined,
        entryDecision: momentum ? (candle, time) => {
          const history = state.series[instrument.id + '|' + frame].history;
          const guides = requiresMomentumGuide(variant) ? getSnapshot() : null;
          if (!requiresMomentumGuide(variant) || ['valid', 'neutral', 'conflict'].includes(contextAvailability(guides, time).kind)) decisionChecks++;
          return evaluateMomentum({ variant, history, bar: candle, at: time, frame, threshold, context, minimumRR: options.momentumMinimumRR,
            snapshot: guides, spread: momentumSpread(broker, quote(candle), costs),
            spec: broker, capitalAvailable: Boolean(book), partials: options.momentumPartials });
        } : experimental ? (_bar, time) => {
          const settings = { ...risk, ...(options.management ? { trailingATR: 0 } : {}), minimumScore: threshold };
          const current = getSnapshot();
          const availability = contextAvailability(current, time);
          evaluatedRegimes = regimePair(current);
          if (evaluatedRegimes) countEntryCheck(regimes, evaluatedRegimes);
          contexts.evaluated++;
          contexts[availability.kind]++;
          if (availability.kind === 'valid' || availability.kind === 'neutral') decisionChecks++;
          const decide = variant === ADAPTIVE_SELECTOR ? evaluateAdaptiveSelector : evaluateDecision;
          const ordinary = fusionOnly ? null : decide(current, { at: time, previous, settings,
            enabledStrategies: ['multi', ADAPTIVE_SELECTOR].includes(variant) ? undefined : [variant] });
          if (!usesFusion) return ordinary;
          const macro = importedCalendarAt(fusionOptions.calendar, time);
          const fusion = evaluateFusion(fusionModel, current, { mode: fusionOptions.mode, at: time, settings,
            adaptive: fusionOptions.adaptive, enabledSetups: setupSettings?.enabled, macro, macroRules: { required: fusionOptions.requireCalendar, before: fusionOptions.macroBefore, after: fusionOptions.macroAfter,
              currencies: instrument.id === 'EUR/USD' ? ['USD', 'EUR'] : ['USD'] },
            account: book ? { enabled: true, settings: capital, book } : null, requireAccount: true,
            spreadTicks: quote(_bar).spreadTicks ?? broker?.spreadTicks, tickSize: broker?.tickSize, quoteToEur: _bar.quoteToEur, diagnostics: true });
          evaluatedFusion = fusion;
          return ordinary ? mergeFusion(ordinary, fusion) : fusion;
        } : undefined,
        onEntryCheck: visible ? code => {
          entryCheck = code;
          countEntryCheck(entryChecks, code);
          if (!experimental && !momentum && ['warmup', 'threshold', 'filter', 'entered'].includes(code)) {
            funnel.decision({ id: variant, ...(code === 'entered' ? { eligible: true } :
              { block: code, reason: ENTRY_CHECKS[code] }) });
          }
        } : undefined,
        onCancel: (position, candle) => cancelled(position, position.cancelReason, candle),
        onDecision: decision => {
          if (visible) {
            for (const row of decision.strategies ?? []) {
              strategyExclusion(entryReasons, row);
              if (row.id !== FUSION) funnel.decision(row);
            }
            const fusion = decision.fusion ?? decision;
            for (const row of fusion.setupDiagnostics ?? []) {
              const suppressed = !row.block && fusion.state === 'confirmed' && decision.setup !== fusion.setup;
              funnel.decision(suppressed ? { ...row, block: decision.setup ? 'precedence' : 'conflict', reason: decision.reason } : row,
                { observedSeparately: true });
            }
          }
          if (decision.market?.regime) countEntryCheck(regimes, 'Regime 3.14 · ' + decision.market.regime + ' / ' + decision.market.strength);
          previous = decision;
        },
        contextForExit: position => getSnapshot({ profile: position.setup.profile, roles: position.setup.roles }),
        decisionDelay: delay,
        entryPlan: needsResearchRisk ? (bar, result, choice) => {
          const technical = researchManagement === 'structural-target' ? context() : null;
          const risk = researchRisk(researchManagement, { bar, result, choice, context: technical, settings: researchSettings });
          return risk ? { strategyId: variant, risk, profitMode: researchManagement, reason: 'Piano di rischio sperimentale' } : null;
        } : undefined,
        onHold: ['momentum-exit', 'regime-exit', 'structural-target'].includes(researchManagement) ?
          (position, bar, time) => observeResearchExit(position, bar, time, context(), researchManagement) : undefined,
        entryFilter: variant === 'baseline' ? undefined : (candle, result, choice) => {
          if (isOptimizedMomentum(variant)) return momentumFilter(variant, context(), choice.direction, at);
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
        } : momentumScheduledExit,
        onSignal: (signal, position) => {
          signalledSetup = position.setup?.setupId;
          executions.signals++;
          funnel.execution(strategyKey(position), 'signals');
          snapshots.set(position.id, signalDiagnostics(signal, position, context()?.regime));
        },
        onFill: (position, candle, observedAt) => {
          const snapshot = snapshots.get(position.id);
          recordEntry(snapshot, candle, instrument, frame, archive.series[frame].intelligence.history);
          if (variant === 'baseline-weekend' && !weekendEntryAllowed(instrument, frame, candle, candle.t) &&
              candle.t >= (weekendCutoff(instrument, frame, candle.t) ?? Infinity)) return false;
          const issue = momentumFillIssue(position, quote(candle).spreadTicks ?? broker?.spreadTicks, broker, candle.quoteToEur);
          if (issue) { position.cancelReason = issue; return false; }
          if (book) {
            const result = allocateCapital(book, position, candle.t, capital, quote(candle));
            if (result.trade) {
              result.trade.regime = snapshot.signal.signalRegime;
              filled(position);
              position.capitalStatus = 'allocated';
              const profit = prepareProfit(position, result.trade, momentum ? momentumProfitPlan(position.setup) : planProfit);
              if (profit) position.profit = profit;
            } else {
              position.capitalStatus = 'denied';
              position.capitalReason = result.reason;
              cancelled(position, result.reason, candle);
            }
            return true; // Keep the technical sequence identical across risk profiles.
          }
          fill = sizePosition(position, balance, costs, snapshot.signal.signalRegime);
          if (fill) filled(position);
          return Boolean(fill);
        },
        manageProfit: (position, candle, observedAt, { evaluateExit, decisionDelay, reliable }) => {
          const trade = book?.open[position.id];
          if (!trade) return evaluateExit();
          const technical = context();
          const pivot = position.direction > 0 ? technical?.structure.internal.low : technical?.structure.internal.high;
          const result = profitBar(position, trade, quote(candle), observedAt, { delay: decisionDelay, reliable,
            confirmedATR: technical?.volatility.atr, swing: (options.management === 'structure' || variant === 'momentum-pro') && pivot?.broken ? null : pivot?.price, abnormal: technical?.volatility.abnormal, exit: evaluateExit });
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
            funnel.execution(strategyKey(position), 'closed');
            Object.assign(closed, tradeDiagnostics(snapshot, closed), {
              setupId: position.setup?.setupId, target: position.target, exitStop: position.stop,
              management: position.setup?.profitMode ?? options.researchManagement ?? options.management ?? (position.profit ? 'configured' : 'original'),
              finalTargetLabel: position.profit?.plan.partialsEnabled && position.exit.reason.startsWith('TARGET') ? 'TP' + position.profit.targets.length : null,
              managementEvents: position.profit?.audit ?? []
            });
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
      if (!experimental && !momentum) {
        const series = state.series[instrument.id + '|' + frame];
        if (visible && series?.info?.healthy) decisionChecks++;
      }
      for (const position of state.operations.slice(newOperationIndex)) snapshots.delete(position.id);
    } else if (visible && gapLocked) countEntryCheck(entryChecks, 'feed');
    for (const item of triggers) {
      const detail = evaluatedFusion?.setupDiagnostics?.find(row => row.key === item.key);
      const block = detail?.block === 'conflict' ?
        (evaluatedFusion.stages[0].status === 'blocked' ? 'conflict-mtf' : 'conflict-setup') : detail?.block;
      const outcome = item.confirmedAt !== bar.end ? 'pubblicazione multipla: trigger non corrente' :
        item.key === signalledSetup ? 'segnale' : block || (detail?.eligible ? 'precedence' : entryCheck || 'not-evaluated');
      funnel.disposition(FUSION + '/' + item.key, outcome, evaluatedRegimes, block ? detail.reason : null);
    }
    if (!visible) return false;
    seen.push(...accepted);
    if (!gapLocked) {
      lastMonitoredBar = bar;
      equity.push({ at, capital: book ? capitalStatus(book).equity :
        balance + (fill ? valueTrade(fill, bar.c, bar.end, costs).net : 0) });
    }
    return true;
  }

  function step() {
    while (cursor < batches.length && seen.length < total && !(stopAtUnknownPosition && gapLocked)) {
      if (advance(batches[cursor++])) return true;
    }
    return false;
  }
  function report({ lightweight = false } = {}) {
    const closed = book?.trades ?? trades;
    const active = book ? Object.keys(book.open).length : state.positions[instrument.id]?.entry ? 1 : 0;
    const stats = performance(starting, equity, closed, active, { groups: !lightweight });
    const coverageComplete = !lightweight && !gaps && !gapLocked && seen.length === total && Boolean(seen.length &&
      !hasGap(instrument, start, Math.max(start, seen[0].t - frames[frame].ms)) &&
      !inspectBars(instrument, frame, [seen.at(-1)], end).stale);
    const analysis = lightweight ? null : { ...outcomeDiagnostics(closed, Object.keys(observedDays)),
      equityDays: dailyEquity(equity, starting) };
    const details = book ? { currency: 'EUR', capitalProfile: options.capitalLabel ?? capital.profile,
      peakMargin: book.peakMargin, peakMarginPercent: book.peakMarginPercent ?? 0, marginLimitPercent: capital.marginLimitPercent, denied: book.denied, denials: { ...book.denials }, lastCapitalReason: state.positions[instrument.id]?.capitalReason ?? null,
      ...(lightweight ? {} : { daily: dailySummary(book, capital.daily),
        research: options.researchEnabled === false ? null : riskResearch(closed, capital, options.research,
          Boolean(gapLocked || gaps || missing.length || warnings.length || !coverageComplete)) }) } : {};
    const studyReport = studyMode ? { analysisOnly: true, study, openingCoverage: {
      sessions: openings.size, complete: [...openings.values()].filter(row => row.range).length
    } } : {};
    const pending = state.positions[instrument.id];
    const unfilled = pending?.status === 'pending' ? strategyKey(pending) : undefined;
    const activeTrade = pending?.status === 'open' && pending.entry ? book?.open[pending.id] ?? fill : null;
    const openTrades = !lightweight && activeTrade ? [{
      ...activeTrade, instrument: instrument.id, frame, strategy: strategyKey(pending), direction: pending.direction,
      entryAt: pending.entry.at, entryRaw: pending.entry.price, markAt: activeTrade.markAt ?? lastMonitoredBar?.end,
      markPrice: activeTrade.markPrice ?? lastMonitoredBar?.c ?? null, markNet: activeTrade.markNet ?? (equity.at(-1)?.capital - balance),
      initialStop: activeTrade.initialStop ?? pending.stop, target: pending.target, exitStop: pending.stop,
      status: gapLocked ? 'frozen' : 'open', partials: activeTrade.partials,
      managementEvents: pending.profit?.audit, reason: gapLocked ? 'Monitoraggio sospeso per lacuna' : 'Posizione aperta alla fine del periodo',
      gapFrom: firstFrozenGap?.from, gapTo: firstFrozenGap?.to, gapDetectedAt: firstFrozenGap?.detectedAt
    }] : [];
    const stoppedAtGap = stopAtUnknownPosition && gapLocked;
    return { variant, threshold, capitalModel, stoppedAtGap, unprocessedBars: stoppedAtGap ? total - seen.length : 0,
      ...(historical ? { timeframes: Object.fromEntries(needed.map(frame => [frame, historical.stats[frame]])),
        ...(experimental ? { contexts: { ...contexts } } : {}) } : {}),
      executions: { ...executions, unfilled: Number(Boolean(unfilled)), closed: stats.count },
      ...(!lightweight && history ? { history } : {}),
      ...(!lightweight && coreAudit ? { momentumAudit: coreAudit.report(closed) } : {}),
      ...(!lightweight && (coreAudit || [GLOBAL_AUDIT_LAB, OPTIMIZATION_LAB].includes(options.lab)) ? { quantitativeAudit: quantitativeTradeAudit(closed) } : {}),
      ...(!lightweight ? { executionAssumptions: capital ? {
        initial: capital.initial, mode: capital.mode, riskPercent: capital.profiles[capital.profile],
        compound: capital.compound, cashRisk: capital.cashRisk, fixedLots: capital.fixedLots,
        marginLimitPercent: capital.marginLimitPercent, conversion: dataset.executionRates, spreadSource: dataset.instrument.brokerSource ?
          'Ipotesi fissa salvo valori storici allegati; OHLC non equivale a bid/ask eseguibile' : undefined,
        commissionSource: capital.brokers[instrument.id].commissionQuotePerLot != null ?
          'Tariffa cTrader nella valuta quotata' : 'Ipotesi di simulazione in EUR per lotto e lato',
        overnightSource: 'Ipotesi di simulazione in bps per notte',
        daily: capital.daily, broker: capital.brokers[instrument.id]
      } : { ...costs } } : {}),
      ...(options.labLabel ? { labLabel: options.labLabel } : {}),
      scenarioKey: options.scenarioKey, segment: options.segment, regimePairs: { ...regimes }, ...(!lightweight ? { entryCancellations: [...entryCancellations] } : {}),
      management: momentum ? variant === 'momentum-pro' ? 'pro' : options.momentumPartials ? 'partials' : 'original' :
        options.researchManagement ?? options.management ?? (planProfit?.enabled ? 'configured' : 'original'),
      ...(usesFusion ? { fusion: { mode: fusionOptions.mode ?? 'structure', enabled: fusionEnabled, decision: previous?.fusion ?? previous,
        activeZones: fusionModel.analysis.zones.filter(row => row.status === 'active').length } } : {}),
      ...(!lightweight ? { entryChecks: { ...entryChecks }, entryReasons: structuredClone(entryReasons), funnel: funnel.report(unfilled) } : {}), ...studyReport, ...details, analysis, coverageComplete, source: dataset.source, frame, instrument: instrument.id, start, end, total, processed: seen.length,
      equity: [...equity], trades: [...closed], openTrades, stats, gaps, gapLocked, firstFrozenGap, decisionChecks,
      ...(!lightweight ? { coverage: { requestedStart: options.requestedWindow?.start ?? start,
        requestedEnd: options.requestedWindow?.end ?? end, firstOpen: seen[0]?.t ?? null,
        lastObserved: seen.length ? (seen.at(-1).availableAt ?? seen.at(-1).end + GRACE) : null,
        available: total, excluded: options.excludedBars ?? 0 } } : {}),
      realizedNet: (book?.balance ?? balance) - starting, equityMarkedAt: equity.at(-1)?.at,
      cancellations: state.operations.filter(operation => operation.status === 'cancelled').length,
      warnings: [...warnings, ...(gaps ? ['Lacune di mercato sul trigger: ' + gaps] : []),
        ...(gapLocked ? [stoppedAtGap ? 'Scenario interrotto per lacuna con posizione attiva. Risultato parziale al prezzo precedente la lacuna.' :
          'Posizione sospesa: percorso dei prezzi mancante dopo l’ingresso'] : [])] };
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
  const originalRisk = options.lab === ORIGINAL_RISK_LAB;
  const global = options.lab === GLOBAL_AUDIT_LAB;
  const fixedLab = global || options.lab === OPTIMIZATION_LAB || originalRisk || auditLabs.includes(options.lab) || momentumLabs.includes(options.lab);
  if (options.lab && !fixedLab || options.capitalComparison) {
    throw new RangeError('La validazione richiede scenari di soglia, costi e rischio fissati');
  }
  const windows = validationWindows({ ...options, ...options.validation, excludeEntireReviewedSample: originalRisk,
    excludeFusionSample: originalRisk || auditLabs.includes(options.lab) || options.validation.excludeFusionSample });
  if (originalRisk) dataset = withoutReviewedSample(dataset);
  const variants = originalRisk ? ['baseline'] : [...new Set(['baseline', ...options.variants])];
  const scenarios = fixedLab ? labScenarios(options) : null;
  if (scenarios && !scenarios.some(item => item.variant === 'baseline')) {
    scenarios.unshift({ variant: 'baseline', scenarioKey: 'baseline', management: 'original' });
  }
  const base = { ...options, scenarios, capitalComparison: false, validation: null, researchEnabled: false };
  const training = runComparison(dataset, { ...base, variants, segment: 'development', end: windows[0].start - 1 }, onProgress);
  const runs = training.map(row => ({ variant: row.scenarioKey ?? row.variant, strategy: row.variant, label: row.labLabel, windows: [] }));
  for (const window of windows) {
    const reports = runComparison(dataset, { ...base, ...window, end: window.end - 1, variants, segment: 'out-of-sample' }, onProgress);
    reports.forEach((item, index) => {
      // The time-series chart is redundant here. Keep closed trades and the daily equity already computed.
      const { equity, ...report } = item;
      runs[index].windows.push(report);
    });
  }
  const reference = options.lab === 'fusion-thresholds' ? 'baseline@80' : 'baseline';
  const matchedReference = options.lab === OPTIMIZATION_LAB ? (run => {
    const suffix = run.variant.slice(run.strategy.length);
    return suffix.startsWith('@costs-') ? 'baseline' + suffix : 'baseline';
  }) : momentumLabs.includes(options.lab) ? (run => {
    const suffix = run.variant.slice(run.strategy.length);
    return run.strategy !== 'baseline' && !suffix.startsWith('@rr-') ? 'baseline' + suffix : 'baseline';
  }) : undefined;
  const descriptiveOnly = overlapsAuditArchive(windows, LAST_AUDITED_EXCLUSIVE);
  return { training, windows, runs, comparison: compareOutOfSample(runs, reference, matchedReference, { descriptiveOnly }),
    selection: descriptiveOnly || options.validation.outOfSampleOnly || scenarios || variants.some(isMomentum) ? null : expandingSelection(training, runs, windows) };
}

function chartEquity(points) {
  if (points.length <= 1200) return points;
  const step = Math.ceil((points.length - 2) / 599), selected = [points[0]];
  for (let first = 1; first < points.length - 1; first += step) {
    const last = Math.min(points.length - 1, first + step);
    let low = first, high = first;
    for (let i = first + 1; i < last; i++) {
      if (points[i].capital < points[low].capital) low = i;
      if (points[i].capital > points[high].capital) high = i;
    }
    selected.push(points[Math.min(low, high)]);
    if (low !== high) selected.push(points[Math.max(low, high)]);
  }
  selected.push(points.at(-1));
  return selected;
}

export function runComparison(dataset, options, onProgress) {
  const telemetry = options.telemetry;
  const beginning = telemetry && globalThis.performance.now();
  const variants = options.scenarios ?? labScenarios(options) ?? (options.capitalComparison && options.capital ?
    capitalScenarios(capitalSettings(options.capital)).map(item => ({
      variant: options.variant ?? options.variants[0], capital: item.settings, capitalLabel: item.label
    })) : options.variants.map(variant => ({ variant })));
  let acquisition = { ...options, variants: variants.map(run => run.variant) };
  let historicalPlan = options.historical ? prepareHistoricalContext(dataset, acquisition) : null;
  const requestedWindow = { start: options.start, end: options.end };
  if (options.coverageMode === 'common') {
    const required = simulationFrames(acquisition);
    const window = commonWindow(dataset.instrument, historicalPlan?.series ?? dataset.series, required, requestedWindow);
    if (!window) throw new RangeError('Storico insufficiente: nessun segmento continuo condiviso tra i timeframe richiesti');
    options = { ...options, ...window, requestedWindow };
    acquisition = { ...acquisition, ...window };
    if (historicalPlan && (window.start !== requestedWindow.start || window.end !== requestedWindow.end)) {
      historicalPlan = prepareHistoricalContext(dataset, acquisition);
    }
  }
  const excludedBars = (dataset.exclusions ?? []).filter(row => row.frame === options.frame &&
    (row.bar?.t ?? row.at) >= requestedWindow.start && (row.bar?.t ?? row.at) < requestedWindow.end).length;
  const global = [GLOBAL_AUDIT_LAB, OPTIMIZATION_LAB].includes(options.lab);
  const coverageError = historicalPlan ? historicalContextError(historicalPlan, dataset, acquisition) : null;
  if (telemetry) telemetry.prepareMs += globalThis.performance.now() - beginning;
  if (coverageError && !global) throw new RangeError(coverageError);
  const captured = new Set();
  const compactCharts = global || momentumLabs.includes(options.lab) || options.lab === ORIGINAL_RISK_LAB;
  const momentumContextCache = compactCharts ? new Map() : undefined;
  const timelineCache = new Map();
  return variants.map((run, index) => {
    const variant = run.variant;
    const settings = { ...options, ...run };
    const frames = simulationFrames({ profile: 'scalping', ...settings, variants: [variant] }).join('|');
    const captureHistory = Boolean(settings.captureHistory && !captured.has(frames));
    if (captureHistory) captured.add(frames);
    const replay = createSimulation(dataset, { ...settings, excludedBars, stopAtUnknownPosition: true, captureHistory, historicalPlan, timelineCache,
      momentumContextCache: !global || isBaseline(variant) || isMomentum(variant) ? momentumContextCache : undefined });
    let count = 0;
    const progress = () => onProgress?.(run.scenarioKey ?? variant, count, index + 1, variants.length);
    while (replay.step()) if (++count % 250 === 0) progress();
    progress();
    const report = replay.report();
    if (compactCharts) report.equity = chartEquity(report.equity);
    if (global && coverageError && requiresHistoricalContext(variant)) {
      report.unavailable = coverageError;
      report.coverageComplete = false;
      report.warnings.push(coverageError);
    }
    return report;
  });
}
