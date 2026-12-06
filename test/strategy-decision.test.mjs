import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDecision } from '../src/strategies/decision.js';
import { strategies, plannedStrategies } from '../src/strategies/registry.js';
import { structuralRisk, riskSettings, updateRiskAtClose } from '../src/strategies/risk.js';
import { fillEntry, protectiveExit } from '../src/positions.js';
import { configure, initialState, processBatch } from '../src/engine.js';
import { frames, GRACE, MINUTE, instrumentFor } from '../src/market.js';

const fx = instrumentFor('EUR/USD');
const begin = Date.parse('2026-03-10T10:00:00Z'), step = frames.M5.ms;
const closeAt = begin + 2 * step;
const observedAt = closeAt + GRACE;
const fakeBar = (i, overrides = {}) => ({ t: begin + i * step, end: begin + (i + 1) * step, o: 100, h: 101, l: 99, c: 100, ...overrides });
const event = (type, direction = 'up', extra = {}) => ({
  type, direction, confirmedAt: closeAt, observedAt, reference: 98, price: 98, ...extra
});
const structure = () => ({ low: { price: 97 }, high: { price: 115 }, breaks: [] });
function snapshot() {
  const market = frame => ({ timeframe: frame, asOf: observedAt, trend: 'up', regime: 'up',
    volatility: { atr: 2, expansion: false }, previousVolatility: { compression: false },
    lastBar: { h: 101, l: 99 },
    momentum: { direction: 'up', weakening: false },
    structure: { internal: structure(), external: structure() }, patterns: [], patternHistory: [],
    levels: { previousHigh: 98, previousLow: 90, supports: [], resistances: [] } });
  const result = { instrument: fx.id, observedAt, profile: 'scalping', direction: 'up',
    roles: { structure: 'H1', setup: 'M15', trigger: 'M5' }, levels: [{ price: 115 }],
    scenario: { type: 'bullishContinuation' },
    confluence: { missing: [], directional: 'aligned', defense: { price: 95 } }, frames: {} };
  for (const frame of ['H1', 'M15', 'M5']) result.frames[frame] = { context: market(frame),
    data: { status: 'ready', lastPrice: 100, lastCloseAt: closeAt, lastObservationAt: observedAt,
      lastConfirmedBars: [closeAt - 2 * step, closeAt - step, closeAt] } };
  return result;
}
const assess = (ctx, strategy, options) => evaluateDecision(ctx,
  { at: observedAt, enabledStrategies: strategy ? [strategy] : undefined, ...options });
const trigger = ctx => ctx.frames.M5.context;
function confirmed(ctx, strategy) {
  const result = assess(ctx, strategy);
  assert.equal(result.state, 'confirmed', result.reason);
  assert.equal(result.setup.strategyId, strategy);
  assert.ok(result.setup.risk.rr >= 1.5);
  assert.ok(result.setup.strategyVersion.endsWith('/1.0'));
  assert.ok(result.setup.trigger && result.setup.invalidation && result.setup.reason);
  return result.setup;
}

test('registro: sei contratti versionati e due moduli futuri senza regole', () => {
  assert.equal(strategies.length, 6);
  for (const rules of strategies) {
    for (const key of ['regimes', 'timeframes', 'conditions', 'optional', 'trigger', 'invalidation', 'stop', 'target', 'ratio', 'scoring', 'version']) {
      assert.ok(rules[key]?.length, rules.id + ' ' + key);
    }
  }
  assert.ok(plannedStrategies.every(rule => rule.status === 'awaiting-rules' && !rule.assess));
});

test('Trend Following: il BOS deve essere sulla candela trigger corrente', () => {
  const ctx = snapshot();
  assert.equal(assess(ctx, 'trend').state, 'forming');
  trigger(ctx).structure.internal.breaks.push(event('BOS', 'up', { confirmedAt: closeAt - step }));
  assert.equal(assess(ctx, 'trend').state, 'forming');
  trigger(ctx).structure.internal.breaks.push(event('BOS'));
  const setup = confirmed(ctx, 'trend');
  assert.equal(setup.risk.stop, 96.5);
  assert.equal(setup.score, 85);
});

test('Pullback: difesa guida e rifiuto recente richiedono ripartenza confermata', () => {
  const ctx = snapshot();
  trigger(ctx).patternHistory.push(event('rejection', 'up', { confirmedAt: closeAt - step }));
  assert.equal(assess(ctx, 'pullback').state, 'forming');
  trigger(ctx).structure.internal.breaks.push(event('CHoCH'));
  confirmed(ctx, 'pullback');
  ctx.confluence.defense.price = 99;
  assert.equal(assess(ctx, 'pullback').state, 'noTrade');
});

