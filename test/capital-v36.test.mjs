import test from 'node:test';
import assert from 'node:assert/strict';
import { allocateCapital, capitalBudget, capitalSettings, capitalStatus, createCapitalBook, settleCapital,
  markCapital, sizeCapitalPosition, valueCapitalTrade } from '../src/capital/engine.js';
import { dailyBlock, dailySummary, dayKey, observeDay, recordDailyClose } from '../src/capital/daily.js';
import { capitalScenarios, riskResearch } from '../src/capital/research.js';
import { configurePaperCapital, paperCapitalHooks } from '../src/capital/paper.js';
import { outcomeDiagnostics, recordEntry, trackExcursion, tradeDiagnostics } from '../src/capital/diagnostics.js';
import { baselineFilters, baselineQualityGate, stopReferenceATR, weekendCutoff, weekendEntryAllowed } from '../src/simulation/baseline-variants.js';
import { compareOutOfSample, expandingSelection, validationWindows } from '../src/simulation/validation.js';
import { createSimulation, runComparison, runValidation } from '../src/simulation/replay.js';
import { importCsv, simulationFrames } from '../src/simulation/data.js';
import { resultsCsv } from '../src/simulation/performance.js';
import { protectiveExit } from '../src/positions.js';
import { GRACE, MINUTE, instrumentFor, tradingSession } from '../src/market.js';

const instrument = instrumentFor('XAU/USD'), at = Date.parse('2026-03-10T00:00Z');
const interval = 5 * MINUTE;
const spec = { leverage: 20, contractSize: 100, minLot: 0.01, lotStep: 0.01,
  tickSize: 0.01, tickValue: 1, quoteToEur: 0.9, spreadTicks: 2, slippageTicks: 1, commissionPerLot: 1, overnightBps: 10 };
const config = patch => capitalSettings({ initial: 1000, brokers: { [instrument.id]: spec }, ...patch });
const pos = (id = 'a', time = at) => ({ id, frame: 'M5', instrument: instrument.id, direction: 1,
  entry: { price: 100, at: time }, stop: 95, target: 110 });
const close = (position, price, when) => ({ ...position, exit: { at: when, price, reason: 'STOP_GAP' } });
const approximate = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, actual + ' != ' + expected);

test('preset modificabili, rischio fisso, composto e 10% limitato allo scenario configurato', () => {
  const values = config({ profile: 'custom', profiles: { custom: 7.25 } });
  assert.equal(capitalBudget(2000, values), 145);
  assert.equal(capitalBudget(2000, { ...values, compound: false }), 72.5);
  assert.equal(capitalBudget(2000, { ...values, mode: 'cash', cashRisk: 35 }), 35);
  assert.equal(capitalBudget(2000, { ...values, mode: 'auto', cashRisk: 20 }), 20);
  assert.equal(capitalBudget(2000, { ...values, profile: 'stress' }), 200);
  assert.throws(() => config({ profiles: { stress: 10.1 } }), RangeError);
  const variants = capitalScenarios(values);
  assert.deepEqual(variants.slice(0, 6).map(row => row.settings.profiles[row.settings.profile]), [0.5, 1, 2, 3, 5, 10]);
  assert.equal(variants.at(-1).settings.cashRisk, 72.5);
  assert.equal(variants.at(-1).settings.mode, 'cash');
  for (const initial of [250, 500, 1000]) assert.equal(config({ initial }).initial, initial);
});

test('dimensionamento per stop, griglia lotto, margine, valore tick, cambio e frizione', () => {
  const settings = config();
  const trade = sizeCapitalPosition(pos(), settings, 1000, 1000).trade;
  assert.equal(trade.lots, 0.02);
  approximate(trade.initialRisk, 0.02 * (5.04 * 90 + 2));
  approximate(trade.margin, 0.02 * 100.02 * 100 * 0.9 / 20);
  assert.match(sizeCapitalPosition(pos(), settings, 1, 1000).reason, /Margine/);
  assert.match(sizeCapitalPosition(pos(), settings, 1000, 100).reason, /lotto minimo/);
  const lots = config({ mode: 'lots', fixedLots: 0.025 });
  assert.equal(sizeCapitalPosition(pos(), lots, 1000, 1000).trade.lots, 0.02);
  assert.match(sizeCapitalPosition(pos(), lots, 8.5, 1000).reason, /lotto fisso/);
  const customTick = config({ brokers: { [instrument.id]: { ...spec, tickValue: 2 } } });
  assert.equal(sizeCapitalPosition(pos(), customTick, 1000, 1000).trade.lots, 0.01);
});

