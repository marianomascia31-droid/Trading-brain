import test from 'node:test';
import assert from 'node:assert/strict';
import { GRACE, MINUTE, frames, instrumentFor, session } from '../src/market.js';
import { createFeed, createTwelveDataAdapter } from '../src/feed.js';
import { initialState, processBatch } from '../src/engine.js';
import { aggregateBars } from '../src/multi-timeframe/aggregation.js';
import { FRAME_ORDER, createMultiData, dataStatus, ingestNative, recordFeedFailure, refreshDue } from '../src/multi-timeframe/data.js';
import { analyzeFrames, multiTimeframeContext, resolveRoles } from '../src/multi-timeframe/analysis.js';
import { configureBudget, createBudget, createBudgetedAdapter, reserveRequest } from '../src/multi-timeframe/budget.js';
import { multiDataFor } from '../src/multi-timeframe/integration.js';

const fx = instrumentFor('EUR/USD'), spy = instrumentFor('SPY'), gold = instrumentFor('XAU/USD');
const minute = MINUTE, hour = 60 * minute, day = 24 * hour;
const t = value => Date.parse(value);
const start = t('2026-03-10T00:00Z');
const bar = (time, end, close = 100) => ({ t: time, end, o: close, h: close + 1, l: close - 1, c: close });
function grid(from, to, step) {
  const values = [];
  for (let time = from; time < to; time += step) {
    const end = Math.min(time + step, to);
    values.push({ ...bar(time, end, 100 + values.length / 16), availableAt: end + GRACE });
  }
  return values;
}
const observation = (bars, observedAt = bars.at(-1).end + GRACE, requestedAt = observedAt) => ({ bars, observedAt, requestedAt });

test('M5→M15 verifica copertura, disponibilità e OHLC', () => {
  const source = grid(start, start + 15 * minute, 5 * minute);
  const close = source.at(-1).end + GRACE;
  assert.deepEqual(aggregateBars(fx, 'M5', 'M15', source, close - 1), []);
  assert.deepEqual(aggregateBars(fx, 'M5', 'M15', [source[0], source[2]], close), []);
  assert.deepEqual(aggregateBars(fx, 'M5', 'M15', [source[0], { ...source[1], end: source[2].t - 1 }, source[2]], close), []);
  assert.deepEqual(aggregateBars(fx, 'M5', 'M15', [source[0], source[1], { ...source[2], provisional: true }], close), []);
  const [result] = aggregateBars(fx, 'M5', 'M15', source, close);
  assert.deepEqual([result.t, result.end, result.o, result.h, result.l, result.c, result.availableAt],
    [start, source.at(-1).end, source[0].o, source.at(-1).h, source[0].l, source.at(-1).c, close]);
});

test('calendari ETF, metallo e forex gestiscono DST, mezza seduta e pausa', () => {
  const halfDay = t('2026-11-27T00:00Z');
  const hours = session('etf', halfDay);
  assert.equal(hours.start, t('2026-11-27T14:30Z'));
  assert.equal(hours.end, t('2026-11-27T18:00Z'));
  const source = grid(hours.start, hours.end, hour);
  const [daily] = aggregateBars(spy, 'H1', 'D1', source, hours.end + GRACE);
  const [h4] = aggregateBars(spy, 'H1', 'H4', source, hours.end + GRACE);
  assert.deepEqual([h4.t, h4.end], [hours.start, hours.end]);
  assert.equal(daily.end, hours.end);
  assert.deepEqual(aggregateBars(spy, 'H1', 'D1', source.slice(1), hours.end + GRACE), []);
  const summer = session('etf', t('2026-07-07T00:00Z'));
  assert.equal(summer.start, t('2026-07-07T13:30Z'));
  const label = t('2026-03-10T00:00Z');
  const metal = session('metal', label), currency = session('fx', label);
  assert.equal(metal.start - currency.start, hour);
  assert.equal(metal.end, t('2026-03-10T21:00Z'));
  assert.equal(aggregateBars(gold, 'H1', 'D1', grid(metal.start, metal.end, hour), metal.end + GRACE)[0].t, metal.start);
  assert.equal(aggregateBars(fx, 'H1', 'D1', grid(currency.start, currency.end, hour), currency.end + GRACE)[0].t, currency.start);
});

