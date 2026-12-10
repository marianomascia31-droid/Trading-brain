import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyMarket, evaluateAdaptiveSelector, momentumFilter } from '../src/strategies/optimization.js';
import { commonWindow } from '../src/simulation/common-window.js';
import { GRACE, MINUTE } from '../src/market.js';
import { observeResearchExit, researchRisk } from '../src/simulation/management.js';
import { protectiveExit } from '../src/positions.js';
import { GLOBAL_AUDIT_LAB, OPTIMIZATION_LAB, labScenarios } from '../src/simulation/lab.js';
import { LAST_AUDITED_EXCLUSIVE, overlapsAuditArchive, compareOutOfSample } from '../src/simulation/validation.js';
import { quickPeriod } from '../src/simulation/quick-profile.js';

const close = Date.parse('2026-12-07T12:05Z');
const at = close + GRACE;
const context = (direction = 'up') => ({
  asOf: at, dataQuality: { status: 'good', lastCloseAt: close }, trend: direction, lastBar: { end: close },
  momentum: { direction, roc: direction === 'up' ? 1 : -1, rsi: direction === 'up' ? 57 : 43, adx: 28, efficiency: .4 },
  structure: { internal: { direction, breaks: [] }, external: { direction } },
  levels: { resistances: [{ price: 106, distanceATR: 3 }], supports: [{ price: 94, distanceATR: 3 }] },
  volatility: { atr: 2 }, patterns: []
});

test('V3.14 regime: trend forte e debole, indeterminato, lateralità, compressione, espansione e inversione causale', () => {
  const bull = context(), bear = context('down');
  assert.equal(classifyMarket(bull, bull, at).strength, 'strong');
  bear.momentum.adx = 22;
  const weak = classifyMarket(bear, bear, at);
  assert.equal(weak.strength, 'weak');
  assert.equal(weak.regime, 'down');
  assert.equal(classifyMarket(bear, bull, at).regime, 'unknown');
  assert.equal(classifyMarket(bull, { ...bull, asOf: at + 1 }, at).regime, 'unknown');
  assert.equal(classifyMarket({ ...bull, trend: 'range' }, null, at).regime, 'range');
  bull.volatility.compression = true;
  assert.equal(classifyMarket(bull, null, at).regime, 'compression');
  bull.volatility.expansion = true;
  assert.equal(classifyMarket(bull, null, at).regime, 'expansion');
  bull.structure.internal.breaks.push({ type: 'CHoCH', confirmedAt: close, observedAt: at + 1 });
  assert.equal(classifyMarket(bull, null, at).regime, 'expansion');
  bull.structure.internal.breaks[0].observedAt = at;
  assert.equal(classifyMarket(bull, null, at).regime, 'reversal');
});

test('V3.14 filtri Momentum simmetrici, falsi breakout e assenza di dati', () => {
  for (const [direction, sign] of [['up', 1], ['down', -1]]) {
    const view = context(direction);
    assert.equal(momentumFilter('momentum-combined-filter', view, sign, at), true);
    assert.equal(momentumFilter('momentum-directional-filter', view, -sign, at), false);
    view.patterns.push({ type: 'falseBreakout', direction, confirmedAt: close, observedAt: at + 1 });
    assert.equal(momentumFilter('momentum-breakout-filter', view, sign, at), true);
    view.patterns[0].observedAt = at;
    assert.equal(momentumFilter('momentum-breakout-filter', view, sign, at), false);
    assert.equal(momentumFilter('momentum-directional-filter', view, sign, at), true);
  }
  assert.equal(momentumFilter('momentum-combined-filter', null, 1, at), false);
});

test('V3.14 selettore: nessun ingresso su snapshot futuro, conflitto o strategie incompatibili', () => {
  const snapshot = { observedAt: at, roles: { trigger: 'M5', structure: 'M15' },
    direction: 'up', confluence: { missing: [], majorConflict: false },
    frames: { M5: { context: context() }, M15: { context: context() } } };
  assert.match(evaluateAdaptiveSelector({ ...snapshot, observedAt: at + 1 }, { at }).reason, /assente/);
  assert.match(evaluateAdaptiveSelector({ ...snapshot, confluence: { missing: [], majorConflict: true } }, { at }).reason, /Conflitto/);
  const excluded = evaluateAdaptiveSelector(snapshot, { at, enabledStrategies: ['range'] });
  assert.equal(excluded.state, 'noTrade');
  assert.deepEqual(excluded.market.compatible, ['trend', 'pullback', 'breakout']);
});

test('V3.14 segmento comune conserva la pausa prevista, rispetta la guida e ignora barre future', () => {
  const instrument = { id: 'XAU/USD', brokerSource: 'ctrader', brokerCalendar: {
    zone: 'UTC', schedule: [{ from: 86400, to: 86400 + 12 * 3600 }, { from: 86400 + 12 * 3600 + 600, to: 2 * 86400 }],
    holidays: []
  } };
  const b = (offset, duration = 5, extra = {}) => ({ t: close + offset * MINUTE, end: close + (offset + duration) * MINUTE, ...extra });
  const series = { M5: [b(-15), b(-10), b(5), b(10), b(15), b(20), b(25, 5, { provisional: true })],
    M15: [b(-20, 15), b(5, 15), b(20, 15, { availableAt: close + 40 * MINUTE })] };
  const start = close - 15 * MINUTE, end = close + 25 * MINUTE + GRACE;
  assert.deepEqual(commonWindow(instrument, series, ['M5', 'M15'], { start, end }), { start, end });
  const gapped = { ...series, M5: series.M5.filter(row => row.t !== close + 10 * MINUTE) };
  assert.deepEqual(commonWindow(instrument, gapped, ['M5', 'M15'], { start, end }),
    { start, end: close + 10 * MINUTE + GRACE });
  assert.equal(commonWindow(instrument, series, ['M5', 'H1'], { start, end }), null);
});

