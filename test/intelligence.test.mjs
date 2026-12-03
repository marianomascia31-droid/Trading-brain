import test from 'node:test';
import assert from 'node:assert/strict';
import { GRACE, MINUTE, instrumentFor, seriesKey } from '../src/market.js';
import { initialState, processBatch } from '../src/engine.js';
import { baseline } from '../src/strategy.js';
import { createMarketIntelligence, marketContext, updateMarketIntelligence } from '../src/intelligence/context.js';
import { intelligenceSeries } from '../src/intelligence/integration.js';
import { directionalMovement, measureMomentum } from '../src/intelligence/momentum.js';
import { measureVolatility, percentileRank } from '../src/intelligence/volatility.js';
import { classifyRegime } from '../src/intelligence/regime.js';
import { measureLevels } from '../src/intelligence/levels.js';
import { inspectPriceAction } from '../src/intelligence/price-action.js';
import { measureSessions } from '../src/intelligence/sessions.js';

const fx = instrumentFor('EUR/USD'), spy = instrumentFor('SPY');
const start = Date.parse('2026-03-10T00:00Z'), step = 5 * MINUTE;
const at = value => Date.parse(value);
const bar = (i, c, width = 0.25) => ({ t: start + i * step, end: start + (i + 1) * step, o: c, h: c + width, l: c - width, c });
const barsOf = values => values.map((value, i) => bar(i, value));
function stream(bars, options) {
  const state = createMarketIntelligence(fx, 'M5', options);
  for (const bar of bars) updateMarketIntelligence(state, [bar], bar.end + GRACE);
  return state;
}
const custom = { sensitivity: { internal: 1, external: 2 } };
const shape = [10, 14, 11, 12, 16, 15, 11, 8, 7, 9];
const eventLists = ctx => Object.values(ctx.structure).flatMap(scale => [...scale.swings, ...scale.breaks]);

test('swing confermato con due orari distinti, span separati e configurazione validata', () => {
  const input = barsOf(shape), state = stream(input.slice(0, 2), custom);
  assert.equal(marketContext(state, { profile: 'custom' }).structure.internal.high, null);
  updateMarketIntelligence(state, [input[2]], input[2].end + 3 * GRACE);
  const structure = marketContext(state, { profile: 'custom' }).structure;
  assert.equal(structure.internal.high.pivotAt, input[1].t);
  assert.equal(structure.internal.high.candleAt, input[2].t);
  assert.equal(structure.internal.high.confirmedAt, input[2].end);
  assert.equal(structure.internal.high.observedAt, input[2].end + 3 * GRACE);
  assert.equal(structure.external.high, null);
  assert.throws(() => createMarketIntelligence(fx, 'M5', { sensitivity: { internal: 4, external: 3 } }));
});

test('HH/HL, LH/LL, laterale e piatto; BOS e CHoCH unici e causali', () => {
  const up = [10, 14, 11, 16, 13, 18, 15, 20, 17, 22];
  const context = values => marketContext(stream(barsOf(values), custom), { profile: 'custom' }).structure.internal;
  assert.deepEqual([context(up).high.classification, context(up).low.classification, context(up).direction], ['HH', 'HL', 'up']);
  const down = context(up.map(value => 40 - value));
  assert.deepEqual([down.high.classification, down.low.classification, down.direction], ['LH', 'LL', 'down']);
  assert.equal(context([10, 14, 10, 14, 10, 14, 10, 14]).direction, 'range');
  assert.equal(context(Array(20).fill(10)).direction, 'unknown');
  const moved = context(shape).breaks;
  assert.deepEqual(moved.map(item => [item.type, item.direction]), [['BOS', 'up'], ['CHoCH', 'down']]);
  assert.equal(new Set(moved.map(item => item.pivotId)).size, moved.length);
});

test('eventi invarianti dopo append, riavvio, duplicati e revisioni; niente snapshot retrodatato', () => {
  const input = barsOf([...shape, 15, 18, 12, 11, 8, 6, 12]);
  let state = stream(input.slice(0, 10), custom);
  const before = marketContext(state, { profile: 'custom' });
  const retained = new Map(eventLists(before).map(event => [event.id, event]));
  state = JSON.parse(JSON.stringify(state));
  updateMarketIntelligence(state, [{ ...input[4], h: 99 }], input[9].end + GRACE);
  for (const item of input.slice(10)) updateMarketIntelligence(state, [item], item.end + GRACE);
  const after = marketContext(state, { profile: 'custom' });
  for (const item of eventLists(after).filter(item => retained.has(item.id))) assert.deepEqual(item, retained.get(item.id));
  assert.ok([...retained.keys()].every(id => eventLists(after).some(item => item.id === id)));
  assert.throws(() => marketContext(state, { asOf: input[10].end }));
  assert.deepEqual(after, marketContext(stream(input, custom), { profile: 'custom' }));
});