test('sincronizzazione M5/M15/H1/H4/D1 allo stesso orario con esclusione del dato futuro', () => {
  const state = createMultiData(spy), asOf = t('2026-03-10T17:37Z');
  const hours = session('etf', t('2026-03-10T00:00Z'));
  const previous = session('etf', t('2026-03-09T00:00Z'));
  for (const frame of ['M5', 'M15', 'H1', 'H4']) {
    ingestNative(state, frame, observation(grid(hours.start, hours.end, frames[frame].ms), asOf));
  }
  ingestNative(state, 'D1', observation([bar(previous.start, previous.end), bar(hours.start, hours.end)], asOf));
  const result = multiTimeframeContext(state, asOf);
  assert.deepEqual(Object.keys(result.frames), FRAME_ORDER);
  assert.equal(result.frames.M5.data.lastCloseAt, t('2026-03-10T17:35Z'));
  assert.equal(result.frames.M15.data.lastCloseAt, t('2026-03-10T17:30Z'));
  assert.equal(result.frames.H1.data.lastCloseAt, t('2026-03-10T17:30Z'));
  assert.equal(result.frames.H4.data.lastCloseAt, t('2026-03-10T17:30Z'));
  assert.equal(result.frames.D1.data.lastCloseAt, previous.end);
  assert.ok(Object.values(result.frames).every(frame => !frame.context || frame.context.asOf === asOf));
  assert.equal(result.scenario.type, 'insufficient');
  assert.throws(() => multiTimeframeContext(state, asOf - 1), /storico/);
});

test('una risposta tardiva non finalizza una candela richiesta prima della grace', () => {
  const state = createMultiData(fx);
  const input = bar(start, start + frames.M5.ms);
  ingestNative(state, 'M5', observation([input], input.end + GRACE + 1, input.end + GRACE - 1));
  assert.equal(dataStatus(state, 'M5', state.asOf).lastCloseAt, null);
  ingestNative(state, 'M5', observation([input], input.end + GRACE + 2));
  assert.equal(dataStatus(state, 'M5', state.asOf).lastCloseAt, input.end);
});

test('servono tre confronti nativi; una divergenza non riscrive il contesto passato', () => {
  const state = createMultiData(fx);
  const source = grid(start, start + hour, 5 * minute);
  const derived = aggregateBars(fx, 'M5', 'M15', source, source.at(-1).availableAt);
  ingestNative(state, 'M5', observation(source));
  ingestNative(state, 'M15', observation(derived.slice(0, 2), state.asOf + minute));
  assert.equal(state.series.M15.intelligence.history.at(-1).source, 'native');
  assert.equal(state.series.M15.verified.M5.verifiedAt, null);
  ingestNative(state, 'M15', observation(derived.slice(0, 3), state.asOf + minute));
  assert.equal(state.series.M15.intelligence.history.at(-1).source, 'local');
  const frozen = structuredClone(state.series.M15.intelligence.history.at(-1));
  const conflicting = { ...derived[3], h: derived[3].h + 1 };
  ingestNative(state, 'M15', observation([conflicting], state.asOf + minute));
  assert.equal(state.series.M15.verified.M5.verifiedAt, null);
  assert.equal(dataStatus(state, 'M15', state.asOf).message, 'Divergenza tra aggregato e dato nativo');
  assert.deepEqual(state.series.M15.intelligence.history.at(-1), frozen);
});

