import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Worker } from 'node:worker_threads';
import { baseline, strongest } from '../src/strategy.js';
import { GRACE, instrumentFor } from '../src/market.js';
import { configure, initialState, processBatch } from '../src/engine.js';
import { evaluateMomentum, MOMENTUM, momentumFillIssue, momentumProfit, momentumScheduledExit } from '../src/momentum/variants.js';
import { createMomentumAudit, momentumAuditCsv } from '../src/momentum/audit.js';
import { createSimulation, runComparison, runValidation } from '../src/simulation/replay.js';
import { labScenarios, momentumVariants } from '../src/simulation/lab.js';
import { simulationFrames } from '../src/simulation/data.js';
import { QUICK_ORIGINAL_HOLDOUT, QUICK_ORIGINAL_RISK, quickMomentumCapital } from '../src/simulation/presets.js';
import { prepareProfit, profitBar } from '../src/institutional/profit.js';
import { createBacktestZip } from '../src/simulation/exports.js';
import { compareOutOfSample, validationWindows, withoutReviewedSample } from '../src/simulation/validation.js';
import { describeScanner } from '../src/live/scanner.js';

const instrument = instrumentFor('XAU/USD'), step = 300_000, start = Date.parse('2026-03-16T00:00:00Z');
const capital = quickMomentumCapital(), spec = capital.brokers[instrument.id];
function candles(direction = 1, count = 80) {
  return Array.from({ length: count }, (_, i) => {
    const t = start + i * step, c = 2000 + direction * i * .2, o = c - direction * .15;
    return { t, end: t + step, o, h: c + (direction > 0 ? .08 : 2.2), l: c - (direction > 0 ? 2.2 : .08), c };
  });
}
function fixture(direction = 1) {
  const history = candles(direction), bar = history.at(-1), at = bar.end + GRACE;
  const bias = direction > 0 ? 'up' : 'down', pivot = { price: bar.c - direction * 2, observedAt: at - step };
  const structure = { internal: { direction: bias, low: pivot, high: pivot, breaks: [] }, external: { direction: bias } };
  const context = { asOf: at, dataQuality: { status: 'good' }, lastBar: bar, momentum: { roc: direction, weakening: false },
    regime: bias, trend: bias, structure, volatility: { percentile: 30 }, patterns: [],
    levels: { previousLow: bar.c - (direction > 0 ? .05 : 10), previousHigh: bar.c + (direction > 0 ? 10 : .05),
      supports: [], resistances: [] }, direction: bias };
  const frame = { data: { status: 'ready' }, context };
  const snapshot = { observedAt: at, roles: { structure: 'H1', operating: 'M15' }, profile: 'scalping', frames: { H1: frame, M15: frame } };
  return { bar, history, at, context, snapshot, capitalAvailable: true, spec, spread: .1, frame: 'M5', threshold: 80 };
}

test('Core Momentum conserva lo score speculare e le cinque varianti sono raggiungibili', () => {
  for (const direction of [1, -1]) {
    const input = fixture(direction), original = strongest(baseline.evaluate(input.history));
    assert.equal(original.score, 80);
    for (const variant of Object.keys(MOMENTUM)) {
      const decision = evaluateMomentum({ ...input, variant });
      assert.equal(decision.state, 'confirmed', decision.reason);
      assert.equal(decision.setup.direction, direction);
      assert.deepEqual(decision.setup.contributions, original.contributions);
      assert.equal(decision.setup.targets.length, variant === 'momentum-pro' ? 3 : 1);
      assert.equal(evaluateMomentum({ ...input, variant, threshold: 90 }).strategies[0].block, 'score');
    }
  }
});