test('candela provvisoria e ricezione futura sono escluse; una lacuna invalida il confronto tra segmenti', () => {
  const input = barsOf(shape), state = stream(input.slice(0, 4), custom);
  const future = input[6];
  updateMarketIntelligence(state, [{ ...input[4], provisional: true }, future], input[4].end + GRACE);
  assert.equal(state.cursor.t, input[3].t);
  updateMarketIntelligence(state, [future], future.end + GRACE);
  const result = marketContext(state, { profile: 'custom' });
  assert.equal(result.dataQuality.gapCount, 1);
  assert.equal(result.dataQuality.status, 'incomplete');
  assert.equal(result.structure.internal.high, null);
  assert.ok(result.structure.internal.swings.length > 0);
});

test('Wilder DMI/ADX, RSI, pendenze percentuali e ROC', () => {
  const up = barsOf(Array.from({ length: 60 }, (_, i) => 100 + i));
  const result = directionalMovement(up, 2);
  assert.equal(result[1], null);
  assert.deepEqual(result[2], { plusDI: 80, minusDI: 0, dx: 100, adx: null });
  assert.equal(result[3].adx, 100);
  const momentum = measureMomentum(up);
  assert.equal(momentum.rsi, 100);
  assert.equal(momentum.efficiency, 1);
  assert.ok(momentum.ema20Slope > 0 && momentum.ema50Slope > 0 && momentum.roc > 0);
  assert.equal(measureMomentum(up.slice(0, 3)).adx, null);
  const flat = measureMomentum(barsOf(Array(60).fill(100)));
  assert.equal(flat.adx, 0);
  assert.equal(flat.rsi, 50);
  assert.equal(flat.roc, 0);
  const deceleration = [...up, ...[158.8, 159.2, 158.8, 159.2, 158.8].map((value, i) => bar(i + 60, value))];
  assert.equal(measureMomentum(deceleration).weakening, true);
});

test('regimi rialzista, ribassista, laterale, compressione, espansione e fase indeterminata', () => {
  const series = prices => prices.map((price, i) => bar(i, price, price * 0.005));
  const up = Array.from({ length: 75 }, (_, i) => 100 * (1.01 ** i));
  const down = Array.from({ length: 75 }, (_, i) => 100 * (0.99 ** i));
  const sideways = Array.from({ length: 75 }, (_, i) => i % 2 ? 99 : 101);
  const classify = sample => classifyRegime(measureMomentum(sample), measureVolatility(sample));
  assert.equal(classify(series(up)).regime, 'up');
  assert.equal(classify(series(down)).regime, 'down');
  assert.equal(classify(series(sideways)).regime, 'range');
  assert.equal(classify(barsOf(Array(60).fill(10))).regime, 'range');
  assert.equal(classify(barsOf([100, 101])).regime, 'unknown');
  const wide = Array.from({ length: 75 }, (_, i) => bar(i, 100, 1));
  const squeeze = wide.map((item, i) => i < 50 ? item : bar(i, 100, 0.1));
  assert.equal(classify(squeeze).regime, 'compression');
  const shock = [...squeeze, bar(75, 100, 20)];
  assert.equal(classify(shock).regime, 'expansion');
  assert.equal(measureVolatility(shock).abnormal, true);
  assert.equal(percentileRank([1, 2, 2, 3], 2), 50);
  assert.equal(measureVolatility(wide).percentile, 50);
  assert.equal(measureVolatility(wide.slice(0, 30)).percentile, null);
});

test('livelli raggruppati per ATR senza repliche tra scale; test consecutivi come un singolo contatto', () => {
  const bars = barsOf([100, 100, 100, 103, 100, 104]);
  const swing = { side: 'low', price: 100, pivotAt: bars[0].t, confirmedAt: bars[0].end };
  const similar = { ...swing, pivotAt: bars[1].t, price: 100.15, confirmedAt: bars[1].end };
  const structure = { internal: { swings: [swing, similar] }, external: { swings: [swing] } };
  const result = measureLevels(bars, structure, { named: [] }, 1, 0.3);
  assert.equal(result.supports.length, 1);
  const level = result.supports[0];
  assert.equal(level.anchors, 2);
  assert.equal(level.tests, 2);
  assert.equal(level.price, 100.075);
  assert.equal(level.distanceATR, 104 - level.price);
  assert.equal(level.ageBars, 5);
  assert.ok(level.strength > 0 && level.strength <= 100);
  assert.equal(result.previousHigh, 103.25);
  assert.equal(result.previousLow, 99.75);
});

test('pattern su close, sweep e falso breakout successivo con collegamento all’evento originario', () => {
  const candle = (i, o, h, l, c) => ({ ...bar(i, c), o, h, l });
  const previous = candle(0, 10, 11, 7, 8);
  const impulse = candle(1, 8, 14, 8, 13);
  const patterns = inspectPriceAction(impulse, previous, { high: 12, low: 7 }, [], 3, impulse.end + GRACE);
  assert.deepEqual(patterns.map(item => item.type), ['impulse', 'engulfing', 'breakout']);
  const later = candle(2, 13, 13.5, 9, 11);
  const followup = inspectPriceAction(later, impulse, { high: 14, low: 7 }, [patterns.at(-1)], 3, later.end + GRACE);
  assert.deepEqual(followup.map(item => item.type), ['inside', 'falseBreakout']);
  assert.equal(followup.at(-1).breakoutId, patterns.at(-1).id);
  const sweep = candle(3, 10, 14, 9.8, 10.1);
  assert.deepEqual(inspectPriceAction(sweep, previous, { high: 12, low: 7 }, [], 3, sweep.end + GRACE)
    .map(item => item.type), ['rejection', 'sweep']);
});

