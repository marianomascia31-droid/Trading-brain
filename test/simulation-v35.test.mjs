import test from 'node:test';
import assert from 'node:assert/strict';
import { GRACE, frames, instrumentFor } from '../src/market.js';
import { configure, initialState, processBatch } from '../src/engine.js';
import { evaluateDecision } from '../src/strategies/decision.js';
import { createBudget, configureBudget, createBudgetedAdapter } from '../src/multi-timeframe/budget.js';
import { expectedTrigger } from '../src/decision-diagnostics.js';
import { fetchHistory, importCsv, simulationFrames, VARIANTS } from '../src/simulation/data.js';
import { createSimulation, runComparison } from '../src/simulation/replay.js';
import { executionPrice, performance, resultsCsv, simulationCosts, sizePosition, valueTrade } from '../src/simulation/performance.js';

const instrument = instrumentFor('EUR/USD');
const begin = Date.parse('2026-03-10T00:00Z'), interval = frames.M5.ms;
const date = time => new Date(time).toISOString().slice(0, 19) + 'Z';
function fixture(length = 250) {
  let random = 1, close = 100;
  const bars = Array.from({ length }, (_, i) => {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    const o = close;
    close += (random / 4294967296 - 0.46) * 1.6;
    return { t: begin + i * interval, end: begin + (i + 1) * interval, o,
      h: Math.max(o, close) + 0.05, l: Math.min(o, close) - 0.05, c: close };
  });
  return { instrument, source: 'fixture', series: { M5: bars }, warnings: [] };
}
const config = { frame: 'M5', start: begin, end: begin + 255 * interval, threshold: 80 };
const finish = replay => { while (replay.step()) {} return replay.report(); };

test('CSV multilivello, timestamp UTC e ricezione esplicita, senza ammettere anticipazioni', () => {
  const csv = [
    'symbol;timeframe;timestamp;open;high;low;close;available_at',
    'EUR/USD;M5;2026-03-10T00:00:00Z;1.10;1.11;1.09;1.10;2026-03-10T00:06:30Z',
    'EUR/USD;H1;2026-03-10T00:00:00Z;1.10;1.12;1.09;1.11;'
  ].join('\n');
  const data = importCsv(csv, instrument, 'M15', begin + 10 * interval * 20);
  assert.equal(data.series.M5[0].availableAt, begin + 390_000);
  assert.equal(data.series.H1[0].availableAt, begin + 3_600_000 + GRACE);
  assert.throws(() => importCsv(csv.replace('00:06:30', '00:05:00'), instrument, 'M5'), /available_at/);
  assert.throws(() => importCsv(csv.replace('1.09;1.10', '1.12;1.10'), instrument, 'M5'), /OHLC/);
  assert.throws(() => importCsv(csv.replace('EUR/USD;M5;', 'SPY;M5;'), instrument, 'M5'), /Strumento/);
  assert.throws(() => importCsv(csv + '\n' + csv.split('\n')[1].replace('1.11;1.09;1.10', '1.11;1.09;1.11'), instrument, 'M5'), /duplicate/);
});

test('step espone solo il passato; Reset produce sequenza e risultati identici al backtest', () => {
  const dataset = fixture(), play = createSimulation(dataset, config);
  assert.equal(play.view().bars.length, 0);
  assert.equal(play.step(), true);
  assert.deepEqual(play.view().bars.map(bar => bar.t), [begin]);
  assert.equal(play.view().marks.length, 0);
  const a = finish(play);
  assert.equal(a.processed, 250);
  assert.ok(a.trades.length > 0);
  assert.ok(play.view().marks.every(mark => mark.observedAt <= dataset.series.M5.at(-1).end + GRACE));
  play.reset();
  assert.equal(play.view().bars.length, 0);
  assert.deepEqual(finish(play), a);
  assert.deepEqual(runComparison(dataset, { ...config, variants: ['baseline'] }), [a]);
});

test('replay rispetta ritardi simultanei, confini del periodo e warm-up pre-periodo', () => {
  const dataset = fixture(8);
  const [first, second] = dataset.series.M5;
  first.availableAt = second.availableAt = second.end + GRACE;
  const replay = createSimulation(dataset, { ...config, end: dataset.series.M5[3].end + GRACE });
  assert.equal(replay.step(), true);
  assert.deepEqual(replay.view().bars.map(bar => bar.t), [first.t, second.t]);
  assert.equal(finish(replay).processed, 4);
  const warm = createSimulation(fixture(), { ...config, start: begin + 100 * interval });
  warm.step();
  assert.equal(warm.view().bars.length, 1);
  assert.ok(warm.view().bars[0].end >= begin + 100 * interval);
  const bad = fixture(2);
  bad.series.M5[0].availableAt = bad.series.M5[0].end;
  assert.throws(() => createSimulation(bad, config), /confermata/);
});

