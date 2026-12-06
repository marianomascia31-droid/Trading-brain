import test from 'node:test';
import assert from 'node:assert/strict';
import { capitalSettings, createCapitalBook } from '../src/capital/engine.js';
import { FUSION, createFusion, observeFusion, evaluateFusion } from '../src/institutional/decision.js';
import { SETUPS } from '../src/institutional/setups.js';
import { GRACE, frames, instrumentFor, tradingSession } from '../src/market.js';
import { fetchHistory, importCsv, FUSION_VARIANTS } from '../src/simulation/data.js';
import { historyCsv } from '../src/simulation/history.js';
import { funnelCsv } from '../src/simulation/lab.js';
import { createSimulation, runComparison } from '../src/simulation/replay.js';
import { aggregateBars } from '../src/multi-timeframe/aggregation.js';

const instrument = instrumentFor('XAU/USD');
const begin = Date.parse('2026-03-10T00:00:00Z');
const step = frames.M5.ms;
const candle = (i, o, h, l, c, metadata = {}) => ({
  t: begin + i * step, end: begin + (i + 1) * step, o, h, l, c, ...metadata
});
const spec = { leverage: 20, contractSize: 100, minLot: .01, lotStep: .01, tickSize: .01,
  quoteToEur: .9, spreadTicks: 3, slippageTicks: 2, commissionPerLot: 1.5, overnightBps: 10 };
const money = capitalSettings({ initial: 1_000, mode: 'cash', cashRisk: 25,
  brokers: { [instrument.id]: spec }, daily: { target: 30, lossLimit: 30, maxTrades: 1, stopAtTarget: true } });
const seeded = seed => () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;

function fusionFixture(length = 150) {
  const rand = seeded(17);
  let close = 1_000;
  return Array.from({ length }, (_, i) => {
    const phase = i % 36, scale = phase < 23 ? 3 : phase < 32 ? .26 : 6;
    const o = close, c = close += (rand() - .485) * scale;
    return candle(i, o, Math.max(o, c) + rand() * scale * .24, Math.min(o, c) - rand() * scale * .24, c);
  });
}

function fusionSnapshot(bar, at, side) {
  const context = { regime: 'up', momentum: { direction: side > 0 ? 'up' : 'down' }, volatility: { abnormal: false } };
  return { observedAt: at, instrument: instrument.id, roles: { structure: 'H1', trigger: 'M5' }, direction: 'up',
    confluence: { missing: [] }, frames: { H1: { context }, M5: { context, data: { status: 'ready', lastCloseAt: bar.end } } },
    levels: [{ price: 800 }, { price: 1400 }] };
}

test('sei setup Fusion raggiungibili da OHLC progressivo; il gate capitale lascia leggibile lo score', () => {
  const bars = fusionFixture();
  const model = createFusion(), reached = new Set(), patterns = new Set();
  for (const [i, bar] of bars.entries()) {
    const at = bar.end + GRACE;
    observeFusion(model, instrument, [bar, bars.at(-1)], at, null, undefined, (_row, observations) => {
      for (const item of observations) patterns.add(item.key);
    });
    assert.equal(model.analysis.cursor, bars[i].t);
    for (const item of model.confirmed.filter(row => row.state === 'confirmed' && !reached.has(row.key))) {
      const snapshot = fusionSnapshot(bar, at, item.side);
      const opts = { at, settings: { minimumScore: 80 }, enabledSetups: [item.key],
        spreadTicks: 1, tickSize: .01, requireAccount: true, diagnostics: true };
      const blocked = evaluateFusion(model, snapshot, opts);
      assert.equal(blocked.state, 'noTrade');
      assert.equal(blocked.setupDiagnostics[0].block, 'capital');
      assert.ok(blocked.setupDiagnostics[0].score >= 80);
      const result = evaluateFusion(model, snapshot, { ...opts, account: { enabled: true, book: createCapitalBook(1_000), settings: money } });
      assert.equal(result.state, 'confirmed', result.reason);
      assert.equal(result.setup.setupId, item.key);
      assert.ok(result.setup.risk.rr >= 1.5);
      assert.equal(result.setupDiagnostics[0].trigger, true);
      assert.ok(item.index < i + 1);
      reached.add(item.key);
    }
  }
  assert.deepEqual([...reached].sort(), Object.keys(SETUPS).sort());
  assert.deepEqual([...patterns].sort(), Object.keys(SETUPS).sort());
});

test('Strategy Lab confronta Fusion e sei setup, e non confonde pattern, esclusioni per dati e ingressi', () => {
  const series = { M5: fusionFixture() };
  const dataset = { instrument, source: 'fixture', series };
  const options = { frame: 'M5', start: begin, end: series.M5.at(-1).end + GRACE, threshold: 80,
    variant: FUSION, variants: [FUSION], fusion: { setups: { enabled: ['sweep'] } }, capitalModel: 'standard' };
  const results = runComparison(dataset, { ...options, lab: 'fusion' });
  assert.deepEqual(results.map(item => item.variant), [FUSION, ...FUSION_VARIANTS.map(([id]) => id)]);
  assert.deepEqual(results[0].fusion.enabled, ['sweep']);
  for (const result of results.slice(1)) {
    const [diagnostic] = result.funnel;
    assert.equal(result.funnel.length, 1);
    assert.equal(diagnostic.id, result.variant);
    assert.ok(diagnostic.patterns && diagnostic.triggers && diagnostic.blocks.data);
    assert.deepEqual(result.executions, { signals: 0, entries: 0, closed: 0, cancelled: 0, unfilled: 0 });
  }
  const scores = runComparison(dataset, { ...options, lab: 'thresholds', variant: FUSION + '/sweep' });
  assert.deepEqual(scores.map(row => row.threshold), [70, 80, 90]);
  assert.match(funnelCsv(results), /"institutional-fusion\/sweep","blocks","data","[0-9]+"/);
});