test('Plus esclude rotture respinte e Adaptive separa unknown, range e trend', () => {
  const input = fixture();
  const context = { ...input.context, patterns: [{ type: 'falseBreakout', direction: 'up' }] };
  assert.equal(evaluateMomentum({ ...input, context, variant: 'momentum-plus' }).strategies[0].block, 'false-breakout');
  const mismatched = { ...input.context, lastBar: { ...input.bar, c: input.bar.c + 1 } };
  assert.equal(evaluateMomentum({ ...input, context: mismatched, variant: 'momentum-plus' }).strategies[0].block, 'data');

  assert.equal(evaluateMomentum({ ...input, context: { ...input.context, trend: 'unknown' }, variant: 'momentum-adaptive' }).strategies[0].block, 'unknown');
  const range = { ...input.context, trend: 'range', patterns: [{ type: 'rejection', direction: 'up' }] };
  const decision = evaluateMomentum({ ...input, context: range, variant: 'momentum-adaptive' });
  assert.equal(decision.setup.risk.target, range.levels.previousHigh);
});

test('Precision rifiuta guide future, assenti, non allineate e livelli con R/R insufficiente', () => {
  const input = fixture(), variant = 'momentum-precision';
  assert.equal(evaluateMomentum({ ...input, variant, snapshot: { ...input.snapshot, observedAt: input.at + 1 } }).strategies[0].block, 'data');
  assert.equal(evaluateMomentum({ ...input, variant, snapshot: { ...input.snapshot, frames: { H1: input.snapshot.frames.H1 } } }).strategies[0].block, 'data');
  const opposite = { ...input.snapshot.frames.H1, context: { ...input.context, direction: 'down' } };
  assert.equal(evaluateMomentum({ ...input, variant, snapshot: { ...input.snapshot, frames: { ...input.snapshot.frames, H1: opposite } } }).strategies[0].block, 'structure');
  const context = { ...input.context, levels: { ...input.context.levels,
    resistances: [{ firstConfirmedAt: input.at, price: input.bar.c + 1, distance: 1, strength: 70 }] } };
  assert.equal(evaluateMomentum({ ...input, context, variant }).strategies[0].block, 'reward-risk');
  assert.deepEqual(simulationFrames({ variants: [variant], frame: 'M5', profile: 'scalping' }), ['M5', 'H1', 'M15']);
  assert.deepEqual(simulationFrames({ variants: ['momentum-plus'], frame: 'M5', profile: 'scalping' }), ['M5']);
});

test('Scalping richiede spread e M5, ritesta lo spread all’ingresso e scade a 30 minuti', () => {
  const input = fixture(), variant = 'momentum-scalping';
  assert.equal(evaluateMomentum({ ...input, variant, spread: 10 }).strategies[0].block, 'costs');
  assert.equal(evaluateMomentum({ ...input, variant, frame: 'M15' }).strategies[0].block, 'timeframe');
  const position = { setup: evaluateMomentum({ ...input, variant }).setup, entry: { at: input.at + step } };
  assert.equal(momentumFillIssue(position, position.setup.maxSpreadTicks), null);
  assert.match(momentumFillIssue(position, position.setup.maxSpreadTicks + 1), /Spread/);
  assert.equal(momentumScheduledExit(position, { t: position.entry.at + 6 * step - 1 }), null);
  assert.equal(momentumScheduledExit(position, { t: position.entry.at + 6 * step }), 'DURATA_MOMENTUM');
});

test('il motore comune annulla un setup scaduto dopo riavvio e blocca una barra non ancora disponibile', () => {
  const input = fixture(), variant = 'momentum-pro';
  assert.equal(evaluateMomentum({ ...input, variant, bar: { ...input.bar, availableAt: input.at + 1 } }).strategies[0].block, 'data');
  const state = initialState(), config = { instrument, frame: 'M5', allowEntries: true };
  configure(state, { enabled: true }, start - 1);
  processBatch(state, { ...config, bars: input.history.slice(0, -1), observedAt: input.at - step });
  processBatch(state, { ...config, bars: [input.bar], observedAt: input.at, entryDecision: () => evaluateMomentum({ ...input, variant }) });
  assert.equal(state.positions[instrument.id]?.setup.strategyId, variant);
  const resumed = structuredClone(state), position = resumed.positions[instrument.id];
  const future = Array.from({length: 4}, (_, i) => {
    const t = input.bar.end + i * step;
    return { ...input.bar, t, end: t + step };
  });
  const denied = [];
  processBatch(resumed, { ...config, bars: future, observedAt: future.at(-1).end + GRACE, decisionDelay: 3 * step,
    onCancel: position => denied.push(position.cancelReason) });
  assert.ok(future.at(-1).t >= position.setup.expiresAt);
  assert.deepEqual(denied, ['Segnale Momentum scaduto']);
  assert.equal(resumed.positions[instrument.id], undefined);
});