test('spread variabile e conversione EUR si applicano dal lato giusto, overnight attraverso il weekend', () => {
  const friday = Date.parse('2026-03-13T20:00Z'), monday = Date.parse('2026-03-16T00:00Z');
  const trade = sizeCapitalPosition(pos('a', friday), config(), 1000, 1000, { spreadTicks: 4, quoteToEur: 0.95 }).trade;
  const exit = valueCapitalTrade(trade, 105, monday, { spreadTicks: 6, quoteToEur: 0.85 });
  approximate(trade.entryPrice, 100.03);
  approximate(exit.exitPrice, 104.96);
  approximate(exit.fees, 2 * trade.lots);
  approximate(exit.overnight, 3 * trade.notional * 0.001);
  approximate(exit.net, (104.96 - 100.03) * 100 * 0.85 * trade.lots - exit.fees - exit.overnight);
  assert.equal(exit.exitRate, 0.85);
  assert.equal(valueCapitalTrade(trade, 105, monday).exitRate, 0.9);
  const short = sizeCapitalPosition({ ...pos(), direction: -1, stop: 105 }, config(), 1000, 1000).trade;
  assert.ok(short.entryPrice < 100);
  assert.ok(valueCapitalTrade(short, 95, monday, { spreadTicks: 6 }).exitPrice > 95);
});

test('capitale reale impegnato su più strumenti, perdita mark-to-market e rilascio del margine', () => {
  const settings = config({ mode: 'lots', fixedLots: 0.8, brokers: {
    [instrument.id]: { ...spec, marginCap: 500 }, SPY: { ...spec, marginCap: 500 }
  } });
  const book = createCapitalBook(settings.initial), first = pos();
  assert.ok(allocateCapital(book, first, at, settings).trade);
  const before = capitalStatus(book, settings.brokers[instrument.id]);
  assert.ok(before.used > 350 && before.free < 150);
  assert.match(allocateCapital(book, { ...pos('b'), instrument: 'SPY' }, at, settings).reason, /Margine/);
  markCapital(book, first.id, 94, at + interval);
  assert.ok(capitalStatus(book).equity < before.equity);
  assert.ok(settleCapital(book, close(first, 94, at + interval), { end: at + interval }, at + interval).net < 0);
  assert.equal(capitalStatus(book).used, 0);
  assert.equal(Object.keys(book.open).length, 0);
});

test('limiti giornalieri Europe/Rome, latch, e ripartenza senza recupero automatico', () => {
  const start = Date.parse('2026-07-01T21:59Z'), next = start + MINUTE;
  assert.equal(dayKey(start), '2026-07-01');
  assert.equal(dayKey(next), '2026-07-02');
  assert.equal(dayKey(Date.parse('2026-01-01T22:59Z')), '2026-01-01');
  const settings = config({ daily: { target: 30, lossLimit: 50, maxTrades: 1, stopAtTarget: true } });
  const book = createCapitalBook(1000), day = observeDay(book, start);
  recordDailyClose(day, 40);
  recordDailyClose(day, -60);
  assert.match(dailyBlock(day, settings.daily), /Obiettivo/);
  recordDailyClose(day, -40);
  assert.match(dailyBlock(day, settings.daily), /perdita/);
  assert.match(allocateCapital(book, pos(), start, settings).reason, /perdita/);
  assert.ok(allocateCapital(book, pos('b', next), next, settings).trade);
  assert.match(allocateCapital(book, pos('c', next), next, settings).reason, /massimo/);
  const daily = dailySummary(book, settings.daily);
  assert.equal(daily.targetRate, 0.5);
  assert.equal(daily.lossRate, 0.5);
  assert.deepEqual(daily.distribution, { positive: 0, flat: 1, negative: 1 });
  assert.equal(capitalBudget(940, settings), 9.4);
});

