import test from 'node:test';
import assert from 'node:assert/strict';
import { acquireEuroHistory, euroRateAt, historicalEuroRates, withHistoricalEuroRates } from '../src/capital/broker-inputs.js';
import { collectHistoryFrame, memoryHistoryCache } from '../src/simulation/history-cache.js';
import { frames, GRACE } from '../src/market.js';

const day = frames.D1.ms, step = frames.M5.ms;
const start = Date.parse('2026-03-16T00:00Z');
const end = start + 5 * day, now = () => end + day;
const calendar = { zone: 'UTC', schedule: [{ from: 0, to: 604800 }], holidays: [] };
const instrument = { id: 'XAU/USD', brokerSource: 'ctrader', brokerAccount: 101, brokerCalendar: calendar };
const candle = (t, duration, c = 1.25) => ({ t, sourceAt: t, end: t + duration, o: c, h: c + 0.01, l: c - 0.01, c });
const fx = (bars, more = false) => ({ bars, more, calendar, pair: 'EURUSD', inverse: true });

test('cambio D1: consuma tutte le pagine e recupera solo il giorno in sessione mancante', async () => {
  const calls = [], progress = [];
  const rows = Array.from({ length: 5 }, (_, i) => candle(start + i * day, day, 1.25 + i / 100));
  const queue = { async read(request) {
    calls.push([request.from, request.before]);
    const gapRequest = request.from === start + 2 * day && request.before === start + 3 * day;
    const available = rows.filter((bar, i) => (i !== 2 || gapRequest) && bar.t >= request.from && bar.t < request.before);
    return fx(available.slice(-2), available.length > 2);
  } };
  const history = await acquireEuroHistory(queue, instrument, { from: start, end, now, notify: item => progress.push(item) });
  assert.equal(history.pair, 'EURUSD');
  assert.equal(history.rows.length, 4); // The last bar closes at the cutoff and its grace has yet to elapse.
  assert.deepEqual(calls, [[start, end], [start, start + 3 * day], [start + 2 * day, start + 3 * day]]);
  assert.ok(progress.some(item => item.phase === 'recovery'));
  assert.equal(progress.at(-1).phase, 'frame-complete');
  const fill = start + 3 * day + GRACE;
  assert.equal(euroRateAt(history, fill - 1).rate, 1 / 1.26);
  assert.equal(euroRateAt(history, fill).rate, 1 / 1.27);
});

test('cambio D1: diagnostica calendario assente, righe respinte e cursore bloccato', async () => {
  assert.throws(() => historicalEuroRates({ bars: [] }, end), /calendario della coppia assente/);
  assert.throws(() => historicalEuroRates({ ...fx([]), rejected: 2 }, end), /2 righe OHLC respinte/);
  const acquire = response => acquireEuroHistory({ read: async () => response }, instrument, { from: start, end, now });
  await assert.rejects(acquire(fx([], true)), /cursore non avanza/);
  await assert.rejects(acquire(fx([candle(end + day, day)], false)), /fuori dalla pagina/);
});

test('un giorno FX realmente mancante resta inservibile prima della successiva quotazione confermata', async () => {
  const rows = [candle(start, day), candle(start + 2 * day, day)];
  const history = await acquireEuroHistory({ read: async ({ from, before }) => fx(rows.filter(bar => bar.t >= from && bar.t < before)) },
    instrument, { from: start, end: start + 3 * day + GRACE, now });
  const trade = candle(start + 2 * day + GRACE, step);
  assert.throws(() => withHistoricalEuroRates({ series: { M5: [trade] } }, history, 'M5'), /Cambio storico D1.*recupero automatico/);
});

test('M5 recupera il buco interno anche se già esaminato in cache, poi riusa solo barre effettive', async () => {
  const cache = memoryHistoryCache(), calls = [], progress = [];
  const bars = Array.from({ length: 6 }, (_, index) => candle(start + index * step, step));
  const gap = bars[2].t, until = bars.at(-1).end + GRACE;
  const queue = { async read(request) {
    calls.push([request.from, request.before]);
    const rows = bars.filter(bar => bar.t >= request.from && bar.t < request.before &&
      (bar.t !== gap || request.from === gap));
    return { bars: rows, displayBars: rows };
  } };
  const options = { from: start, end: until, now, reuse: true, notify: event => progress.push(event.phase) };
  const result = await collectHistoryFrame(queue, cache, instrument, 'M5', options);
  assert.equal(result.acquisition.complete, true);
  assert.equal(result.bars.length, bars.length);
  assert.deepEqual(calls, [[start, until - GRACE], [gap, gap + step]]);
  assert.ok(progress.includes('recovery'));
  await collectHistoryFrame(queue, cache, instrument, 'M5', options);
  assert.equal(calls.length, 2);
});

test('M5 continua a scaricare quando il provider restituisce una pagina vuota e segnala il buco rimasto', async () => {
  const rows = [candle(start, step), candle(start + 2 * step, step)];
  const queue = { read: async ({ from, before }) => ({ bars: rows.filter(bar => bar.t >= from && bar.t < before) }) };
  const result = await collectHistoryFrame(queue, memoryHistoryCache(), instrument, 'M5',
    { from: start, end: start + 3 * step + GRACE, now, reuse: false });
  assert.equal(result.acquisition.complete, false);
  assert.match(result.acquisition.issue, /Copertura incompleta dopo il recupero/);
  assert.deepEqual(result.acquisition.missingRanges, [{ from: start + step, to: start + 2 * step }]);
  assert.equal(result.bars.length, 2);
});

test('la chiusura del weekend mantiene valido il cambio precedente senza richieste a mercato chiuso', async () => {
  const friday = Date.parse('2026-03-20T00:00Z'), monday = friday + 3 * day;
  const opens = { ...calendar, schedule: [{ from: 86400, to: 518400 }] };
  const rows = [candle(friday, day), candle(monday, day)];
  let requests = 0;
  const history = await acquireEuroHistory({ async read() {
    requests++;
    return { ...fx(rows), calendar: opens };
  } }, instrument, { from: friday, end: monday + day + GRACE, now: () => monday + 2 * day });
  assert.equal(requests, 1);
  assert.equal(euroRateAt(history, monday).at, friday + day + GRACE);
  assert.equal(euroRateAt(history, monday + day + GRACE).at, monday + day + GRACE);
});