test('Breakout: estremo noto, close oltre il livello e stop strutturale', () => {
  const ctx = snapshot();
  trigger(ctx).patterns.push(event('breakout'));
  const setup = confirmed(ctx, 'breakout');
  assert.equal(setup.risk.anchor, 98);
  assert.equal(setup.risk.target, 115);
  trigger(ctx).patterns[0].reference = 99;
  assert.equal(assess(ctx, 'breakout').state, 'noTrade');
});

test('Reversal: CHoCH superiore più trigger inferiore concorde', () => {
  const ctx = snapshot();
  ctx.confluence.reversalBreak = event('CHoCH', 'up', { timeframe: 'H1' });
  assert.equal(assess(ctx, 'reversal').state, 'forming');
  trigger(ctx).structure.internal.breaks.push(event('BOS'));
  confirmed(ctx, 'reversal');
  ctx.confluence.reversalBreak.observedAt++;
  assert.equal(assess(ctx, 'reversal').state, 'noTrade');
});

test('Range Trading: rifiuto al bordo e target al lato opposto', () => {
  const ctx = snapshot();
  ctx.direction = 'range';
  ctx.confluence.range = true;
  ctx.frames.H1.context.regime = 'range';
  ctx.frames.H1.context.structure.external.low.price = 99.5;
  trigger(ctx).patterns.push(event('rejection'));
  const setup = confirmed(ctx, 'range');
  assert.equal(setup.risk.stop, 99);
  assert.equal(setup.risk.target, 115);
  ctx.frames.M5.data.lastPrice = 107;
  assert.equal(assess(ctx, 'range').state, 'noTrade');
});

test('Compression Breakout: la compressione deve precedere espansione e rottura', () => {
  const ctx = snapshot();
  trigger(ctx).regime = 'expansion';
  trigger(ctx).volatility.expansion = true;
  trigger(ctx).patterns.push(event('breakout'));
  assert.equal(assess(ctx, 'compression-breakout').state, 'noTrade');
  trigger(ctx).previousVolatility.compression = true;
  const setup = confirmed(ctx, 'compression-breakout');
  assert.equal(setup.contributions.find(item => item.label === 'Volatilità').points, 0);
  const strict = assess(ctx, 'compression-breakout', { settings: { minimumScore: 90 } });
  const trace = strict.strategies.find(row => row.id === 'compression-breakout');
  assert.equal(trace.score, 85);
  assert.equal(trace.block, 'score');
  assert.equal(trace.trigger, true);
  assert.notEqual(strict.state, 'confirmed');
});

test('conflitto reale tra breakout e range in direzioni opposte: NO TRADE', () => {
  const ctx = snapshot();
  ctx.direction = 'range';
  ctx.confluence.range = true;
  ctx.frames.H1.context.regime = 'range';
  ctx.frames.H1.context.structure.external.high.price = 100.5;
  trigger(ctx).patterns.push(event('rejection', 'down'), event('breakout', 'up'));
  confirmed(ctx, 'breakout');
  assert.equal(confirmed(ctx, 'range').direction, -1);
  assert.match(assess(ctx).reason, /direzioni opposte/);
});

test('confluenza non somma score tra strategie e risolve i pari in modo deterministico', () => {
  const ctx = snapshot();
  trigger(ctx).patterns.push(event('breakout'));
  trigger(ctx).structure.internal.breaks.push(event('BOS'));
  assert.equal(assess(ctx).setup.strategyId, 'breakout');
  assert.equal(assess(ctx).setup.score, 85);
  assert.equal(assess(ctx, 'trend', { settings: { minimumScore: 90 } }).state, 'forming');
  ctx.confluence.majorConflict = true;
  assert.match(assess(ctx).reason, /Conflitto/);
});