test('V3.14 modifica il target soltanto all’apertura eseguibile dopo conferma e latenza', () => {
  const position = { direction: 1, entry: { price: 100 }, stop: 98, target: 110, risk: { stop: 98, minimumRR: 1.5 } };
  const signalBar = { t: close - 5 * MINUTE, end: close, c: 102 };
  observeResearchExit(position, signalBar, at, context(), 'structural-target');
  assert.deepEqual(position.risk.pendingTarget, { price: 106, observedAt: at });
  assert.equal(protectiveExit(position, { t: at, o: 102, l: 101, h: 107 }, null, MINUTE), null);
  const exit = protectiveExit(position, { t: at + MINUTE, o: 107, l: 105, h: 107 }, null, MINUTE);
  assert.deepEqual(exit, { reason: 'TARGET_GAP', price: 106, at: at + MINUTE });
});

test('V3.14 uscita per momentum richiede due osservazioni, ignora il futuro e rispetta lo stop sul gap', () => {
  const position = { direction: 1, stop: 98, target: 110 };
  const view = context('down');
  const signalBar = { end: close, c: 100 };
  observeResearchExit(position, signalBar, at, view, 'momentum-exit');
  assert.equal(position.exitIntent, undefined);
  const later = { ...view, asOf: at + MINUTE, lastBar: { end: close + MINUTE } };
  const next = { ...signalBar, end: close + MINUTE };
  observeResearchExit(position, next, at, later, 'momentum-exit');
  assert.equal(position.researchAdverse, 0);
  observeResearchExit(position, signalBar, at, view, 'momentum-exit');
  observeResearchExit(position, next, at + MINUTE, later, 'momentum-exit');
  assert.equal(position.exitIntent.reason, 'DETERIORAMENTO_MOMENTUM');
  assert.equal(protectiveExit(position, { t: at + 2 * MINUTE, o: 97 }, null, MINUTE).reason, 'STOP_GAP');
  assert.equal(protectiveExit(position, { t: at + 2 * MINUTE, o: 101 }, null, MINUTE).reason, 'DETERIORAMENTO_MOMENTUM');
});

test('V3.14 stop ATR controlla il rapporto R/R senza mutare il rischio originale', () => {
  const input = { bar: { c: 100 }, result: { atr: 2 }, choice: { direction: 1 }, settings: { minimumRR: 2 } };
  assert.deepEqual(researchRisk('atr-stop', input), { stop: 96, target: 108, rr: 2, anchor: 96, minimumRR: 2, trailingATR: 0 });
  assert.equal(researchRisk('atr-stop', { ...input, settings: { minimumRR: 2.01 } }), null);
  assert.equal(researchRisk('structural-target', { ...input, context: context() }), null);
});

test('V3.14 Lab preserva 24 scenari esistenti, 21 scenari unici e costi isolati', () => {
  const broker = Object.freeze({ spreadTicks: 20, commissionPerLot: 3, slippageTicks: 5, overnightBps: 1 });
  const capital = { brokers: { 'XAU/USD': broker } };
  const original = labScenarios({ lab: GLOBAL_AUDIT_LAB, capital });
  const experiments = labScenarios({ lab: OPTIMIZATION_LAB, capital });
  assert.equal(original.length, 24);
  assert.equal(original[0].management, 'original');
  assert.equal(new Set(experiments.map(item => item.scenarioKey)).size, 21);
  assert.deepEqual(experiments.find(item => item.scenarioKey === 'baseline@costs-2').capital.brokers['XAU/USD'],
    { spreadTicks: 40, commissionPerLot: 6, slippageTicks: 10, overnightBps: 2 });
  assert.equal(broker.commissionPerLot, 3);
});

test('V3.14 periodo già osservato: i confronti descrittivi non producono una stima inferenziale', () => {
  const start = Date.UTC(2026, 11, 6), end = Date.UTC(2026, 11, 9);
  assert.equal(overlapsAuditArchive([{ start, end }], LAST_AUDITED_EXCLUSIVE), true);
  assert.equal(overlapsAuditArchive([{ start: LAST_AUDITED_EXCLUSIVE, end: LAST_AUDITED_EXCLUSIVE + 86_400_000 }], LAST_AUDITED_EXCLUSIVE), false);
  const report = { start, end, warnings: [], decisionChecks: 1, stats: { count: 40, initial: 1000 },
    analysis: { equityDays: [{ day: '2026-12-06', net: 5 }] } };
  const comparison = compareOutOfSample([{ variant: 'baseline', windows: [report] }, { variant: 'variant', windows: [report] }],
    'baseline', undefined, { descriptiveOnly: true });
  assert.equal(comparison.descriptiveOnly, true);
  assert.equal(comparison.rows[0].estimate, null);
  assert.equal(comparison.rows[0].holmP, null);
});

test('V3.14 il preset preferisce periodi nuovi appena disponibili', () => {
  const start = now => quickPeriod({ holdout: true, now: Date.parse(now), observedUntil: LAST_AUDITED_EXCLUSIVE }).evaluationStart;
  assert.equal(start('2026-12-10T18:43Z'), '2026-12-05');
  assert.equal(start('2026-12-17T18:43Z'), '2026-12-10');
});