function sessionBars(from, to, spanMinutes) {
  const span = spanMinutes * MINUTE;
  return Array.from({ length: (at(to) - at(from)) / span }, (_, i) => ({
    ...bar(i, 100 + i), t: at(from) + i * span, end: at(from) + (i + 1) * span
  }));
}
test('Londra e New York seguono DST indipendenti; Asia mantiene UTC e SPY usa solo la sua sessione', () => {
  const march = measureSessions([], fx, 'M5', at('2026-03-10T15:00Z'));
  const april = measureSessions([], fx, 'M5', at('2026-04-07T15:00Z'));
  const window = (result, id) => result.named.find(session => session.id === id).current[0];
  assert.equal(window(march, 'london').start, at('2026-03-10T08:00Z'));
  assert.equal(window(april, 'london').start, at('2026-04-07T07:00Z'));
  assert.equal(window(march, 'newYork').start, at('2026-03-10T12:00Z'));
  assert.equal(window(march, 'asia').start, at('2026-03-10T00:00Z'));
  const halfDay = sessionBars('2026-11-27T14:30Z', '2026-11-27T18:00Z', 30);
  const result = measureSessions(halfDay, spy, 'M15', at('2026-11-27T19:00Z'));
  assert.equal(result.currentTradingDay.complete, true);
  assert.equal(result.currentTradingDay.high, 106.25);
  assert.equal(result.previousTradingDay.start, at('2026-11-25T14:30Z'));
  assert.deepEqual(result.named.find(item => item.id === 'asia').current, []);
  assert.equal(window(result, 'newYork').end, at('2026-11-27T18:00Z'));
});

test('sessioni incomplete, copertura e candele che attraversano gli orari', () => {
  const bars = sessionBars('2026-03-10T07:00Z', '2026-03-10T15:00Z', 240);
  const result = measureSessions(bars, fx, 'H4', at('2026-03-10T19:00Z'));
  const london = result.named.find(item => item.id === 'london').current[0];
  assert.equal(london.borderBars, 1);
  assert.equal(london.status, 'partial');
  assert.equal(london.high, 101.25);
  const daily = measureSessions([], fx, 'D1', at('2026-03-10T15:00Z'));
  assert.equal(daily.named.find(item => item.id === 'london').current[0].status, 'unresolved');
});

test('integrazione V3.1 legge barre accettate, migra storico e non altera decisioni operative', () => {
  const a = initialState(), b = initialState();
  const candidates = barsOf(Array.from({ length: 80 }, (_, i) => 100 + i));
  const instrument = fx, frame = 'M5';
  const options = { instrument, frame, bars: candidates, observedAt: candidates.at(-1).end + GRACE, strategy: baseline };
  processBatch(a, options);
  const seeded = intelligenceSeries(a, instrument, frame);
  assert.equal(seeded.history.length, 80);
  assert.equal(seeded.observedAt, null);
  delete a.marketIntelligence;
  const collector = intelligenceSeries(b, instrument, frame);
  processBatch(b, { ...options, onConfirmed: (bars, observedAt) => updateMarketIntelligence(collector, bars, observedAt) });
  const { marketIntelligence, ...v31 } = b;
  assert.deepEqual(a, v31);
  assert.equal(marketIntelligence[seriesKey(instrument.id, frame)].observedAt, options.observedAt);
  assert.equal(marketContext(collector, { feed: { healthy: false } }).dataQuality.status, 'degraded');
});

test('snapshot M5 e M15 allineati per osservazione indipendente, come nel replay multi-timeframe', () => {
  const fine = createMarketIntelligence(fx, 'M5', custom);
  const coarse = createMarketIntelligence(fx, 'M15', custom);
  const input = barsOf(shape);
  const aggregate = Array.from({ length: 3 }, (_, i) => {
    const group = input.slice(i * 3, i * 3 + 3);
    return { t: group[0].t, end: group.at(-1).end, o: group[0].o,
      h: Math.max(...group.map(bar => bar.h)), l: Math.min(...group.map(bar => bar.l)), c: group.at(-1).c };
  });
  const asOf = input[6].end + GRACE;
  updateMarketIntelligence(fine, input, asOf);
  updateMarketIntelligence(coarse, aggregate, asOf);
  const m5 = marketContext(fine, { asOf }), m15 = marketContext(coarse, { asOf });
  assert.equal(m5.asOf, m15.asOf);
  assert.equal(m5.dataQuality.lastCloseAt, input[6].end);
  assert.equal(m15.dataQuality.lastCloseAt, aggregate[1].end);
  assert.equal(m15.dataQuality.confirmedBars, 2);
  assert.equal(m15.structure.internal.swings.length, 0);
});