test('paper: riavvio, disattivazione, specifiche congelate e chiusura idempotente', () => {
  const root = { signals: [], positions: { SPY: { id: 'legacy' } } };
  configurePaperCapital(root, true, config());
  const first = pos();
  paperCapitalHooks(root).onFill(first, {}, at);
  assert.equal(first.capitalStatus, 'allocated');
  const restored = structuredClone(root);
  configurePaperCapital(restored, false);
  const hooks = paperCapitalHooks(restored);
  const ended = close(first, 94, at + interval);
  hooks.onPositionClosed(ended, { end: at + interval }, at + interval);
  hooks.onPositionClosed(ended, { end: at + interval }, at + interval);
  assert.equal(restored.paperCapital.book.trades.length, 1);
  assert.equal(restored.paperCapital.book.trades[0].spec.quoteToEur, 0.9);
  assert.ok(ended.capitalResult.net < 0);
  assert.deepEqual(restored.positions, root.positions);
  assert.throws(() => configurePaperCapital(restored, true, config({ initial: 500 })), /iniziale/);
});

test('Monte Carlo riproducibile, edge nullo, stress e campione insufficiente', () => {
  const sample = Array.from({ length: 60 }, (_, i) => ({ r: i % 3 ? 1.5 : -1, initialRisk: 5 }));
  const settings = config({ profile: 'stress' }), options = { paths: 120, horizon: 100, losses: 10 };
  const study = riskResearch(sample, settings, options);
  assert.deepEqual(study, riskResearch(sample, settings, options));
  assert.equal(study.stressCrossed, 7);
  assert.ok(study.scenarios.observed.probability < study.scenarios.zero.probability);
  assert.ok(study.scenarios.reduced.probability <= study.scenarios.zero.probability);
  assert.equal(riskResearch(sample.slice(0, 29), settings).probability, null);
  assert.equal(riskResearch(sample, settings, options, true).probability, null);
  approximate(riskResearch(sample, { ...settings, compound: false }, options).stress.at(-1).equity, 0);
});

test('varianti Baseline indipendenti, filtro sullo spread, ATR alternativo e calendario del weekend', () => {
  const filters = baselineFilters(), result = { atr: 1 };
  const context = { dataQuality: { status: 'good' }, trend: 'range', volatility: { atr: 0.5 } };
  assert.equal(baselineQualityGate('baseline', { result, context, spread: 5, filters }), true);
  assert.equal(baselineQualityGate('baseline-no-range', { result, context, filters }), false);
  assert.equal(baselineQualityGate('baseline-no-range', { result, context: null, filters }), false);
  assert.equal(baselineQualityGate('baseline-stop-atr', { result, referenceATR: 0.5, filters }), false);
  assert.equal(baselineQualityGate('baseline-stop-atr', { result, referenceATR: 1, filters }), true);
  assert.equal(baselineQualityGate('baseline-spread', { result, spread: 0.16, filters }), false);
  assert.equal(baselineQualityGate('baseline-spread', { result, spread: 0.14, filters }), true);
  const friday = Date.parse('2026-03-13T20:50Z');
  assert.equal(weekendCutoff(instrument, 'M5', friday), Date.parse('2026-03-13T20:55Z'));
  assert.equal(weekendEntryAllowed(instrument, 'M5', { t: friday, end: friday + interval }, friday), false);
  assert.equal(weekendCutoff(instrument, 'M5', at), null);
  const goodFridayWeek = Date.parse('2026-04-02T18:00Z');
  assert.ok(weekendCutoff(instrumentFor('SPY'), 'M5', goodFridayWeek));
  assert.deepEqual(simulationFrames({ frame: 'D1', profile: 'intraday', variants: ['baseline-no-range'] }), ['D1']);
});

test('latenza su uscita discrezionale, priorità protezioni, stop e target intrabar, trattamento gap', () => {
  const position = { ...pos(), exitIntent: { observedAt: at - MINUTE, reason: 'CAMBIO_SCENARIO' } };
  const quiet = { t: at, o: 100, h: 102, l: 99 };
  assert.equal(protectiveExit(position, quiet, undefined, 2 * MINUTE), null);
  assert.equal(protectiveExit(position, quiet, 'PRE_WEEKEND', 2 * MINUTE).price, 100);
  assert.equal(protectiveExit(position, { ...quiet, o: 91 }, 'PRE_WEEKEND', 2 * MINUTE).reason, 'STOP_GAP');
  assert.deepEqual(protectiveExit(pos(), { ...quiet, h: 115, l: 90 }), { price: 95, reason: 'STOP_AMBIGUO', at: null });
  assert.equal(protectiveExit(pos(), { ...quiet, o: 120 }).price, 110);
});