test('soglia 80 nella Baseline e assenza di segnali inventati se mancano serie per le strategie multi', () => {
  const source = fixture(), replay = createSimulation(source, config);
  finish(replay);
  assert.ok(replay.view().marks.filter(event => event.type !== 'CLOSE').every(event => event.score >= 80));
  const results = runComparison(source, { ...config, variants: VARIANTS.map(([id]) => id), profile: 'scalping' });
  assert.equal(results.length, 8);
  assert.ok(results.slice(1).every(row => row.trades.length === 0 && row.decisionChecks === 0 && row.stats.insufficient &&
    row.warnings.some(warning => warning.includes('Timeframe assenti'))));
  assert.deepEqual(simulationFrames({ frame: 'M5', profile: 'scalping', variants: ['multi'] }), ['M5', 'H1', 'M15']);
});

test('la modifica del dato futuro non riscrive il prefisso del replay', () => {
  const source = fixture(), changed = structuredClone(source);
  const future = changed.series.M5.at(-1);
  Object.assign(future, { c: future.c + 50, h: future.h + 50 });
  const a = createSimulation(source, config), b = createSimulation(changed, config);
  for (let i = 0; i < 235; i++) { assert.equal(a.step(), true); assert.equal(b.step(), true); }
  assert.deepEqual(a.view(), b.view());
  assert.deepEqual(a.report(), b.report());
});

test('una lacuna durante una posizione congela il percorso dei prezzi e non inventa un fill', () => {
  const original = createSimulation(fixture(), config);
  finish(original);
  const firstTrade = original.report().trades[0];
  const missingAt = firstTrade.entryAt + interval;
  const data = fixture();
  data.series.M5 = data.series.M5.filter(bar => bar.t !== missingAt);
  const result = finish(createSimulation(data, config));
  if (firstTrade.exitAt <= firstTrade.entryAt + interval) assert.ok(result.gaps);
  else {
    assert.equal(result.gapLocked, true);
    assert.ok(result.warnings.some(value => value.includes('Posizione sospesa')));
    assert.equal(result.trades.length, 0);
  }
  assert.ok(result.gaps > 0);
});

test('prezzi eseguiti, dimensionamento a rischio, commissioni e rollover overnight', () => {
  const costs = simulationCosts({ capital: 10000, riskPercent: 1, spreadBps: 10,
    slippageBps: 5, commissionBps: 10, commissionFixed: 2, overnightBps: 10 });
  const pos = { instrument: instrument.id, id: 'one', direction: 1, frame: 'M5', entry: { at: begin, price: 100 }, stop: 95 };
  const trade = sizePosition(pos, costs.capital, costs, 'up');
  assert.equal(executionPrice(100, 1, costs), 100.1);
  assert.ok(Math.abs(trade.initialRisk - 100) < 1e-8);
  const next = valueTrade(trade, 105, begin + 86_400_000, costs);
  const today = valueTrade(trade, 105, begin + interval, costs);
  assert.equal(next.nights, 1);
  assert.equal(next.exitPrice, 105 * 0.999);
  assert.ok(next.net < today.net && today.net < today.gross);
  assert.ok(next.overnight > 0 && next.fees > 4);
  assert.throws(() => simulationCosts({ riskPercent: 0 }));
  assert.equal(sizePosition(pos, 1, costs), null);
});

test('metriche, drawdown mark-to-market, streak e raggruppamenti', () => {
  const trades = [100, 30, -40, -60, 10].map((net, i) => ({
    net, r: net / 50, entryAt: begin + i, exitAt: begin + i + 1, strategy: 'trend', instrument: instrument.id, regime: 'up'
  }));
  const equity = [1000, 1100, 1130, 1090, 1030, 1040].map((capital, i) => ({ capital, at: begin + i }));
  const result = performance(1000, equity, trades);
  assert.deepEqual([result.final, result.profit, result.winRate, result.profitFactor, result.expectancy, result.maxDrawdown,
    result.maxWins, result.maxLosses, result.count, result.insufficient], [1040, 40, 60, 1.4, 8, 100, 2, 2, 5, true]);
  assert.equal(result.grouped.strategy.trend.meanR, result.meanR);
  assert.equal(result.grouped.regime.up.count, 5);
  assert.equal(result.grouped.instrument[instrument.id].count, 5);
  assert.equal(performance(1000, [], [trades[0]]).profitFactor, null);
  const csv = resultsCsv([{ variant: 'multi', trades }]);
  assert.equal(csv.trim().split('\r\n').length, 6);
  assert.ok(csv.includes(date(begin + 1).slice(0, 19)));
});