function executionFixture() {
  const rand = seeded(1);
  let close = 100;
  const bars = Array.from({ length: 250 }, (_, i) => {
    const o = close;
    close += (rand() - 0.46) * 1.6;
    return candle(i, o, Math.max(o, close) + .05, Math.min(o, close) - .05, close, { spreadTicks: 5, quoteToEur: .93 });
  }).filter(bar => tradingSession(instrument, bar.t));
  return { instrument, series: { M5: bars }, source: 'fixture' };
}

test('conto EUR esplicito, size/margine e costi effettivi, rifiuti giornalieri e nessun fallback USD', () => {
  const dataset = executionFixture();
  const opts = { variant: 'baseline', variants: ['baseline'], frame: 'M5', start: begin, end: begin + 255 * step, threshold: 80 };
  const [standard] = runComparison(dataset, { ...opts, capitalModel: 'standard' });
  assert.equal(standard.stats.initial, 10_000);
  assert.ok(standard.trades.every(row => row.fees === 0 && row.friction === 0 && row.lots == null));
  assert.throws(() => createSimulation(dataset, { ...opts, capitalModel: 'advanced' }), /modello di capitale/);
  assert.throws(() => createSimulation(dataset, { ...opts, capitalModel: 'advanced', capital: { initial: 1000 } }), /Specifiche broker/);
  assert.throws(() => createSimulation(dataset, { ...opts, capitalModel: 'standard', capital: money }), /modello di capitale/);
  const [eur] = runComparison(dataset, { ...opts, capitalModel: 'advanced', capital: money, researchEnabled: false });
  assert.equal(eur.stats.initial, 1_000);
  assert.equal(eur.currency, 'EUR');
  assert.equal(eur.executions.signals, standard.executions.signals);
  assert.ok(eur.executions.entries < standard.executions.entries);
  assert.ok(eur.executions.cancelled > 0);
  assert.ok(eur.peakMargin > 0);
  assert.ok(Object.keys(eur.denials).some(reason => /massimo|Obiettivo|perdita/i.test(reason)));
  assert.ok(eur.trades.length);
  for (const row of eur.trades) {
    assert.equal(row.riskBudget, 25);
    assert.ok(row.lots >= .01 && Math.abs(row.lots / .01 - Math.round(row.lots / .01)) < 1e-8);
    assert.ok(row.initialRisk <= 25 && row.margin > 0 && row.friction > 0);
    assert.equal(row.spec.spreadTicks, 5);
    assert.equal(row.spec.quoteToEur, .93);
    assert.equal(row.exitRate, .93);
    assert.ok(Math.abs(row.fees - row.lots * 1.5 * 2) < 1e-8);
    assert.ok(Math.abs(row.margin - row.entryPrice * row.lots * 100 * .93 / 20) < 1e-8);
  }
  assert.equal(eur.funnel[0].entries, eur.executions.entries);
  assert.equal(eur.funnel[0].closed, eur.stats.count);
});

test('export OHLC usa i dati acquisiti, conserva volume, warm-up, lacune ed esclusioni e non reinserisce aggregati', async () => {
  const rows = Array.from({ length: 21 }, (_, i) => candle(i, 100, 102, 98, 101,
    { volume: 5, availableAt: begin + (i + 1) * step + GRACE }));
  const m15 = aggregateBars(instrument, 'M5', 'M15', rows, rows.at(-1).availableAt)
    .slice(0, 4).map(({ source, sourceFrame, ...bar }) => bar);
  const missing = m15.pop();
  const end = rows.at(-1).availableAt;
  const start = begin + 7 * step;
  const bad = { ...candle(2, 95, 96, 93, 94), appearance: 'DO-NOT-EXPORT-API-KEY', displayOnly: true, exclusion: 'Fuori sessione' };
  const dataset = await fetchHistory({ async read({ frame }) {
    return frame === 'M5' ? { bars: rows, displayBars: [bad] } : { bars: frame === 'M15' ? m15 : [] };
  } }, instrument, ['M5', 'M15', 'H1'], { start, end, now: () => end });
  const [report] = runComparison(dataset, { start, end, frame: 'M5', variants: [FUSION], captureHistory: true });
  const aggregate = report.history.find(row => row.frame === 'M15' && row.bar.t === missing.t);
  assert.ok(aggregate);
  assert.equal(aggregate.bar.volume, 15);
  assert.ok(aggregate.observedAt >= aggregate.bar.end + GRACE);
  const csv = historyCsv(dataset, { start, end, frames: ['M5', 'M15', 'H1'] }, [report]);
  assert.match(csv, /"used_aggregate","XAU\/USD","M15"/);
  assert.match(csv, /"Twelve Data storico[^"]*","aggregate","M5"/);
  assert.match(csv, /"warmup","confirmed"/);
  assert.match(csv, /"gap","XAU\/USD","H1"/);
  assert.match(csv, /"excluded","Fuori sessione"/);
  assert.doesNotMatch(csv, /API-KEY/);
  const imported = importCsv(csv, instrument, 'M5', end + GRACE);
  for (const frame of ['M5', 'M15']) {
    assert.deepEqual(imported.series[frame].map(({ t, end, o, h, l, c, volume, availableAt }) =>
      ({ t, end, o, h, l, c, volume, availableAt })), dataset.series[frame]);
  }
});
