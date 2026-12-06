import test from 'node:test';
import assert from 'node:assert/strict';
import { createInstitutionalContext, observeInstitutional } from '../src/institutional/price-action.js';
import { SETUPS, createSetupBook, advanceSetups } from '../src/institutional/setups.js';
import { createFusion, evaluateFusion, mergeFusion } from '../src/institutional/decision.js';
import { riskAdjustment } from '../src/institutional/adaptive-risk.js';
import { prepareProfit, profitBar, partialLots, breakEvenPrice, queueReduction } from '../src/institutional/profit.js';
import { capitalSettings, createCapitalBook, allocateCapital, sizeCapitalPosition, valueCapitalTrade, settleCapitalPartial, settleCapital } from '../src/capital/engine.js';
import { initialState, processBatch } from '../src/engine.js';
import { paperCapitalHooks } from '../src/capital/paper.js';
import { protectiveExit } from '../src/positions.js';
import { calendarAdapter, importCalendar, importedCalendarAt, macroAssessment, macroSnapshot, compareReturns, reactionStudy, cTraderReadAdapter } from '../src/institutional/inputs.js';
import { modelFeatures, modelResult } from '../src/institutional/model-contract.js';
import { createSimulation, runComparison } from '../src/simulation/replay.js';
import { instrumentFor, GRACE, MINUTE } from '../src/market.js';

const step = 5 * MINUTE;
const start = Date.parse('2026-03-10T09:00Z');
const XAU = instrumentFor('XAU/USD');
const closeAt = index => start + (index + 1) * step;
const bar = (index, o, h, l, c) => ({ t: closeAt(index) - step, end: closeAt(index), o, h, l, c });
const candle = (index, close) => bar(index, close, close + .4, close - .4, close);
const feature = (index, row, fields = {}) => ({ index, bar: row, observedAt: row.end + GRACE, emitted: [],
  atr: 1, side: Math.sign(row.c - row.o), ...fields });

test('Institutional Price Action riguarda soltanto candele confermate, FVG, mitigazione e revisioni preservano il prefisso', () => {
  const values = createInstitutionalContext();
  for (let i = 0; i < 16; i++) observeInstitutional(values, candle(i, 100), closeAt(i) + GRACE);
  const a = bar(16, 103, 105, 102, 104);
  assert.equal(observeInstitutional(values, { ...a, availableAt: a.end + GRACE }, a.end), null);
  const observed = observeInstitutional(values, a, a.end + GRACE);
  assert.equal(observed.emitted.find(item => item.type === 'FVG').low, 100.4);
  const id = observed.emitted.find(item => item.type === 'FVG').id;
  const snapshot = structuredClone(values);
  const touch = bar(17, 103, 104, 101, 103);
  const touched = observeInstitutional(values, touch, touch.end + GRACE);
  assert.ok(touched.emitted.some(item => item.type === 'mitigation' && item.zone.id === id));
  const invalid = bar(18, 103, 104, 99, 99);
  observeInstitutional(values, invalid, invalid.end + GRACE);
  assert.equal(values.zones.find(item => item.id === id).status, 'invalidated');
  assert.equal(snapshot.zones.find(item => item.id === id).status, 'active');
  assert.equal(observeInstitutional(values, a, invalid.end + 2 * GRACE), null);
});

test('liquidità di sessione osservabile, una ripetizione del livello non emette un secondo sweep', () => {
  const model = createInstitutionalContext();
  const level = { id: 'London-high', price: 105, side: 1, observedAt: start };
  const event = bar(0, 104, 106, 103, 104);
  assert.ok(observeInstitutional(model, event, event.end, { sessionLevels: [level] }).emitted.some(item => item.type === 'liquidity-sweep'));
  assert.ok(!observeInstitutional(model, { ...event, t: event.t + step, end: event.end + step }, event.end + step,
    { sessionLevels: [level] }).emitted.some(item => item.type === 'liquidity-sweep'));
});