test('download storico usa il budget condiviso e espone le serie saltate', async () => {
  const root = { apiBudget: createBudget() };
  configureBudget(root.apiBudget, { perMinute: 1, perDay: 3, reserve: 0 });
  const now = begin + 50 * interval, called = [];
  const adapter = createBudgetedAdapter({ async read(args) {
    called.push(args.frame);
    const bar = fixture(2).series.M5[0];
    return { bars: [{ ...bar, sourceAt: bar.t }] };
  } }, () => ({ update: async mutate => mutate(root) }), () => now);
  const data = await fetchHistory(adapter, instrument, ['M5', 'M15'], { start: begin, end: now, now: () => now });
  assert.deepEqual(called, ['M5']);
  assert.equal(data.series.M5.length, 1);
  assert.ok(data.warnings.some(warning => warning.includes('Budget al minuto')));
});

test('diagnostica segnala bootstrap e duplicati, e il decisore traccia esclusioni e soglia', () => {
  const state = initialState(), bars = fixture(3).series.M5;
  configure(state, { enabled: false }, begin - interval);
  const evaluate = (rows, at) => processBatch(state, { instrument, frame: 'M5', bars: rows, observedAt: at,
    entryDecision: () => evaluateDecision(null, { at, settings: { minimumScore: 80 }, enabledStrategies: ['breakout'] }) });
  assert.match(evaluate([bars[0]], bars[0].end + GRACE).cycle.reason, /Inizializzazione/);
  assert.match(evaluate([bars[0]], bars[0].end + GRACE + 1).cycle.reason, /Nessuna nuova/);
  const cycle = evaluate([bars[0], bars[1]], bars[1].end + GRACE).cycle;
  assert.equal(cycle.evaluation.candleCloseAt, bars[1].end);
  assert.equal(state.signals.length, 0);
  const decision = evaluateDecision(null, { at: begin, settings: { minimumScore: 80 }, enabledStrategies: ['breakout'] });
  assert.equal(decision.threshold, 80);
  assert.equal(decision.strategies.length, 6);
  assert.ok(decision.strategies.some(row => row.id === 'trend' && row.reason.includes('Disattivata')));
  assert.equal(expectedTrigger(instrument, 'M5', begin, begin + 10), begin + interval + GRACE);
});

test('il replay sperimentale usa snapshot multi-timeframe pronti quando arriva la barra guida', async () => {
  const { aggregateBars } = await import('../src/multi-timeframe/aggregation.js');
  const data = fixture(600);
  data.series.M5 = data.series.M5.map(bar => ({ ...bar, availableAt: bar.end + GRACE }));
  const end = data.series.M5.at(-1).end + GRACE;
  data.series.M15 = aggregateBars(instrument, 'M5', 'M15', data.series.M5, end);
  data.series.H1 = aggregateBars(instrument, 'M5', 'H1', data.series.M5, end);
  const replay = createSimulation(data, { ...config, end, profile: 'scalping', variant: 'multi' });
  assert.equal(replay.step(), true);
  assert.match(replay.view().previous?.reason ?? 'Inizializzazione', /Inizializzazione|insufficienti/);
  const report = finish(replay);
  assert.ok(report.decisionChecks > 0);
  assert.equal(report.total, 600);
  assert.equal(replay.view().previous.strategies.length, 6);
  assert.ok(replay.view().marks.filter(event => event.type !== 'CLOSE').every(event => event.score >= 80));
});

test('il backtest conclude solo lo scenario con lacuna aperta e conserva il risultato parziale', () => {
  const valid = finish(createSimulation(fixture(), config));
  const openAcrossTwoBars = valid.trades.find(trade => trade.exitAt > trade.entryAt + interval);
  assert.ok(openAcrossTwoBars);
  const dataset = fixture();
  const missingAt = openAcrossTwoBars.entryAt + interval;
  dataset.series.M5 = dataset.series.M5.filter(bar => bar.t !== missingAt);
  const results = runComparison(dataset, { ...config, variants: ['baseline', 'trend'], profile: 'scalping' });
  assert.equal(results.length, 2);
  const partial = results[0];
  assert.equal(partial.stoppedAtGap, true);
  assert.equal(partial.coverageComplete, false);
  assert.equal(partial.firstFrozenGap.from, missingAt);
  assert.equal(partial.firstFrozenGap.to, missingAt + interval);
  assert.ok(partial.unprocessedBars > 0);
  assert.equal(partial.processed + partial.unprocessedBars, partial.total);
  assert.ok(partial.warnings.some(warning => warning.includes('Risultato parziale')));
  assert.ok(partial.trades.every(trade => trade.exitAt <= missingAt));
  assert.equal(results[1].processed, results[1].total);
  const replay = finish(createSimulation(dataset, config));
  assert.equal(replay.processed, replay.total);
  assert.equal(replay.stoppedAtGap, false);
  assert.equal(replay.stats.final, partial.stats.final);
});