test('mancanti, obsoleti, lacune e piano non disponibile sono distinti; recupero non riscrive il cursore', () => {
  const state = createMultiData(fx);
  assert.equal(dataStatus(state, 'M5', start).status, 'missing');
  const input = grid(start, start + 15 * minute, 5 * minute);
  ingestNative(state, 'M5', observation(input.slice(0, 1)));
  assert.equal(refreshDue(state, 'M5', state.asOf), false, 'histories still warming wait for another close');
  assert.equal(dataStatus(state, 'M5', start + 11 * minute).stale, true);
  ingestNative(state, 'M5', observation([input[2]]));
  assert.equal(dataStatus(state, 'M5', state.asOf).message, 'Lacuna nel feed');
  recordFeedFailure(state, 'D1', Object.assign(new Error('Piano Twelve Data'), { status: 403 }), state.asOf);
  assert.equal(dataStatus(state, 'D1', state.asOf).message, 'Piano Twelve Data');
  assert.equal(refreshDue(state, 'D1', state.asOf), false);
  ingestNative(state, 'M5', observation([input[1], input[2]], state.asOf + minute));
  assert.equal(state.series.M5.gap, false);
  assert.deepEqual(state.series.M5.intelligence.history.map(bar => bar.t), input.map(bar => bar.t));
});

function context(frame, direction, asOf, data = {}) {
  const structure = {
    internal: { direction, breaks: [] },
    external: { direction, breaks: [], low: { price: 90 }, high: { price: 110 } }
  };
  return {
    data: { status: 'ready', lastPrice: 100, lastCloseAt: asOf - minute, ...data },
    context: { timeframe: frame, asOf, structure, direction, dataQuality: { lastCloseAt: asOf - minute },
      levels: { supports: [], resistances: [] }, momentum: { direction }, volatility: {}, patterns: [] }
  };
}

test('ruoli configurabili e gerarchia: tre timeframe inferiori non battono la struttura guida', () => {
  const frame = Object.fromEntries(FRAME_ORDER.map(item => [item, context(item, 'up', start)]));
  frame.D1 = context('D1', 'down', start);
  const result = analyzeFrames(fx.id, start, frame);
  assert.equal(result.direction, 'up');
  assert.equal(result.scenario.type, 'conflict');
  assert.equal(result.confluence.directional, 'conflict');
  assert.equal(analyzeFrames(fx.id, start, frame, { profile: 'scalping' }).scenario.type, 'bullishContinuation');
  assert.equal(resolveRoles('scalping', { operating: null, setup: 'M15', trigger: 'M5' }).setup, 'M15');
  assert.throws(() => resolveRoles('intraday', { setup: 'H4' }), /distinti/);
  assert.throws(() => analyzeFrames(fx.id, start - 1, frame), /future/);
});

test('scenari di continuazione, pullback, inversione, breakout, compressione e laterale', () => {
  const analysis = direction => Object.fromEntries(FRAME_ORDER.map(frame => [frame, context(frame, direction, start)]));
  const run = (series, expected) => {
    const { scenario } = analyzeFrames(fx.id, start, series);
    assert.equal(scenario.type, expected);
    assert.ok(scenario.reasons.length && scenario.confirmation.length && scenario.invalidation.length);
    return scenario;
  };
  run(analysis('up'), 'bullishContinuation');
  run(analysis('down'), 'bearishContinuation');
  const bullish = analysis('up');
  bullish.M5 = context('M5', 'down', start);
  assert.equal(run(bullish, 'bullishPullback').invalidation[0].level, 90);
  const bearish = analysis('down');
  bearish.M5 = context('M5', 'up', start);
  run(bearish, 'bearishPullback');
  bullish.H4.context.structure.external.breaks.push({ type: 'CHoCH', direction: 'down', confirmedAt: start - minute, price: 90 });
  assert.equal(run(bullish, 'possibleReversal').invalidation[0].level, 90);
  const range = analysis('range');
  run(range, 'range');
  range.M15.context.volatility.compression = true;
  run(range, 'compression');
  range.M15.context.patterns.push({ type: 'breakout', direction: 'up', reference: 110 });
  assert.equal(run(range, 'breakout').invalidation[0].level, 110);
  range.D1.data.status = 'degraded';
  run(range, 'insufficient');
});