test('MFE e MAE su segmento occupato, analisi senza migliore e separazione direzionale', () => {
  const p = pos(), snapshot = { signal: { score: 80 } };
  trackExcursion(snapshot, p, { h: 103, l: 98 });
  trackExcursion(snapshot, close(p, 95, null), { o: 102, t: 1, h: 110, l: 80 }, true);
  const metrics = tradeDiagnostics(snapshot, { entryRaw: 100, initialStop: 95, entryAt: at, exitAt: at + interval });
  assert.deepEqual([metrics.mfe, metrics.mae, metrics.mfeR, metrics.maeR, metrics.durationMinutes], [3, 5, 0.6, 1, 5]);
  const trades = [{ direction: 1, net: 100, r: 2 }, { direction: -1, net: -80, r: -1 }, { direction: 1, net: 20, r: 1 }]
    .map(row => ({ ...row, exitAt: at }));
  const summary = outcomeDiagnostics(trades);
  assert.equal(summary.withoutBest, -60);
  assert.equal(summary.buy.count, 2);
  assert.equal(summary.sell.net, -80);
  approximate(summary.bestShare, 100 / 120);
});

test('CSV esecuzione: validazione metadati timestamp di apertura e conversione', () => {
  const csv = 'timestamp,open,high,low,close,spread_ticks,quote_to_eur\n2026-03-10T00:00:00Z,100,102,99,101,2.5,0.87';
  const imported = importCsv(csv, instrument, 'M5', at + 2 * interval);
  assert.equal(imported.series.M5[0].spreadTicks, 2.5);
  assert.equal(imported.series.M5[0].quoteToEur, 0.87);
  assert.throws(() => importCsv(csv.replace('0.87', '0'), instrument, 'M5', at + 2 * interval), /quote_to_eur/);
  assert.throws(() => importCsv(csv.replace('2.5', '-2'), instrument, 'M5', at + 2 * interval), /spread_ticks/);
});

function fixture() {
  let random = 1, close = 100;
  const bars = Array.from({ length: 250 }, (_, i) => {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    const o = close;
    close += (random / 4294967296 - 0.46) * 1.6;
    return { t: at + i * interval, end: at + (i + 1) * interval, o, h: Math.max(o, close) + 0.05,
      l: Math.min(o, close) - 0.05, c: close, spreadTicks: i % 4, quoteToEur: 0.9 + (i % 5) / 100 };
  }).filter(bar => tradingSession(instrument, bar.t));
  return { instrument, source: 'fixture', series: { M5: bars }, warnings: [] };
}
const sim = { frame: 'M5', start: at, end: at + 255 * interval, threshold: 80 };
const finish = replay => { while (replay.step()) {} return replay.report(); };

test('Baseline V2 invariata sotto limiti di capitale, confronto profili e replay reversibile', () => {
  const data = fixture();
  const funded = createSimulation(data, { ...sim, capital: config() });
  const denied = createSimulation(data, { ...sim, capital: config({ initial: 250, daily: { maxTrades: 1 },
    brokers: { [instrument.id]: { ...spec, marginCap: 1 } } }) });
  const first = finish(funded), second = finish(denied);
  assert.ok(first.trades.length);
  assert.equal(first.currency, 'EUR');
  assert.equal(second.trades.length, 0);
  assert.ok(second.denied > 0);
  assert.deepEqual(funded.view().marks, denied.view().marks);
  assert.ok(first.trades.every(row => Number.isFinite(row.entryATR) && row.contributions.length > 0));
  const csv = resultsCsv([first]);
  for (const column of ['mfeR', 'maeR', 'contributions', 'entrySpreadTicks', 'signalAt', 'entryRate']) assert.match(csv, new RegExp(column));
  const runs = runComparison(data, { ...sim, variants: ['baseline'], capital: config(), capitalComparison: true });
  assert.equal(runs.length, 9);
  funded.reset();
  assert.deepEqual(finish(funded), first);
});

test('spread anomalo esclude solo la variante dedicata, latenza reale tra segnale e apertura', () => {
  const data = fixture();
  const options = { ...sim, capital: config(), filters: { latencyMinutes: 7 } };
  const enabled = finish(createSimulation(data, options));
  assert.ok(enabled.trades.length > 0);
  assert.ok(enabled.trades.every(trade => trade.entryAt >= trade.signalAt + 7 * MINUTE));
  // Even the bars with spread=0 would be eligible. Give every signal a nonzero spread.
  const source = structuredClone(data);
  source.series.M5.forEach(bar => { bar.spreadTicks = 10; });
  assert.ok(finish(createSimulation(source, options)).trades.length > 0);
  assert.equal(finish(createSimulation(source, { ...options, variant: 'baseline-spread',
    filters: { maxSpreadStop: 0 } })).trades.length, 0);
});

