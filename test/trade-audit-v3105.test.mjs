import test from 'node:test';
import assert from 'node:assert/strict';
import { allocateCapital, capitalSettings, capitalStatus, createCapitalBook, settleCapital, settleCapitalPartial } from '../src/capital/engine.js';
import { trackExcursion, tradeDiagnostics } from '../src/capital/diagnostics.js';
import { prepareProfit, profitBar } from '../src/institutional/profit.js';
import { MINUTE, instrumentFor } from '../src/market.js';
import { protectiveExit } from '../src/positions.js';
import { createFunnel, labScenarios } from '../src/simulation/lab.js';
import { managementPlan } from '../src/simulation/management.js';
import { runValidation } from '../src/simulation/replay.js';
import { validationWindows } from '../src/simulation/validation.js';
import { validationCsv } from '../src/simulation/exports.js';

const instrument = instrumentFor('XAU/USD');
const begin = Date.parse('2026-03-10T10:00:00Z');
const span = 5 * MINUTE;
const positionAt = (entry = 100, stop = 95, target = 125) => ({
  id: 'test', instrument: instrument.id, frame: 'M5', direction: 1, entry: { at: begin, price: entry }, stop, target
});
const broker = { leverage: 20, minLot: .01, lotStep: .01, contractSize: 100, tickSize: .01,
  quoteToEur: .87, commissionPerLot: 3, spreadTicks: 20, slippageTicks: 5 };
const capital = options => capitalSettings({ initial: 1_000, profile: 'aggressive', brokers: { [instrument.id]: broker }, ...options });
const bar = (i, o, h, l, c) => ({ t: begin + i * span, end: begin + (i + 1) * span, o, h, l, c });
function policy(id) {
  const pos = positionAt(), book = createCapitalBook(1_000);
  const { trade } = allocateCapital(book, pos, begin, capital({ mode: 'lots', fixedLots: .06 }));
  pos.profit = prepareProfit(pos, trade, managementPlan(id));
  return { pos, book };
}
function inspect({ pos, book }, candle, extra = {}) {
  return profitBar(pos, book.open[pos.id], candle, candle.end + MINUTE, {
    exit: () => protectiveExit(pos, candle), ...extra
  });
}

test('margine percentuale sul collaterale, rispetto del lotto minimo e compatibilità del default', () => {
  for (const [percent, expected] of [[30, .01], [50, .03], [70, .04], [0, .06]]) {
    const settings = capital({ marginLimitPercent: percent });
    const book = createCapitalBook(1_000);
    const { trade } = allocateCapital(book, positionAt(3733, 3729, 3745), begin, settings);
    assert.equal(trade.lots, expected);
    assert.ok(trade.marginUtilizationAtEntry <= (percent || 100));
    assert.ok(Math.abs(book.peakMarginPercent - trade.margin / 10) < 1e-10);
    const state = capitalStatus(book, broker, undefined, undefined, percent);
    assert.ok(state.free + state.used <= state.collateral * (percent || 100) / 100);
  }
  assert.throws(() => capital({ marginLimitPercent: 101 }), /Capitale/);
  const denied = allocateCapital(createCapitalBook(1_000), positionAt(3733, 3729, 3745), begin,
    capital({ mode: 'lots', fixedLots: .06, marginLimitPercent: 30 }));
  assert.match(denied.reason, /Margine/);
});

test('breakeven a 1R usa una chiusura confermata, conserva la grace e applica i costi', () => {
  const ctx = policy('breakeven');
  inspect(ctx, bar(0, 100, 107, 99, 104));
  assert.equal(ctx.pos.profit.pendingStop, null);
  const confirmation = bar(1, 104, 107, 103, 106);
  inspect(ctx, confirmation);
  const pending = ctx.pos.profit.pendingStop;
  assert.ok(pending.price > ctx.book.open.test.entryPrice);
  assert.equal(pending.observedAt, confirmation.end + MINUTE);
  inspect(ctx, bar(2, 106, 108, 104, 107));
  assert.equal(ctx.pos.stop, 95);
  const protectedBar = bar(3, 106, 107, 99, 100);
  assert.equal(inspect(ctx, protectedBar).exit.reason, 'STOP');
  assert.equal(ctx.pos.stop, pending.price);
  assert.ok(ctx.pos.profit.audit[0].effectiveAt >= pending.observedAt);
});