test('dati insufficienti, eventi futuri, invalidazione formazione e posizione già aperta', () => {
  const ctx = snapshot();
  trigger(ctx).structure.internal.breaks.push(event('BOS', 'up', { observedAt: observedAt + 1 }));
  const forming = assess(ctx, 'trend');
  assert.equal(forming.state, 'forming');
  const later = structuredClone(ctx);
  later.observedAt += step;
  later.frames.M5.data.lastCloseAt += step;
  later.frames.M5.data.lastPrice = 96;
  assert.equal(assess(later, 'trend', { at: later.observedAt, previous: forming }).state, 'invalidated');
  assert.equal(assess(later, 'trend').state, 'noTrade');
  ctx.confluence.missing.push('H1');
  assert.equal(assess(ctx).state, 'noTrade');
  assert.equal(assess(ctx, null, { position: { entry: { price: 100 } } }).state, 'open');
});

test('rischio: il primo ostacolo impedisce di scegliere un target più lontano e il gap può annullare il fill', () => {
  const settings = riskSettings();
  assert.equal(structuralRisk({ direction: 1, reference: 100, anchor: 98, targets: [101, 120], atr: 2, settings }), null);
  const eligible = structuralRisk({ direction: -1, reference: 100, anchor: 102, targets: [90], atr: 2, settings });
  assert.deepEqual([eligible.stop, eligible.target, eligible.rr], [102.5, 90, 4]);
  const position = { direction: -1, risk: eligible, atr: 2 };
  fillEntry(position, fakeBar(2, { o: 91 }));
  assert.equal(position.status, 'cancelled');
  assert.throws(() => riskSettings({ trailingATR: -1 }));
});

test('uscita strutturale, cambio scenario su due chiusure e trailing causale', () => {
  const risk = () => ({ anchor: 98, stop: 97, target: 120, trailingATR: 1, minimumRR: 1.5 });
  const position = () => ({ direction: 1, frame: 'M5', atr: 2, risk: risk(), stop: 97, target: 120 });
  const p = position(), first = fakeBar(2, { h: 108, l: 100, c: 107 });
  assert.equal(protectiveExit(p, first), null);
  updateRiskAtClose(p, first, first.end + GRACE, null, { timely: true, reliable: true });
  assert.equal(p.risk.pendingTrail.price, 105);
  assert.equal(protectiveExit(p, fakeBar(3, { o: 103 })), null);
  assert.equal(p.stop, 97);
  assert.equal(protectiveExit(p, fakeBar(4, { o: 103 })).reason, 'STOP_GAP');
  assert.equal(p.stop, 105);
  const q = position();
  const invalid = fakeBar(2, { c: 97.9, l: 97.5 });
  assert.equal(protectiveExit(q, invalid), null);
  updateRiskAtClose(q, invalid, invalid.end + GRACE, null, { timely: true, reliable: true });
  assert.equal(q.exitIntent.reason, 'INVALIDAZIONE_STRUTTURALE');
  assert.equal(protectiveExit(q, fakeBar(3)), null);
  assert.equal(protectiveExit(q, fakeBar(4)).reason, 'INVALIDAZIONE_STRUTTURALE');
  const r = position();
  for (const i of [2, 3]) {
    const bar = fakeBar(i), ctx = snapshot();
    ctx.frames.M5.data.lastCloseAt = bar.end;
    ctx.scenario.type = 'bearishContinuation';
    updateRiskAtClose(r, bar, bar.end + GRACE, ctx, { timely: true, reliable: true });
    if (i === 2) assert.equal(r.exitIntent, undefined);
  }
  assert.equal(r.exitIntent.reason, 'CAMBIO_SCENARIO');
});

test('macchina condivisa persistente: apre un solo setup, lo ripristina e chiude dopo riavvio', () => {
  let state = initialState();
  configure(state, { enabled: true }, begin - MINUTE);
  const ctx = snapshot();
  trigger(ctx).structure.internal.breaks.push(event('BOS'));
  const choice = assess(ctx, 'trend');
  const process = (bars, opts = {}) => processBatch(state, { instrument: fx, frame: 'M5', bars,
    observedAt: bars.at(-1).end + GRACE, ...opts });
  process([fakeBar(0)]);
  process([fakeBar(1)], { entryDecision: () => choice });
  assert.equal(state.positions[fx.id].setup.strategyId, 'trend');
  assert.equal(state.signals[0].strategyName, 'Trend Following');
  state = JSON.parse(JSON.stringify(state));
  process([fakeBar(2), fakeBar(3)], { entryDecision: () => choice });
  assert.equal(state.positions[fx.id].entry.price, 100);
  process([fakeBar(4, { h: 116 })]);
  assert.equal(state.operations[0].exit.reason, 'TARGET');
  assert.deepEqual(state.signals.map(event => event.type), ['BUY', 'CLOSE']);
});