test('replay e riavvio riproducono lo stesso contesto con gli stessi batch osservati', () => {
  const source = grid(start, start + 5 * hour, 5 * minute);
  const chunks = [source.slice(0, 25), source.slice(25, 50), source.slice(50)];
  const replay = createMultiData(fx);
  let live = createMultiData(fx);
  for (const chunk of chunks) {
    const batch = observation(chunk);
    ingestNative(replay, 'M5', batch);
    ingestNative(live, 'M5', batch);
    live = JSON.parse(JSON.stringify(live));
    assert.deepEqual(multiTimeframeContext(live, batch.observedAt), multiTimeframeContext(replay, batch.observedAt));
    assert.equal(ingestNative(live, 'M5', batch), false);
  }
  assert.equal(live.series.M5.intelligence.history.length, 60);
  assert.equal(live.series.M5.intelligence.history[59].availableAt, source[59].end + GRACE);
});

test('budget persistito protegge riserva, finestra mobile, concorrenti e Retry-After', async () => {
  const budget = createBudget();
  configureBudget(budget, { perMinute: 3, perDay: 4, reserve: 1 });
  assert.equal(reserveRequest(budget, start), null);
  assert.equal(reserveRequest(budget, start + 1), null);
  assert.equal(reserveRequest(budget, start + 2), null);
  assert.match(reserveRequest(budget, start + 3, 'operational').reason, /minuto/);
  const restored = JSON.parse(JSON.stringify(budget));
  assert.match(reserveRequest(restored, start + minute).reason, /riserva/);
  assert.equal(reserveRequest(restored, start + minute, 'operational'), null);
  assert.match(reserveRequest(restored, start + 2 * minute, 'operational').reason, /esaurito/);
  assert.equal(reserveRequest(restored, start + day).retryAt, start + day + 1);
  assert.equal(reserveRequest(restored, start + day + 1), null);

  const root = { apiBudget: createBudget() };
  configureBudget(root.apiBudget, { perMinute: 1, perDay: 2, reserve: 0 });
  let calls = 0;
  const store = { update: async mutate => mutate(root) };
  const error = Object.assign(new Error('limite'), { status: 429, retryAfterMs: 8 * minute });
  let now = start;
  const adapter = createBudgetedAdapter({ async read() { calls++; throw error; } }, () => store, () => now);
  const request = { signal: new AbortController().signal };
  await Promise.allSettled([adapter.read(request), adapter.read(request)]);
  assert.equal(calls, 1);
  now += 2 * minute;
  await assert.rejects(adapter.read(request), /in pausa/);
  assert.equal(root.apiBudget.blockedUntil, start + 8 * minute);
});

test('anche le pagine di recupero consumano budget; Twelve Data interpreta Retry-After su errore HTTP', async () => {
  const root = { apiBudget: createBudget() };
  configureBudget(root.apiBudget, { perMinute: 1, perDay: 3, reserve: 0 });
  const store = { update: async change => change(root) };
  const sequence = grid(start, start + 30 * minute, 5 * minute);
  let calls = 0;
  const adapter = createBudgetedAdapter({ async read() { calls++; return sequence.slice(-2); } }, () => store, () => start);
  const feed = createFeed(adapter, () => start + hour);
  await assert.rejects(feed.read(fx, 'M5', sequence[0]), /minuto/);
  assert.equal(calls, 1);
  const twelve = createTwelveDataAdapter(() => 'fixture', async () => new Response('limit', {
    status: 429, headers: { 'Retry-After': '420' }
  }));
  await assert.rejects(twelve.read({ instrument: fx, frame: 'M5', limit: 1, now: () => start,
    signal: new AbortController().signal }), error => error.status === 429 && error.retryAfterMs === 420000);
});

test('migrazione dello storico V3.1/V3.2 e analisi fuori vista non toccano lo stato operativo', () => {
  const root = initialState(), bars = grid(start, start + hour, 5 * minute);
  processBatch(root, { instrument: fx, frame: 'M5', ...observation(bars) });
  const before = structuredClone(root);
  const state = multiDataFor(root, fx, bars.at(-1).end + GRACE);
  assert.equal(state.series.M5.native.length, bars.length);
  ingestNative(state, 'M15', observation([bar(start, start + 15 * minute)], state.asOf + minute));
  const { multiTimeframe, ...operational } = root;
  assert.deepEqual(operational, before);
  assert.deepEqual(multiTimeframe[fx.id], state);
});
