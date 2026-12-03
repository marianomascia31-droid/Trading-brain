import test from 'node:test';
import assert from 'node:assert/strict';
import { ema, rsi, atr } from '../src/indicators.js';
import { baseline } from '../src/strategy.js';
import { GRACE, MINUTE, frames, instrumentFor, normalizeBars, parseTimestamp, seriesKey } from '../src/market.js';
import { configure, initialState, processBatch } from '../src/engine.js';
import { protectiveExit } from '../src/positions.js';
import { createFeed, createTwelveDataAdapter } from '../src/feed.js';

const instrument = instrumentFor('EUR/USD');
const minute = MINUTE, step = frames.M5.ms;
const start = Date.parse('2026-12-01T10:00:00Z');
const bar = (i, overrides = {}) => ({
  t: start + i * step, end: start + (i + 1) * step, o: 100, h: 101, l: 99, c: 100, ...overrides
});
const signalStrategy = {
  version: 'test-fixture', evaluate(input) {
    return { atr: 2, buy: { direction: 1, score: input.at(-1).c === 97 ? 20 : 80, contributions: [] },
      sell: { direction: -1, score: input.at(-1).c === 97 ? 80 : 20, contributions: [] } };
  }
};
function batch(state, bars, options = {}) {
  const observedAt = options.observedAt ?? bars.at(-1).end + GRACE;
  return processBatch(state, { instrument, frame: 'M5', bars, observedAt, strategy: signalStrategy, ...options });
}
function armed() {
  const state = initialState();
  configure(state, { enabled: true }, start - 1);
  batch(state, [bar(0)]);
  return state;
}
function withSignal() {
  const state = armed();
  batch(state, [bar(0), bar(1)]);
  return state;
}
function withOpen() {
  const state = withSignal();
  batch(state, [bar(2), bar(3)]);
  return state;
}
const raw = (datetime, values = {}) => ({ datetime, open: '10', high: '11', low: '9', close: '10', ...values });