const seeds = {
  sweep: { emitted: [{ type: 'liquidity-sweep', side: 1, extreme: 95 }] },
  imbalance: { emitted: [{ type: 'mitigation', zone: { id: 'gap', type: 'FVG', low: 96, high: 102, side: 1 } }] },
  block: { emitted: [{ type: 'mitigation', zone: { id: 'block', type: 'OB', low: 96, high: 102, side: 1 } }] },
  premium: { equilibrium: 106, dealingRange: { high: 116, low: 95 } },
  accumulation: { compression: true },
  displacement: { displacement: true, emitted: [{ type: 'BOS', side: 1 }] }
};
for (const [key, attrs] of Object.entries(seeds)) {
  test(SETUPS[key].name + ' richiede il trigger di una barra successiva e riparte dallo stato persistito', () => {
    const book = createSetupBook(), first = bar(5, 100, 103, 99, 102);
    const history = [...[0, 1, 2, 3, 4].map(i => candle(i, 100)), first];
    assert.deepEqual(advanceSetups(book, feature(6, first, attrs), history), []);
    assert.ok(book.pending[key]);
    const resumed = structuredClone(book), trigger = bar(6, 102, 108, 101, 107);
    const event = feature(7, trigger, { expansion: true });
    const output = advanceSetups(resumed, event, [...history, trigger]);
    assert.ok(output.some(row => row.key === key && row.state === 'confirmed' && row.side === 1));
    assert.deepEqual(advanceSetups(resumed, event, [...history, trigger]), []);
  });
}

test('invalidazione e scadenza precedono la conferma, il mancato setup ha uno stato esplicito', () => {
  const book = createSetupBook(), initial = bar(0, 100, 102, 96, 101);
  advanceSetups(book, feature(1, initial, seeds.imbalance), [initial], { ttl: { imbalance: 1 } });
  const below = bar(1, 100, 102, 94, 95);
  assert.equal(advanceSetups(structuredClone(book), feature(2, below), [initial, below])[0].state, 'invalidated');
  const late = bar(3, 104, 105, 103, 104);
  assert.equal(advanceSetups(structuredClone(book), feature(4, late), [initial, late])[0].state, 'expired');
});

const settings = capitalSettings({ initial: 1_000, mode: 'lots', fixedLots: 1, brokers: { [XAU.id]: {
  leverage: 20, contractSize: 1, minLot: .1, lotStep: .1, tickSize: .01, quoteToEur: .9, spreadTicks: 2,
  slippageTicks: 1, commissionPerLot: .1, overnightBps: 0
} } });

test('decisione a quattro livelli, incompatibilità, conflitti, macro osservativa e controllo capitale', () => {
  const tick = bar(2, 100, 101, 99, 100), at = tick.end + GRACE;
  const state = createFusion();
  state.analysis.latest = { ...feature(3, tick), sessionLevels: [] };
  state.confirmed = [{ state: 'confirmed', key: 'sweep', side: 1, anchor: 97, confirmedAt: tick.end }];
  const context = { regime: 'up', momentum: { direction: 'up', weakening: false }, volatility: { abnormal: true } };
  const snapshot = { observedAt: at, instrument: XAU.id, roles: { structure: 'H1', setup: 'M15', trigger: 'M5' }, direction: 'up',
    confluence: { missing: [], majorConflict: false }, profile: 'scalping',
    frames: { H1: { context }, M5: { context, data: { status: 'ready', lastCloseAt: tick.end } } }, levels: [{ price: 108 }] };
  const options = { at, settings: { minimumScore: 80 }, spreadTicks: 2, tickSize: .01,
    adaptive: { enabled: true, abnormal: .7 }, account: { enabled: true, settings, book: createCapitalBook(1000) } };
  const result = evaluateFusion(state, snapshot, options);
  assert.equal(result.state, 'confirmed');
  assert.equal(result.setup.riskFactor, .7);
  assert.deepEqual(result.stages.map(row => row.level), [1, 2, 3, 4]);
  assert.equal(result.setup.score, 100);
  const alone = evaluateFusion(state, snapshot, { ...options, enabledSetups: ['sweep'] });
  assert.equal(alone.setup.setupId, 'sweep');
  assert.equal(evaluateFusion(state, snapshot, { ...options, enabledSetups: ['block'] }).state, 'noTrade');
  assert.match(evaluateFusion(state, snapshot, { ...options, enabledSetups: [] }).reason, /disattivati/);
  const adaptive = evaluateFusion(state, snapshot, { ...options, mode: 'adaptive', enabledSetups: ['sweep'] });
  assert.equal(adaptive.mode, 'adaptive');
  assert.equal(adaptive.state, 'confirmed');
  assert.equal(evaluateFusion(state, snapshot, { ...options, mode: 'macro' }).state, 'noTrade');
  assert.match(evaluateFusion(state, snapshot, { ...options, requireAccount: true, account: null }).reason, /capitale/);
  assert.match(evaluateFusion(state, snapshot, { ...options, adaptive: { enabled: true, maxSpreadTicks: 1 } }).reason, /Spread/);
  const conflict = mergeFusion({ state: 'confirmed', setup: { direction: -1, score: 100 }, strategies: [] }, result);
  assert.equal(conflict.state, 'noTrade');
});