test('ATR di entrata esclude le candele la cui pubblicazione è successiva al fill', () => {
  const source = fixture().series.M5, entry = source[25];
  const base = { signal: {} }, altered = { signal: {} };
  const delayed = [...source.slice(0, 25), { ...source[24], h: 10000, availableAt: entry.t + GRACE }];
  recordEntry(base, entry, instrument, 'M5', source.slice(0, 24));
  recordEntry(altered, entry, instrument, 'M5', delayed);
  assert.deepEqual(altered, base);
});

test('variante sperimentale causale: OHLC, cambio e spread futuri non cambiano il prefisso', () => {
  const original = fixture(), changed = structuredClone(original);
  const current = original.series.M5[100];
  const reference = stopReferenceATR(original.series.M5, current);
  assert.ok(reference > 0);
  assert.equal(reference, stopReferenceATR(original.series.M5.slice(0, 100), current));
  const last = changed.series.M5.at(-1);
  last.quoteToEur = 0.2;
  last.spreadTicks = 9999;
  last.h *= 10;
  const options = { ...sim, capital: config(), variant: 'baseline-stop-atr' };
  const a = createSimulation(original, options), b = createSimulation(changed, options);
  for (let i = 0; i < 215; i++) { assert.equal(a.step(), true); assert.equal(b.step(), true); }
  assert.deepEqual(a.view(), b.view());
  assert.deepEqual(a.report(), b.report());
});

test('validazione separa periodi già visti e fuori campione, bootstrap appaiato e Holm', () => {
  const day = 86_400_000, start = Date.UTC(2026, 7, 1), evaluationStart = start + 40 * day, end = evaluationStart + 40 * day;
  assert.throws(() => validationWindows({ start, end: Date.UTC(2026, 11, 6), evaluationStart, testDays: 20 }), /escludano/);
  const windows = validationWindows({ start, end, evaluationStart, testDays: 20 });
  assert.deepEqual(windows, [{ start: evaluationStart, end: evaluationStart + 20 * day },
    { start: evaluationStart + 20 * day, end }]);
  const reports = delta => windows.map(({ start, end }) => ({ start, end, decisionChecks: 30, warnings: [],
    stats: { count: 40, initial: 1000, returnPercent: delta * 20 }, analysis: {
      equityDays: Array.from({ length: 20 }, (_, i) => ({
        day: new Date(start + i * day).toISOString().slice(0, 10), net: delta + (i % 3)
      }))
    } }));
  const runs = [{ variant: 'baseline', windows: reports(0) }, { variant: 'baseline-stop-atr', windows: reports(1) },
    { variant: 'baseline-no-range', windows: reports(-1) }, { variant: 'baseline-weekend', windows: reports(0) }];
  const a = compareOutOfSample(runs);
  assert.deepEqual(a, compareOutOfSample(runs));
  assert.equal(a.rows[0].days, 40);
  assert.ok(a.rows[0].holmP >= a.rows[0].estimate.p);
  assert.equal(a.rows[2].holmP, null);
  runs[1].windows[1].gaps = 1;
  assert.equal(compareOutOfSample(runs).rows[0].estimate, null);
  const training = runs.map(run => ({ ...run.windows[0], stats: { count: 40, returnPercent: run.variant === 'baseline' ? 100 : 1 } }));
  assert.equal(expandingSelection(training, runs, windows)[0].variant, 'baseline');
  assert.equal(expandingSelection(training.map(row => ({ ...row, stats: { count: 0 } })), runs, windows)[0].variant, null);
});

test('validazione con dati scarsi restituisce esito esplicito, senza miglior risultato inventato', () => {
  const data = fixture();
  const result = runValidation(data, { ...sim, start: at - 86400000, end: at + 5 * 86400000, variants: ['baseline-weekend'],
    validation: { evaluationStart: at, testDays: 5 } });
  assert.equal(result.windows.length, 1);
  assert.equal(result.training[0].processed, 0);
  assert.ok(result.runs[0].windows[0].processed > 0);
  assert.equal(result.comparison.rows[0].estimate, null);
  assert.equal(result.selection[0].variant, null);
});