test('Pro usa tre target, due frazioni eseguibili e stop effettivo dalla barra successiva', () => {
  const input = fixture(), variant = 'momentum-pro';
  assert.equal(evaluateMomentum({ ...input, variant, capitalAvailable: false }).strategies[0].block, 'capital');
  const plus = evaluateMomentum({ ...input, variant: 'momentum-plus', partials: true });
  assert.equal(plus.setup.profitMode, 'partials');
  assert.equal(plus.setup.targets.length, 3);
  assert.equal(evaluateMomentum({ ...input, variant: 'momentum-plus', minimumRR: 2 }).state, 'confirmed');
  assert.equal(evaluateMomentum({ ...input, variant: 'momentum-plus', partials: true, capitalAvailable: false }).strategies[0].block, 'capital');

  const plan = evaluateMomentum({ ...input, variant }).setup;
  const position = { id: 'fixture', direction: 1, risk: plan.risk, stop: plan.risk.stop, target: plan.risk.target,
    entry: { price: plan.reference, at: input.at + step } };
  const trade = { lots: .10, spec, direction: 1, entryPrice: plan.reference + .15, entryAt: position.entry.at, pointEur: 87, notional: 1000 };
  position.profit = prepareProfit(position, trade, momentumProfit);
  const t = position.entry.at, close = position.profit.targets[1];
  const result = profitBar(position, trade, { t, end: t + step, o: plan.reference, h: close + .1,
    l: plan.reference, c: close }, t + step + GRACE, { confirmedATR: 1 });
  assert.deepEqual(result.fills.map(item => [item.label, item.lots]), [['TP1', .03], ['TP2', .03]]);
  assert.ok(position.profit.breakEven > trade.entryPrice);
  assert.equal(position.stop, plan.risk.stop);
  assert.ok(position.profit.pendingStop.price > position.stop);
  const effective = position.profit.pendingStop.observedAt;
  profitBar(position, { ...trade, lots: .04 }, { t: effective, end: effective + step, o: close, h: close, l: close, c: close }, effective + step);
  assert.ok(position.stop > plan.risk.stop);
});

test('preset, ricerca e stress usano scenari individuali replicabili senza alterare la baseline', () => {
  const options = { lab: 'momentum', threshold: 80, capital };
  const scenarios = labScenarios(options);
  assert.equal(scenarios.length, 82);
  assert.equal(new Set(scenarios.map(row => row.scenarioKey)).size, scenarios.length);
  assert.equal(capital.marginLimitPercent, 70);
  assert.deepEqual(scenarios.filter(row => row.variant === 'baseline' && row.scenarioKey.startsWith('baseline@risk-'))
    .map(row => row.capital.profiles[row.capital.profile]), [.5, 1, 2, 3, 5, 10]);
  assert.equal(scenarios.find(row => row.scenarioKey === 'momentum-pro@costs-2').capital.brokers[instrument.id].slippageTicks, 10);
  assert.equal(scenarios.find(row => row.scenarioKey === 'momentum-precision@rr-2').momentumMinimumRR, 2);
  assert.equal(capital.brokers[instrument.id].slippageTicks, 5);
});