function active(config = {}, overrides = {}) {
  const book = createCapitalBook(1000), position = {
    id: 'one', instrument: XAU.id, direction: 1, entry: { at: start, price: 100 }, stop: 95, target: 110, ...overrides
  };
  const { trade } = allocateCapital(book, position, start, settings);
  position.profit = prepareProfit(position, trade, { enabled: true, ...config });
  return { book, position };
}
function manage(book, position, candle, opts = {}) {
  const result = profitBar(position, book.open[position.id], candle, candle.end + GRACE,
    { exit: () => protectiveExit(position, candle), ...opts });
  for (const fill of result.fills) assert.ok(settleCapitalPartial(book, position.id, fill, candle));
  return result;
}
const approximately = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, a + ' vs ' + b);

test('TP1/TP2/TP3 ordinati sulla stessa candela, volume, margine e costi contabilizzati una volta', () => {
  const { book, position } = active({ targets: [.3, .7, 1], fractions: [.3, .3, .4] });
  const candle = bar(2, 101, 112, 99, 108);
  const result = manage(book, position, candle);
  assert.deepEqual(result.fills.map(item => item.label), ['TP1','TP2']);
  assert.deepEqual(result.fills.map(item => item.price), [103, 107]);
  assert.equal(book.open.one.lots, .4);
  assert.equal(settleCapitalPartial(book, 'one', result.fills[0], candle), null);
  const realized = 1000 + book.open.one.partials.reduce((sum, item) => sum + item.net, 0);
  approximately(book.balance, realized);
  assert.equal(result.exit.reason, 'TARGET');
  position.exit = result.exit;
  const closed = settleCapital(book, position, candle, candle.end + GRACE);
  assert.equal(closed.lots, 1);
  assert.equal(closed.partials.length, 2);
  approximately(book.balance, 1000 + closed.net);
  assert.equal(Object.keys(book.open).length, 0);
});

test('la candela ambigua dà priorità allo stop, gap sfavorevole e minimo lotto sono rispettati', () => {
  const { book, position } = active();
  const ambiguous = manage(book, position, bar(1, 100, 106, 93, 104));
  assert.equal(ambiguous.exit.reason, 'STOP');
  assert.deepEqual(ambiguous.fills, []);
  const gap = manage(book, position, bar(2, 93, 108, 90, 101));
  assert.equal(gap.exit.price, 93);
  assert.equal(gap.exit.reason, 'STOP_GAP');
  assert.equal(partialLots({ ...book.open.one, lots: .2 }, .09), 0);
  assert.equal(partialLots({ ...book.open.one, lots: .2 }, .1), .1);
});