test('EMA standard, RSI Wilder con warm-up e caso piatto, ATR con gap', () => {
  assert.deepEqual(ema([1, 3, 5], 3), [1, 2, 3.5]);
  assert.deepEqual(rsi([1, 2], 2), [null, null]);
  assert.deepEqual(rsi([1, 2, 3, 2], 2), [null, null, 100, 50]);
  assert.deepEqual(rsi([1, 1, 1], 2), [null, null, 50]);
  assert.deepEqual(atr([bar(0), bar(1, { h: 109, l: 105, c: 107 }), bar(2, { h: 109, l: 107, c: 108 })], 2),
    [null, 5.5, 3.75]);
});
test('baseline rifiuta serie corte e piatte e conserva pesi e regole', () => {
  assert.equal(baseline.evaluate([bar(0)]), null);
  const flat = Array.from({ length: 64 }, (_, i) => bar(i, { h: 100, l: 100 }));
  assert.equal(baseline.evaluate(flat), null);
  const rising = Array.from({ length: 80 }, (_, i) => bar(i, { o: 100 + i, c: 100 + i, h: 100.1 + i, l: 99.9 + i }));
  const result = baseline.evaluate(rising);
  assert.deepEqual(result.buy.contributions.map(item => item.points), [25, 0, 0, 20, 10]);
  assert.equal(result.buy.score, 55);
  assert.deepEqual(result.sell.contributions.map(item => item.weight), [25, 25, 20, 20, 10]);
});
test('UTC, DST, D1 e sessione ETF con fine anticipata', () => {
  const spy = instrumentFor('SPY');
  const now = Date.parse('2026-12-01T00:00Z');
  assert.equal(parseTimestamp('2026-07-07 13:30:00'), Date.parse('2026-07-07T13:30Z'));
  assert.throws(() => parseTimestamp('2026-02-30 00:00:00'));
  const [summer, winter] = normalizeBars([raw('2026-07-07'), raw('2026-11-27')], spy, 'D1', now);
  assert.equal(summer.t, Date.parse('2026-07-07T13:30Z'));
  assert.equal(summer.end, Date.parse('2026-07-07T20:00Z'));
  assert.equal(winter.t, Date.parse('2026-11-27T14:30Z'));
  assert.equal(winter.end, Date.parse('2026-11-27T18:00Z'));
});
test('OHLC rigoroso, duplicati esatti, conflitti, ordinamento e griglia', () => {
  const first = raw('2026-12-01 10:00:00'), second = raw('2026-12-01 10:05:00');
  const normal = values => normalizeBars(values, instrument, 'M5', start + 2 * step);
  assert.deepEqual(normal([second, first, first]).map(item => item.t), [start, start + step]);
  assert.throws(() => normal([first, { ...first, close: '10.5' }]), /conflitto/);
  assert.throws(() => normal([{ ...first, close: '20' }]), /OHLC/);
  assert.throws(() => normal([{ ...first, open: null }]), /OHLC/);
  assert.throws(() => normal([raw('2026-12-01 10:03:00')]), /griglia/);
});
test('candela finale valutata anche senza candela aperta, ma solo dopo la grace', () => {
  const state = armed();
  batch(state, [bar(1)], { observedAt: bar(1).end + GRACE - 1 });
  assert.equal(state.signals.length, 0);
  batch(state, [bar(1)]);
  assert.equal(state.signals[0].type, 'BUY');
  assert.equal(state.signals[0].observedAt, bar(1).end + GRACE);
});
test('bootstrap, doppia richiesta, serializzazione e revisioni preservano i segnali', () => {
  let state = withSignal();
  state = JSON.parse(JSON.stringify(state));
  batch(state, [bar(0), bar(1)]);
  batch(state, [bar(1, { c: 100.5 })], { observedAt: bar(1).end + GRACE + 1 });
  assert.equal(state.signals.length, 1);
  assert.equal(state.signals[0].reference, 100);
  assert.match(state.series[seriesKey(instrument.id, 'M5')].info.message, /Revisioni/);
});
test('la soglia cambia solo dopo la sua attivazione; lo storico resta immutato', () => {
  const state = armed();
  configure(state, { threshold: 90 }, bar(1).end - 1);
  batch(state, [bar(1)]);
  assert.equal(state.signals.length, 0);
  configure(state, { threshold: 70 }, bar(2).end + 1);
  batch(state, [bar(2)]);
  assert.equal(state.signals.length, 0);
  batch(state, [bar(3)]);
  assert.equal(state.signals[0].threshold, 70);
  configure(state, { threshold: 90 }, bar(4).t);
  assert.equal(state.signals[0].threshold, 70);
});
test('il batch passa alla strategia solo il prefisso confermato e non genera ingressi arretrati', () => {
  const state = armed(), inspected = [];
  const strategy = { ...signalStrategy, evaluate(bars) { inspected.push(bars.map(item => item.t)); return signalStrategy.evaluate(bars); } };
  batch(state, [bar(1), bar(2), bar(3)], { observedAt: bar(2).end + GRACE, strategy });
  assert.deepEqual(inspected, [[bar(0).t, bar(1).t, bar(2).t]]);
  assert.equal(state.signals[0].candleAt, bar(2).t);
});
test('ripresa e serie obsoleta non generano ingressi retroattivi', () => {
  const state = armed();
  assert.equal(batch(state, [bar(1)], { observedAt: bar(2).end + GRACE }).healthy, false);
  batch(state, [bar(2)], { entryAfter: bar(2).end + 1, observedAt: bar(2).end + GRACE + 1 });
  assert.equal(state.signals.length, 0);
  batch(state, [bar(3)]);
  assert.equal(state.signals[0].candleAt, bar(3).t);
});
test('lacune bloccano gli ingressi fino al recupero del segmento', () => {
  const state = armed();
  assert.match(batch(state, [bar(2)]).message, /Lacuna/);
  batch(state, [bar(1), bar(2)], { observedAt: bar(2).end + GRACE + 1 });
  assert.equal(state.signals[0].candleAt, bar(2).t);
});
test('esecuzione solo a un open successivo all’osservazione, posizione unica tra timeframe', () => {
  const state = withSignal();
  batch(state, [bar(2)]);
  assert.equal(state.positions[instrument.id].status, 'pending');
  batch(state, [bar(3, { o: 101 })]);
  assert.deepEqual(state.positions[instrument.id].entry, { price: 101, at: bar(3).t });
  const slow = i => ({ ...bar(i * 3), end: bar(i * 3).t + 3 * step });
  batch(state, [slow(0)], { frame: 'M15' });
  batch(state, [slow(1)], { frame: 'M15' });
  assert.equal(state.signals.length, 1);
  assert.equal(state.positions[instrument.id].frame, 'M5');
});
test('OFF mantiene le posizioni aperte e permette CLOSE, anche dopo riavvio', () => {
  let state = withOpen();
  configure(state, { enabled: false }, bar(4).t);
  batch(state, [bar(4, { o: 94, l: 93 })], { allowEntries: false });
  assert.equal(state.operations[0].exit.reason, 'STOP_GAP');
  assert.equal(state.operations[0].exit.price, 94);
  assert.equal(state.signals[1].type, 'CLOSE');
  state = JSON.parse(JSON.stringify(state));
  batch(state, [bar(4, { o: 94, l: 93 }), bar(5)]);
  assert.equal(state.positions[instrument.id], undefined);
  assert.equal(state.signals.length, 2);
});
test('OFF annulla esplicitamente gli ingressi teorici in attesa', () => {
  const state = withSignal();
  configure(state, { enabled: false }, bar(3).t);
  batch(state, [bar(2), bar(3)]);
  assert.equal(state.operations[0].status, 'cancelled');
  assert.equal(state.positions[instrument.id], undefined);
});
test('gap e ambiguità long/short; uno score opposto non usa il close come fill', () => {
  const long = { direction: 1, stop: 97, target: 106 };
  const short = { direction: -1, stop: 103, target: 94 };
  assert.equal(protectiveExit(long, bar(4, { h: 108, l: 96 })).reason, 'STOP_AMBIGUO');
  assert.equal(protectiveExit(short, bar(4, { h: 104, l: 93 })).price, 103);
  assert.equal(protectiveExit(short, bar(4, { o: 108 })).reason, 'STOP_GAP');
  assert.equal(protectiveExit(short, bar(4, { o: 90 })).price, 94);
  const state = withOpen();
  batch(state, [bar(4, { c: 97, l: 97.1 })]);
  assert.equal(state.signals.length, 1);
  batch(state, [bar(5), bar(6, { o: 101 })]);
  assert.equal(state.operations[0].exit.reason, 'SCORE_OPPOSTO');
  assert.equal(state.operations[0].exit.price, 101);
});
test('risposte più vecchie non sovrascrivono lo stato di una richiesta recente', () => {
  const state = withSignal();
  batch(state, [bar(1, { c: 100.5 })], { requestedAt: bar(1).end, observedAt: bar(4).end });
  assert.equal(state.series[seriesKey(instrument.id, 'M5')].history.at(-1).c, 100);
  assert.equal(state.signals.length, 1);
});
test('feed Twelve Data richiede UTC e rifiuta identità errata o errori senza propagare il payload', async () => {
  const signal = new AbortController().signal;
  const adapter = createTwelveDataAdapter(() => 'test-only', async url => {
    assert.equal(new URL(url).searchParams.get('timezone'), 'UTC');
    return { ok: true, status: 200, json: async () => ({ meta: { symbol: 'WRONG', interval: '5min' }, values: [raw('2026-12-01 10:00:00')] }) };
  });
  await assert.rejects(adapter.read({ instrument, frame: 'M5', limit: 12, now: () => start, signal }), /inattesa/);
});
test('richieste singole per serie e annullamento logico delle risposte di credenziali precedenti', async () => {
  const pending = [];
  const feed = createFeed({ read(args) { return new Promise(resolve => pending.push({ ...args, resolve })); } }, () => start);
  const first = feed.read(instrument, 'M5');
  assert.equal(first, feed.read(instrument, 'M5'));
  await Promise.resolve();
  feed.invalidate();
  assert.equal(pending[0].signal.aborted, true);
  const second = feed.read(instrument, 'M5');
  await Promise.resolve();
  pending[0].resolve([bar(0)]);
  pending[1].resolve([bar(1)]);
  assert.equal(await first, null);
  assert.deepEqual((await second).bars, [bar(1)]);
});
test('il feed amplia la finestra e pagina se il primo segmento non raggiunge l’ancora', async () => {
  const requests = [];
  const feed = createFeed({ read(args) {
    requests.push(args);
    return args.before ? [bar(1), bar(2)] : [bar(3), bar(4)];
  } }, () => bar(4).end);
  assert.deepEqual((await feed.read(instrument, 'M5', bar(0))).bars.map(item => item.t), [1, 2, 3, 4].map(i => bar(i).t));
  assert.equal(requests[0].limit, 15);
  assert.equal(requests[1].before, bar(3).t);
});
test('una risposta dopo la grace non finalizza una barra richiesta prima della grace', () => {
  const state = armed();
  batch(state, [bar(1)], { requestedAt: bar(1).end + GRACE - 1, observedAt: bar(1).end + GRACE + 1 });
  assert.equal(state.signals.length, 0);
  assert.equal(state.series[seriesKey(instrument.id, 'M5')].cursor, bar(0).t);
  batch(state, [bar(1)], { observedAt: bar(1).end + GRACE + 2 });
  assert.equal(state.signals[0].candleAt, bar(1).t);
});

test('la pausa di mercato ETF a cavallo del fine settimana non è una lacuna', () => {
  const spy = instrumentFor('SPY');
  const end = Date.parse('2026-12-07T14:37Z');
  const [friday, monday] = normalizeBars([
    raw('2026-12-04 20:55:00'), raw('2026-12-07 14:30:00')
  ], spy, 'M5', end);
  const state = initialState();
  processBatch(state, { instrument: spy, frame: 'M5', bars: [friday], observedAt: friday.end + GRACE });
  processBatch(state, { instrument: spy, frame: 'M5', bars: [friday, monday], observedAt: end });
  assert.equal(state.series[seriesKey(spy.id, 'M5')].cursor, monday.t);
});