test('audit tiene separati rientri osservati, esiti incompleti e costi', async () => {
  const input = fixture(), audit = createMomentumAudit(instrument, 80);
  audit.observe(input.history, () => input.context, input.bar);
  const after = { ...input.bar, t: input.bar.end, end: input.bar.end + step, c: input.bar.c - .5 };
  assert.equal(audit.report([]).patterns['Breakout 10 barre · finestra incompleta'], 1);
  audit.observe([], () => null, after);
  const report = { variant: 'baseline', momentumAudit: audit.report([]), stats: {}, trades: [] };
  assert.equal(report.momentumAudit.patterns['Breakout 10 barre · rientro entro 3 barre'], 1);
  assert.match(momentumAuditCsv([report]), /rientro entro 3 barre/);
  const dataset = { instrument, series: { M5: [] } };
  const zip = await createBacktestZip([report], { dataset, bounds: { start, end: after.end, frames: ['M5'] } }).arrayBuffer();
  assert.match(Buffer.from(zip).toString('utf8'), /trading-brain-audit-momentum.csv/);
});

test('backtest e replay sono deterministici con barre confermate, senza effetto delle barre successive', () => {
  const bars = candles(1, 90), dataset = { instrument, series: { M5: bars }, source: 'fixture' };
  const options = { frame: 'M5', start: bars[65].t, end: bars.at(-1).end + GRACE, capital, researchEnabled: false,
    variant: 'momentum-plus', variants: ['momentum-plus'] };
  const primary = runComparison(dataset, options)[0], replay = createSimulation(dataset, options);
  while (replay.step()) {}
  assert.deepEqual(replay.report().stats, primary.stats);
  assert.ok(primary.executions.signals > 0);
  const extra = { ...bars.at(-1), t: bars.at(-1).end, end: bars.at(-1).end + step, h: 3000 };
  assert.deepEqual(runComparison({ ...dataset, series: { M5: [...bars, extra] } }, options)[0].trades, primary.trades);
  const lab = runComparison(dataset, { ...options, lab: 'momentum-parameters', scenarios: [
    { variant: 'baseline' }, { variant: 'momentum-plus', scenarioKey: 'momentum-plus' }, { variant: 'momentum-plus', scenarioKey: 'repeat' }
  ] });
  assert.deepEqual(lab[1].trades, primary.trades);
  assert.deepEqual(lab[2].trades, primary.trades);
});

test('confronto fuori campione appaia i parametri e conserva tutte le ipotesi nella correzione', () => {
  const window = net => ({
    start, end: start + 40 * 86_400_000, coverageComplete: true, warnings: [], decisionChecks: 50, stats: { count: 40, initial: 1000 },
    analysis: { equityDays: Array.from({ length: 40 }, (_, i) => ({ day: String(i), net: net + (i % 3) })) }
  });
  const runs = [{ variant: 'baseline', windows: [window(100)] }, { variant: 'baseline@risk-5', windows: [window(20)] },
    { variant: 'momentum-pro@risk-5', windows: [window(25)] }];
  const output = compareOutOfSample(runs, 'baseline', run => run.variant.startsWith('momentum') ? 'baseline@risk-5' : 'baseline');
  assert.equal(output.rows[1].reference, 'baseline@risk-5');
  assert.ok(Math.abs(output.rows[1].estimate.mean - .005) < 1e-10);
  assert.ok(output.rows[1].holmP >= output.rows[1].estimate.p);
});

test('il walk-forward Momentum congela gli scenari e usa solo le finestre successive', () => {
  const first = candles(1, 82), days = 7 * 86_400_000;
  const second = first.map(bar => ({ ...bar, t: bar.t + days, end: bar.end + days }));
  const dataset = { instrument, series: { M5: [...first, ...second] } };
  const validation = runValidation(dataset, {
    frame: 'M5', start: first[65].t, end: second.at(-1).end + GRACE + 1, capital, researchEnabled: false,
    variants: ['momentum-plus'], variant: 'momentum-plus', validation: { evaluationStart: second[0].t, testDays: 5 }
  });
  assert.equal(validation.selection, null);
  assert.deepEqual(validation.training.map(item => item.variant), ['baseline', 'momentum-plus']);
  assert.ok(validation.training.every(item => item.end < validation.windows[0].start));
  assert.equal(validation.runs[1].windows[0].start, validation.windows[0].start);
  assert.equal(validation.comparison.rows[0].estimate, null);
});