test('breakeven con costi e trailing non applicati alla candela che li genera, riduzione valida al prossimo open', () => {
  const { book, position } = active({ trailingATR: 1, trailingStructure: true, reduceOnAbnormal: .2 });
  const first = bar(1, 102, 107, 100, 106);
  manage(book, position, first, { confirmedATR: 2, swing: 102, abnormal: true });
  assert.equal(position.stop, 95);
  assert.equal(position.profit.pendingStop.price, 104);
  assert.ok(valueCapitalTrade(book.open.one, breakEvenPrice(book.open.one, first.end), first.end).net >= -1e-8);
  assert.ok(!queueReduction(position.profit, .5, first.end + GRACE));
  const restored = structuredClone(position);
  const early = bar(2, 105, 107, 105, 106);
  assert.deepEqual(manage(book, restored, early).fills, []);
  assert.equal(restored.stop, 95);
  const after = bar(3, 106, 107, 104.5, 106);
  assert.equal(manage(book, restored, after).fills[0].label, 'Riduzione');
  assert.equal(restored.stop, 104);
});

test('rischio adattivo non aumenta mai il rischio e non somma riduzioni ridondanti', () => {
  assert.throws(() => riskAdjustment({ enabled: true, abnormal: 1.1 }));
  const rule = { enabled: true, abnormal: .8, drawdown: .4, countertrend: .7 };
  assert.deepEqual(riskAdjustment(rule, { abnormal: true, drawdown: .1, countertrend: true }).multiplier, .4);
  assert.ok(riskAdjustment({ ...rule, maxSpreadTicks: 5 }, {}).denied);
});

test('macro, intermarket e modelli escludono dati futuri o inammissibili', async () => {
  const at = start + step;
  const events = [{ id: 'a', name: 'Evento test', knownAt: start - step, scheduledAt: start, currency: 'USD', importance: 'high',
    releases: [{ at: start, actual: 2 }, { at: at + 1, actual: 3 }] }];
  assert.equal((await calendarAdapter().read({ asOf: at })).status, 'unavailable');
  assert.equal(macroSnapshot(events, at)[0].actual, 2);
  assert.equal(macroSnapshot(events, start - 1)[0].actual, null);
  assert.ok(macroAssessment({ status: 'ready', events: macroSnapshot(events, at) }, at).blocked);
  const rows = [100, 102, 101, 103, 99, 105].map((c, i) => candle(i, c));
  const paired = compareReturns(rows, rows.map(row => ({ ...row, availableAt: row.end + step })), rows.at(-1).end, { minimum: 3 });
  assert.equal(paired.samples, 4);
  approximately(paired.correlation, 1);
  assert.equal(reactionStudy(events[0], rows, at), null);
  const feature = modelFeatures({ instrument: XAU.id, frame: 'M5', observedAt: at, horizonBars: 4, inputs: {
    momentum: { value: 42, availableAt: at + 1 }, natr: { value: .4, availableAt: at }
  } });
  assert.equal(feature.features.momentum, null);
  assert.equal(feature.features.natr, .4);
  assert.equal(modelResult(feature, null).status, 'unavailable');
  assert.equal(cTraderReadAdapter().available, false);
});

test('Institutional Fusion riproducibile nel replay senza inventare dati guida e segnali', () => {
  const bars = Array.from({ length: 70 }, (_, i) => candle(i, 100 + Math.sin(i / 3)));
  const data = { instrument: XAU, source: 'Test sintetico', series: { M5: bars }, warnings: [] };
  const config = { frame: 'M5', start, end: bars.at(-1).end + GRACE, variant: 'institutional-fusion', variants: ['institutional-fusion'] };
  const replay = createSimulation(data, config);
  while (replay.step()) {}
  const report = replay.report();
  assert.equal(report.stats.count, 0);
  assert.equal(replay.view().marks.length, 0);
  assert.deepEqual(runComparison(data, config)[0], report);
});