test('trailing ATR, pivot confermato e protezione progressiva conservano una sola direzione dello stop', () => {
  const atr = policy('atr'), structure = policy('structure'), progressive = policy('progressive');
  const candle = bar(0, 100, 117, 99, 115);
  inspect(atr, candle, { confirmedATR: 3 });
  inspect(structure, candle, { swing: 108 });
  inspect(progressive, candle);
  for (const ctx of [atr, structure, progressive]) assert.equal(ctx.pos.profit.fills.length, 0);
  assert.equal(atr.pos.profit.pendingStop.price, 109);
  assert.equal(structure.pos.profit.pendingStop.price, 108);
  assert.equal(progressive.pos.profit.pendingStop.policy, 'progressive-3R');
  assert.ok(progressive.pos.profit.pendingStop.price > 105);
  const detectedAt = progressive.pos.profit.pendingStop.observedAt;
  inspect(progressive, bar(1, 115, 116, 113, 114));
  assert.equal(progressive.pos.stop, 95);
  inspect(progressive, bar(2, 114, 115, 113, 113));
  assert.ok(progressive.pos.stop > 105);
  assert.equal(progressive.pos.profit.audit[0].observedAt, detectedAt);
  assert.equal(progressive.pos.profit.pendingStop, null);
});

test('TP1 e TP2 riducono il lotto e il margine, TP3 chiude il residuo; stop prioritario nella candela ambigua', () => {
  const ctx = policy('partials');
  const ambiguous = bar(0, 100, 130, 94, 120);
  assert.equal(inspect(ctx, ambiguous).exit.reason, 'STOP_AMBIGUO');
  assert.equal(ctx.pos.profit.fills.length, 0);
  const targets = bar(1, 104, 125, 103, 124);
  const result = inspect(ctx, targets);
  assert.deepEqual(result.fills.map(item => [item.label, item.lots]), [['TP1', .02], ['TP2', .02]]);
  for (const fill of result.fills) assert.ok(settleCapitalPartial(ctx.book, ctx.pos.id, fill));
  assert.equal(ctx.book.open.test.lots, .02);
  assert.equal(result.exit.reason, 'TARGET');
  const end = settleCapital(ctx.book, { ...ctx.pos, exit: result.exit }, targets, targets.end);
  assert.equal(end.partials.length, 2);
  assert.equal(end.lots, .06);
  assert.equal(end.fees, .36);
  assert.equal(Object.keys(ctx.book.open).length, 0);
  assert.equal(managementPlan('original').enabled, false);
});

test('MFE usa estremi causali prima dell’uscita e il funnel assegna un solo esito a ogni trigger', () => {
  const pos = positionAt(), before = bar(1, 101, 109, 99, 107), stop = bar(2, 106, 120, 94, 119);
  const snapshot = { signal: {} };
  trackExcursion(snapshot, pos, before);
  trackExcursion(snapshot, { ...pos, exit: { at: null, price: 95 } }, stop, true);
  const stats = tradeDiagnostics(snapshot, { entryRaw: 100, initialStop: 95, entryAt: begin, exitAt: stop.end });
  assert.equal(stats.mfe, 9);
  assert.equal(stats.mfeR, 1.8);
  assert.equal(stats.mfeCandleAt, before.t);
  const funnel = createFunnel();
  funnel.transition('fusion', 'confirmed');
  funnel.transition('fusion', 'confirmed');
  funnel.disposition('fusion', 'regime', 'unknown / unknown', 'Regime incompatibile');
  funnel.disposition('fusion', 'segnale', 'up / unknown');
  const [result] = funnel.report();
  assert.equal(result.triggers, Object.values(result.triggerDispositions).reduce((a, b) => a + b, 0));
  assert.equal(result.triggerReasons['regime · Regime incompatibile'], 1);
});

test('varianti e soglie sono fissate prima del fuori campione, identificabili e prive di selezione automatica', () => {
  const scenario = { lab: 'management', variants: ['institutional-fusion'], capital: capital(), capitalModel: 'advanced',
    frame: 'M5', start: begin, end: begin + 12 * 1440 * MINUTE, threshold: 80 };
  const sets = labScenarios(scenario);
  assert.equal(sets.length, 7);
  assert.equal(sets[0].variant, 'baseline');
  assert.equal(new Set(sets.map(row => row.scenarioKey)).size, 7);
  assert.deepEqual(labScenarios({ ...scenario, lab: 'fusion-thresholds' }).map(row => row.threshold), [70,80,90,70,80,90]);
  assert.deepEqual(labScenarios({ ...scenario, lab: 'margin' }).map(row => row.capital.marginLimitPercent), [0,30,50,70]);
  assert.throws(() => validationWindows({ start: Date.UTC(2026, 10, 19), end: Date.UTC(2026, 11, 12),
    evaluationStart: Date.UTC(2026, 11, 4), excludeFusionSample: true }), /4 dicembre/);
  const review = runValidation({ instrument, series: { M5: [bar(0, 100, 101, 99, 100)] } }, {
    ...scenario, validation: { evaluationStart: begin + 6 * 1440 * MINUTE, testDays: 5 } });
  assert.equal(review.training.length, 7);
  assert.ok(review.training.every(row => row.segment === 'development'));
  assert.ok(review.runs.every(run => run.windows.every(row => row.segment === 'out-of-sample')));
  assert.equal(review.selection, null);
  assert.match(validationCsv(review), /institutional-fusion@breakeven/);
});
