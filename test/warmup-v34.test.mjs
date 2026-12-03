import test from 'node:test';
import assert from 'node:assert/strict';
import { createFeed } from '../src/feed.js';
import { frames, GRACE, MINUTE, instrumentFor, session } from '../src/market.js';
import { aggregateBars } from '../src/multi-timeframe/aggregation.js';
import { createMultiData, dataStatus, ingestNative, refreshDue, warmupRequest } from '../src/multi-timeframe/data.js';

const spy = instrumentFor('SPY'), gold = instrumentFor('XAU/USD');
const day = 1440 * MINUTE;
const label = Date.parse('2026-03-19T00:00Z');
const bar = (t, end, close = 100) => ({ t, end, o: close, h: close + 2, l: close - 2, c: close });
const around = (instrument, frame, from, to) => Array.from({ length: to - from + 1 }, (_, i) =>
  session(instrument.market, label + (from + i) * day)).filter(Boolean).flatMap(hours => {
  const values = [];
  for (let t = hours.start; t < hours.end; t += frames[frame].ms) {
    values.push(bar(t, Math.min(t + frames[frame].ms, hours.end)));
  }
  return values;
});
function add(state, frame, bars, time = bars.at(-1).end + GRACE) {
  ingestNative(state, frame, { bars, requestedAt: time, observedAt: time });
}

test('H4: storico nativo tardivo amplia il warm-up senza riscrivere gli eventi già prodotti', () => {
  const full = around(spy, 'H4', -52, 0).slice(-50);
  const state = createMultiData(spy);
  add(state, 'H4', full.slice(-6));
  const status = dataStatus(state, 'H4', state.asOf);
  assert.deepEqual([status.availableBars, status.requiredBars, status.status], [6, 44, 'warming']);
  const structure = structuredClone(state.series.H4.intelligence.structures);
  assert.equal(warmupRequest(state, 'H4', state.asOf), 600);
  add(state, 'H4', full, state.asOf + MINUTE);
  assert.equal(dataStatus(state, 'H4', state.asOf).status, 'ready');
  assert.equal(dataStatus(state, 'H4', state.asOf).availableBars, 50);
  assert.deepEqual(state.series.H4.intelligence.structures, structure);
});

test('H4: un aggregato verificato separato da una lacuna non rimpiazza 48 barre native', () => {
  const native = around(spy, 'H4', -40, 0).slice(-48);
  const fine = around(spy, 'H1', -5, 0).slice(0, -7).concat(around(spy, 'H1', 4, 4));
  const now = fine.at(-1).end + GRACE;
  const state = createMultiData(spy);
  add(state, 'H1', fine, now);
  add(state, 'H4', native, now);
  assert.notEqual(state.series.H4.verified.H1.verifiedAt, null);
  const data = dataStatus(state, 'H4', now);
  assert.equal(data.availableBars, 48);
  assert.equal(data.source, 'native');
  assert.equal(data.stale, true);
});

test('H4 e D1: nessun dato caldo prima di chiusura e grace; verificata la freschezza tra sedute', () => {
  const halfDay = Date.parse('2026-11-27T00:00Z');
  const hours = session('etf', halfDay);
  for (const frame of ['H4', 'D1']) {
    const state = createMultiData(spy), final = bar(hours.start, hours.end);
    add(state, frame, [final], final.end + GRACE - 1);
    assert.equal(dataStatus(state, frame, state.asOf).availableBars, 0);
    add(state, frame, [final], final.end + GRACE);
    assert.equal(dataStatus(state, frame, state.asOf).availableBars, 1);
    assert.equal(dataStatus(state, frame, final.end + day).stale, false);
    assert.equal(dataStatus(state, frame, final.end + 4 * day).stale, true);
  }
  const fine = around(gold, 'H1', 0, 0).map(bar => ({ ...bar, availableAt: bar.end + GRACE }));
  const partial = aggregateBars(gold, 'H1', 'H4', fine, fine.at(-1).availableAt);
  assert.ok(partial.every(bar => bar.end - bar.t === frames.H4.ms));
});

test('il recupero mirato richiede profondità senza aggiungere una richiesta al batch', async () => {
  const state = createMultiData(spy);
  const now = Date.parse('2026-03-19T20:01Z');
  assert.deepEqual(['H1', 'H4', 'D1'].map(frame => warmupRequest(state, frame, now)), [480, 600, 600]);
  state.series.H4.warmupAttemptAt = now;
  assert.equal(warmupRequest(state, 'H4', now + MINUTE), 0);
  assert.equal(warmupRequest(state, 'H4', now + 360 * MINUTE), 600);
  const calls = [];
  const feeder = createFeed({ read(args) { calls.push(args); return []; } }, () => now);
  await feeder.read(spy, 'H4', undefined, { minBars: 600 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].limit, 600);
  assert.equal(refreshDue(state, 'H4', now), true);
});