test('il calendario locale richiede provenienza, scade fuori copertura e nasconde consenso e revisioni future', () => {
  const end = start + 10 * step;
  const raw = { source: 'Fixture macro', coverage: { from: start - step, to: end }, events: [{
    id: 'release', currency: 'USD', importance: 'high', scheduledAt: start, knownAt: start - 1, consensus: 2,
    consensusKnownAt: start + 1, releases: [{ at: start, actual: 3 }, { at: end, actual: 4 }]
  }] };
  const calendar = importCalendar(JSON.stringify(raw));
  assert.equal(importedCalendarAt(calendar, end + 1).status, 'unavailable');
  assert.equal(importedCalendarAt(calendar, start).events[0].consensus, null);
  assert.equal(importedCalendarAt(calendar, start).events[0].actual, 3);
  assert.equal(importedCalendarAt(calendar, end).events[0].revisions.length, 2);
  assert.throws(() => importCalendar(JSON.stringify({ ...raw, source: '' })), /Origine/);
});

test('spread al fill e riduzione del lotto rispettano il vincolo già validato al segnale', () => {
  const p = { id: 'quote', instrument: XAU.id, direction: 1, entry: { at: start, price: 100 }, stop: 95,
    setup: { riskFactor: .5, maxSpreadTicks: 7 } };
  assert.match(sizeCapitalPosition(p, settings, 1000, 1000, { spreadTicks: 8 }).reason, /Spread al fill/);
  assert.equal(sizeCapitalPosition(p, settings, 1000, 1000, { spreadTicks: 7 }).trade.lots, .5);
});

test('il core di paper trading contabilizza il parziale e il CLOSE residuo anche dopo il ripristino', () => {
  const activePosition = active();
  const root = initialState();
  root.paperCapital = { enabled: true, settings, book: activePosition.book };
  root.positions[XAU.id] = { ...activePosition.position, frame: 'M5', status: 'open', strategyVersion: 'core' };
  const partial = bar(0, 100, 106, 99, 104);
  processBatch(root, { instrument: XAU, frame: 'M5', bars: [partial], observedAt: partial.end + GRACE,
    ...paperCapitalHooks(root, XAU, 'M5') });
  assert.equal(root.positions[XAU.id].profit.fills.length, 1);
  assert.equal(root.paperCapital.book.open.one.lots, .5);
  assert.equal(root.signals.length, 0);
  const resumed = structuredClone(root);
  const exit = bar(1, 106, 112, 104, 110);
  processBatch(resumed, { instrument: XAU, frame: 'M5', bars: [exit], observedAt: exit.end + GRACE,
    ...paperCapitalHooks(resumed, XAU, 'M5') });
  assert.equal(resumed.signals[0].type, 'CLOSE');
  assert.equal(resumed.paperCapital.book.trades[0].partials.length, 1);
  approximately(resumed.paperCapital.book.balance - 1000, resumed.paperCapital.book.trades[0].net);
});

test('ogni setup può essere escluso indipendentemente e i candidati disattivati non sopravvivono al riavvio', () => {
  const first = bar(5, 100, 103, 99, 102);
  const history = [...[0, 1, 2, 3, 4].map(i => candle(i, 100)), first];
  for (const [id, seed] of Object.entries(seeds)) {
    const current = createSetupBook();
    advanceSetups(current, feature(6, first, seed), history, { enabled: [] });
    assert.equal(current.pending[id], undefined);
    const enabled = createSetupBook();
    advanceSetups(enabled, feature(6, first, seed), history, { enabled: [id] });
    assert.deepEqual(Object.keys(enabled.pending), [id]);
    const restored = structuredClone(enabled);
    const next = bar(6, 102, 108, 101, 107);
    assert.deepEqual(advanceSetups(restored, feature(7, next, { expansion: true }), [...history, next], { enabled: [] }), []);
    assert.deepEqual(restored.pending, {});
  }
  assert.throws(() => advanceSetups(createSetupBook(), feature(6, first), history, { enabled: ['sconosciuto'] }), RangeError);
});