test('il preset Original usa nove abbinamenti distinti di rischio e margine e conserva i parametri comuni', () => {
  const scenarios = labScenarios({ ...QUICK_ORIGINAL_RISK, threshold: 80, capital });
  assert.equal(scenarios.length, 9);
  assert.equal(scenarios[0].scenarioKey, 'baseline');
  const riskAndMargin = scenarios.map(row => {
    const config = row.capital ?? capital;
    assert.equal(row.variant, 'baseline');
    assert.equal(row.threshold, 80);
    assert.deepEqual(config.brokers, capital.brokers);
    return config.profiles[config.profile] + '/' + config.marginLimitPercent;
  });
  assert.deepEqual([...riskAndMargin].sort(), ['1/30','1/50','1/70','2/30','2/50','2/70','3/30','3/50','3/70']);
  assert.equal(labScenarios({ lab: 'momentum', threshold: 80, capital }).length, 82);
});

test('holdout Original esclude il campione osservato da sviluppo, valutazione e warm-up', () => {
  const stamp = date => Date.parse(date + 'T00:00:00Z');
  const { start, evaluationStart, end, lab } = QUICK_ORIGINAL_HOLDOUT;
  const period = { start: stamp(start), evaluationStart: stamp(evaluationStart), end: stamp(end) + 86_400_000,
    excludeEntireReviewedSample: true, outOfSampleOnly: true };
  assert.deepEqual(validationWindows(period), [{ start: stamp(evaluationStart), end: stamp('2026-11-19') }]);
  assert.throws(() => validationWindows({ ...period, end: stamp('2026-11-19') + 1 }), /integralmente/);
  const dataset = { instrument, series: { M5: [
    { t: stamp('2026-11-18'), end: stamp('2026-11-19') },
    { t: stamp('2026-11-19'), end: stamp('2026-11-19') + step },
    { t: stamp('2026-12-05') - step, end: stamp('2026-12-05') },
    { t: stamp('2026-12-05'), end: stamp('2026-12-05') + step }
  ] } };
  assert.deepEqual(withoutReviewedSample(dataset).series.M5, [dataset.series.M5[0], dataset.series.M5[3]]);
  assert.throws(() => runValidation(dataset, { lab, capital, frame: 'M5', variants: ['baseline'],
    start: stamp('2026-11-19'), end: stamp('2026-12-06'), validation: { evaluationStart: stamp('2026-12-05') } }),
  /integralmente/);
});

test('Strategy Lab e worker includono Momentum mantenendo gli ID esistenti', async t => {
  const source = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(source, /Test rapido Momentum/);
  assert.match(source, /Core Momentum Original/);
  assert.ok(momentumVariants.includes('baseline'));
  const workerUrl = new URL('../src/simulation/worker.js', import.meta.url).href;
  const worker = new Worker(`import { parentPort } from 'node:worker_threads';
    const listeners = new Map();
    globalThis.self = { addEventListener: (type, listener) => listeners.set(type, listener),
      postMessage: value => parentPort.postMessage(value) };
    await import(${JSON.stringify(workerUrl)});
    parentPort.on('message', data => listeners.get('message')({ data }));`, { eval: true, type: 'module' });
  t.after(() => worker.terminate());
  const bars = candles(1, 84);
  const done = new Promise((resolve, reject) => {
    worker.on('error', reject);
    worker.on('message', data => { if (!data.progress) resolve(data); });
  });
  worker.postMessage({ dataset: { instrument, series: { M5: bars } }, options: {
    frame: 'M5', start: bars[65].t, end: bars.at(-1).end + GRACE, capital, variants: ['momentum-plus','momentum-pro']
  } });
  const result = await done;
  assert.equal(result.error, undefined);
  assert.deepEqual(result.results.map(row => row.variant), ['momentum-plus', 'momentum-pro']);
  const scanner = describeScanner({ decisionMode: 'momentum-scalping', positions: {}, signals: [], config: {} },
    instrument.id, 'M15', 'H1', false, start);
  assert.equal(scanner.trigger, 'M5');
});
