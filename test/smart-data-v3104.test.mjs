import test from 'node:test';
import assert from 'node:assert/strict';
import { createTwelveDataAdapter } from '../src/feed.js';
import { frames, GRACE, instrumentFor, MINUTE } from '../src/market.js';
import { budgetStatus, configureBudget, createBudget, createBudgetedAdapter } from '../src/multi-timeframe/budget.js';
import { collectHistoryFrame, memoryHistoryCache } from '../src/simulation/history-cache.js';
import { createHistoricalQueue } from '../src/simulation/request-queue.js';

const instrument = instrumentFor('XAU/USD');
const begin = Date.parse('2026-11-19T10:00:00Z'), day = frames.D1.ms, step = frames.M5.ms;
const signal = () => new AbortController().signal;
const request = controller => ({ instrument, frame: 'M5', limit: 1, signal: controller ?? signal() });
const bar = index => ({ t: begin + index * step, sourceAt: begin + index * step,
  end: begin + (index + 1) * step, o: 100 + index, h: 101 + index, l: 99 + index, c: 100 + index });

test('la quota interna si rinnova ai confini mobili e il disallineamento dell’orologio non trattiene crediti futuri', async () => {
  let clock = begin;
  const budget = createBudget(), submitted = [], waits = [];
  configureBudget(budget, { perMinute: 1, perDay: 2, reserve: 0 });
  budget.requests.push(begin + day);
  const wrapped = createBudgetedAdapter({ async read() { submitted.push(clock); return { bars: [] }; } },
    () => ({ update: async mutate => mutate({ apiBudget: budget }) }), () => clock);
  const queue = createHistoricalQueue(wrapped, { now: () => clock, sleep: async ms => { clock += ms; } });
  await Promise.all([0, 1, 2].map(() => queue.read(request(), event => { if (event.limit) waits.push(event.limit); })));
  assert.deepEqual(submitted, [begin, begin + MINUTE, begin + day]);
  assert.deepEqual(waits, ['app-minute', 'app-minute', 'app-day']);
  assert.equal(budgetStatus(budget, begin + day + MINUTE).usedMinute, 0);
  assert.equal(budgetStatus(budget, begin + 2 * day).usedDay, 0);
  assert.ok(!budget.requests.includes(begin + day + MINUTE));
});

test('la coda rispetta Retry-After, distingue risposta API da HTTP e riconosce una quota giornaliera', async () => {
  let requests = 0, clock = begin;
  const waits = [], stamps = [];
  const twelve = createTwelveDataAdapter(() => 'fixture-credential', async url => {
    const params = new URL(url).searchParams;
    assert.equal(params.get('start_date'), '2026-11-19 10:00:00');
    stamps.push(clock);
    switch (requests++) {
      case 0: return new Response(JSON.stringify({ status: 'error', code: 429, message: 'Requests per minute' }),
        { headers: { 'Retry-After': '3' } });
      case 1: return new Response(JSON.stringify({ status: 'error', code: 429, message: 'Out of API credits for the day' }),
        { status: 429, headers: { 'Retry-After': '6' } });
      default: return new Response(JSON.stringify({ status: 'error', code: 403, message: 'fixture-credential' }), { status: 403 });
    }
  });
  const root = { apiBudget: createBudget() };
  const adapter = createBudgetedAdapter(twelve, () => ({ update: async mutate => mutate(root) }), () => clock);
  const queue = createHistoricalQueue(adapter, { now: () => clock, sleep: async ms => { clock += ms; } });
  await assert.rejects(queue.read({ ...request(), from: begin, before: begin + step },
    event => { if (event.limit) waits.push(event); }), error =>
    error.httpStatus === 403 && error.apiCode === 403 && !error.message.includes('fixture-credential'));
  assert.deepEqual(stamps, [begin, begin + 3000, begin + 9000]);
  assert.deepEqual(waits.map(row => row.limit), ['provider-rate', 'provider-day']);
  assert.match(waits[0].detail, /API Twelve Data 429/);
  assert.match(waits[1].detail, /HTTP 429/);
});

test('la vista backtest abortisce i live in volo, rifiuta nuovi live senza conteggiarli e lascia entrare lo storico', async () => {
  const root = { apiBudget: createBudget() };
  const received = [];
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  const adapter = createBudgetedAdapter({
    async read(job) {
      received.push(job.scope);
      if (job.scope === 'history') return { bars: [] };
      started();
      return new Promise((resolve, reject) => job.signal.addEventListener('abort', () => reject(new Error('abort')), { once: true }));
    }
  }, () => ({ update: async mutate => mutate(root) }), () => begin);
  const live = adapter.read(request());
  await ready;
  adapter.setLivePaused(true);
  await assert.rejects(live, /abort/);
  await assert.rejects(adapter.read(request()), /annullata/);
  await adapter.read({ ...request(), scope: 'history' });
  assert.deepEqual(received, [undefined, 'history']);
  assert.equal(budgetStatus(root.apiBudget, begin).usedMinute, 2);
});

test('annullamento dopo una pagina salva OHLC; ripresa e riesecuzione richiedono soltanto il tratto mancante', async () => {
  const cache = memoryHistoryCache();
  const options = { from: begin, end: begin + 9 * step, now: () => begin + day, reuse: true };
  const sent = [];
  const adapter = { async read(job) {
    sent.push([job.from, job.before]);
    const bars = Array.from({ length: 9 }, (_, i) => bar(i)).filter(row => row.t >= job.from && row.t < job.before);
    return { bars: bars.slice(-3) };
  } };
  const stop = new AbortController();
  const queue = createHistoricalQueue(adapter);
  await assert.rejects(collectHistoryFrame(queue, cache, instrument, 'M5', {
    ...options, signal: stop.signal, notify(event) { if (event.bars === 2) stop.abort(); }
  }), /annullata/);
  assert.equal((await cache.read(instrument.id + '|M5')).bars.length, 3);

  const resumed = await collectHistoryFrame(queue, cache, instrument, 'M5', options);
  assert.equal(resumed.bars.length, 8); // Ninth candle closes at the end; the one-minute grace is outside the window.
  assert.deepEqual(sent, [[begin, begin + 9 * step], [begin, begin + 6 * step], [begin, begin + 3 * step]]);
  await collectHistoryFrame(queue, cache, instrument, 'M5', options);
  assert.equal(sent.length, 3);
  assert.ok(resumed.bars.every(row => row.availableAt === row.end + GRACE));
});

test('una variazione del periodo riutilizza le barre sovrapposte e pagina solamente i margini scoperti', async () => {
  const cache = memoryHistoryCache();
  const attempts = [];
  const now = () => begin + day;
  const queue = createHistoricalQueue({ async read(job) {
    attempts.push([job.from, job.before]);
    return { bars: Array.from({ length: 8 }, (_, i) => bar(i)).filter(row => row.t >= job.from && row.t < job.before) };
  } });
  await collectHistoryFrame(queue, cache, instrument, 'M5', { from: begin + 2 * step, end: begin + 6 * step, now, reuse: true });
  const result = await collectHistoryFrame(queue, cache, instrument, 'M5', { from: begin, end: begin + 8 * step, now, reuse: true });
  assert.deepEqual(attempts, [[begin + 2 * step, begin + 6 * step], [begin + 6 * step, begin + 8 * step], [begin, begin + 2 * step]]);
  assert.equal(result.bars.length, 7);
});
