import test from 'node:test';
import assert from 'node:assert/strict';
import { acquireEuroHistory, euroRateAt, withHistoricalEuroRates } from '../src/capital/broker-inputs.js';
import { elapsedText } from '../src/simulation/panel.js';
import { frames, GRACE } from '../src/market.js';

const day = frames.D1.ms, start = Date.UTC(2026, 10, 23), end = start + 8 * day + GRACE;
const calendar = { zone: 'UTC', schedule: [{ from: 0, to: 604800 }], holidays: [] };
const instrument = { id: 'XAU/USD', brokerSource: 'ctrader', brokerAccount: 3, brokerCalendar: calendar };
const candle = (t, c = 1.25) => ({ t, sourceAt: t, end: t + day, o: c, h: c + .1, l: c - .1, c });
const bars = Array.from({ length: 10 }, (_, i) => candle(start + i * day, 1.2 + i / 100));
const answer = (rows, hasMore = false) => ({ bars: rows, hasMore, calendar, pair: 'EURUSD', inverse: true });
const inWindow = (rows, from, before) => rows.filter(bar => bar.t >= from && bar.t < before);

test('hasMore alla seconda pagina con cursore invariato, duplicati e ordine inverso: recupero esatto senza retry identici', async () => {
  for (const clippedAtGateway of [true, false]) {
    const calls = new Set(), events = [];
    const queue = { async read({ from, before }) {
      const key = from + '|' + before;
      assert.ok(!calls.has(key));
      calls.add(key);
      const rows = inWindow(bars, from, before);
      if (calls.size === 1) return answer(rows.slice(-3).reverse(), true);
      if (calls.size === 2) {
        const boundary = bars.find(item => item.t === before);
        assert.equal(before, start + 6 * day);
        return answer(clippedAtGateway ? [] : [boundary, boundary], true);
      }
      return answer(rows.reverse());
    } };
    const history = await acquireEuroHistory(queue, instrument, { from: start, end, now: () => end,
      notify: event => events.push(event) });
    assert.equal(history.rows.length, 8);
    assert.deepEqual(history.native.map(row => row.t), bars.slice(0, 9).map(row => row.t));
    assert.deepEqual(events.filter(event => event.phase === 'split').map(({ page }) => page), [2]);
    assert.equal(calls.size, 4);
    assert.equal(euroRateAt(history, start + 2 * day + GRACE - 1).rate, 1 / bars[0].c);
    assert.equal(euroRateAt(history, start + 2 * day + GRACE).rate, 1 / bars[1].c);
  }
});

test('la candela esattamente sul limite esclusivo non entra nella pagina, e un duplicato con prezzi diversi blocca il test', async () => {
  const contradictory = { ...bars[6], c: bars[6].c + .01 };
  let reads = 0;
  const queue = { async read() {
    return ++reads === 1 ? answer(bars.slice(6, 9), true) : answer([contradictory], true);
  } };
  await assert.rejects(acquireEuroHistory(queue, instrument, { from: start, end, now: () => end }), /prezzi discordanti alla pagina 2/);
});

test('una risposta vuota permanente è limitata e restituisce il range del cursore fermo', async () => {
  const ranges = new Set();
  await assert.rejects(acquireEuroHistory({ async read({ from, before }) {
    const range = from + '|' + before;
    assert.ok(!ranges.has(range));
    ranges.add(range);
    return answer([], true);
  } }, instrument, { from: start, end: start + 4 * day, now: () => end }), /cursore non avanza.*2026-11/);
  assert.equal(ranges.size, 7);
});

test('la cache FX confermata copre un test uguale o più corto senza richieste, con estensione limitata alla coda', async () => {
  const requests = [];
  const queue = { async read({ from, before }) {
    requests.push({ from, before });
    return answer(inWindow(bars, from, before));
  } };
  const last = start + 7 * day + GRACE;
  const options = { from: start, end: last, now: () => end };
  const cached = await acquireEuroHistory(queue, instrument, options);
  assert.equal(requests.length, 1);
  const same = await acquireEuroHistory(queue, instrument, { ...options, cached });
  assert.deepEqual(same.rows, cached.rows);
  const shorter = await acquireEuroHistory(queue, instrument, { ...options, from: start + day, end: last - day, cached });
  assert.equal(shorter.rows.length, 5);
  assert.equal(requests.length, 1);
  const extended = await acquireEuroHistory(queue, instrument, { ...options, end, cached });
  assert.equal(extended.rows.length, 8);
  assert.deepEqual(requests[1], { from: start + 7 * day + 60_000, before: end });
  assert.equal(requests.length, 2);
});

test('il margine breve è esteso solo se serve una chiusura precedente al warm-up', async () => {
  const requiredFrom = start + 6 * day;
  const from = requiredFrom - 3 * day;
  const requests = [], archive = [bars[1], ...bars.slice(6)];
  const history = await acquireEuroHistory({ async read({ from, before }) {
    requests.push({ from, before });
    return answer(inWindow(archive, from, before));
  } }, instrument, { from, requiredFrom, end, now: () => end });
  assert.ok(requests.some(r => r.from === requiredFrom - 8 * day && r.before === from));
  assert.equal(euroRateAt(history, requiredFrom), null);
  const open = start + 5 * day + GRACE;
  assert.throws(() => withHistoricalEuroRates({ series: { M5: [candle(open)] } }, history, 'M5'), /senza una chiusura valida/);
});

test('il cronometro mostra i millisecondi mentre la seconda pagina è ancora in corso', () => {
  assert.equal(elapsedText(380.3), 'Tempo trascorso · 380 ms');
  assert.equal(elapsedText(1250), 'Tempo trascorso · 1 s');
});
