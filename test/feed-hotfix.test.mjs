import test from 'node:test';
import assert from 'node:assert/strict';
import { GRACE, MINUTE, classifyFeedBars, frames, instrumentFor, normalizeBars, parseTimestamp, seriesKey } from '../src/market.js';
import { createFeed, createTwelveDataAdapter } from '../src/feed.js';
import { configure, initialState, processBatch } from '../src/engine.js';
import { chartBars } from '../src/chart.js';
import { createMultiData, dataStatus, ingestNative } from '../src/multi-timeframe/data.js';

const gold = instrumentFor('XAU/USD');
const utc = value => Date.parse(value);
const raw = (datetime, overrides = {}) => ({ datetime, open: '3900', high: '3902', low: '3898', close: '3901', ...overrides });
const clock = utc('2026-12-03T22:32Z');
function validate(rows, frame = 'M15', now = clock, exchangeTimezone = 'America/New_York') {
  return classifyFeedBars(rows.map(item => typeof item === 'string' ? raw(item) : item), gold, frame, now, exchangeTimezone);
}

test('XAU/USD: il vecchio percorso stretto rifiuta il batch; M5 e M15 mantengono prezzi e candela nella pausa sul grafico', () => {
  for (const [frame, earlier] of [['M5', '21:55'], ['M15', '21:45']]) {
    const rows = [raw('2026-12-03 ' + earlier + ':00'), raw('2026-12-03 22:00:00')];
    assert.throws(() => normalizeBars(rows, gold, frame, clock), /fuori dalla sessione/);
    const result = validate(rows, frame);
    assert.deepEqual(result.displayBars.map(bar => [bar.t, !!bar.displayOnly]), [
      [utc('2026-12-03T' + earlier + 'Z'), false], [utc('2026-12-03T22:00Z'), true]
    ]);
    assert.equal(result.bars.length, 1);
    assert.equal(result.validation.blocked, true);
    assert.equal(result.validation.displayOnly, 1);
  }
});

test('XAU/USD: la pausa New York segue ora legale e una pausa storica non scarta la serie', () => {
  const result = validate(['2026-07-07 20:45:00', '2026-07-07 21:00:00', '2026-07-07 22:00:00'],
    'M15', utc('2026-07-07T22:32Z'));
  assert.equal(result.displayBars.length, 3);
  assert.deepEqual(result.bars.map(bar => bar.t), [utc('2026-07-07T20:45Z'), utc('2026-07-07T22:00Z')]);
  assert.equal(result.validation.blocked, false);
});

test('XAU/USD: H1 e H4 conservano il bucket del provider e non ne anticipano la chiusura attraverso la pausa', () => {
  const h1 = validate(['2026-12-03 21:00:00', '2026-12-03 22:00:00'], 'H1');
  assert.equal(h1.bars[0].end, utc('2026-12-03T22:00Z'));
  assert.equal(h1.displayBars[1].displayOnly, true);
  const h4 = validate(['2026-12-03 16:00:00', '2026-12-03 20:00:00'], 'H4');
  assert.equal(h4.bars.length, 1);
  assert.equal(h4.displayBars[1].end, utc('2026-12-04T00:00Z'));
  assert.equal(h4.displayBars[1].displayOnly, true);
});

test('i timestamp intraday senza offset richiesti in UTC e gli offset espliciti indicano lo stesso istante', () => {
  const time = utc('2026-12-03T20:00Z');
  assert.equal(parseTimestamp('2026-12-03 20:00:00'), time);
  assert.equal(parseTimestamp('2026-12-03T15:00:00-05:00'), time);
  assert.equal(parseTimestamp('2026-07-07T16:00:00-04:00'), utc('2026-07-07T20:00Z'));
  assert.throws(() => parseTimestamp('2026-02-30T15:00:00-05:00'), /Data di mercato/);
  assert.equal(parseTimestamp('2026-12-03T00:00:00+11:00', true), utc('2026-12-03T00:00Z'));
});

test('D1 tratta la data come etichetta del provider: timezone divergente e domenica restano visibili', () => {
  const supported = validate(['2026-12-02', '2026-11-29'], 'D1');
  assert.equal(supported.bars.length, 1);
  assert.equal(supported.displayBars[0].displayOnly, true);
  assert.equal(supported.bars[0].end, utc('2026-12-02T22:00Z'));
  const exchangeDate = validate(['2026-12-02'], 'D1', clock, 'Etc/UTC');
  assert.equal(exchangeDate.bars.length, 0);
  assert.equal(exchangeDate.displayBars[0].sourceAt, utc('2026-12-02T00:00Z'));
  assert.equal(exchangeDate.validation.blocked, true);
});

test('OHLC malformati, data illegale, tempo futuro e duplicati incoerenti non entrano neppure nel grafico', () => {
  const result = validate([
    '2026-12-03 20:00:00',
    raw('2026-12-03 20:15:00', { low: '4000' }),
    raw('2026-12-03 20:30:00'), raw('2026-12-03T15:30:00-05:00', { close: '3902' }),
    raw('2026-02-30 20:45:00'), raw('2026-12-03 23:00:00'),
    '2026-12-03 20:47:00'
  ]);
  assert.equal(result.bars.length, 1);
  assert.equal(result.displayBars.length, 2);
  assert.equal(result.displayBars[1].displayOnly, true);
  assert.equal(result.validation.rejected, 5);
  assert.equal(result.validation.blocked, true);
});

test('nel flusso reale del client il grafico e la diagnostica ricevono il prezzo ma la candela solo grafico non entra nel motore', async () => {
  const feed = createFeed(createTwelveDataAdapter(() => 'fixture', async url => {
    assert.equal(new URL(url).searchParams.get('timezone'), 'UTC');
    return Response.json({ meta: { symbol: gold.id, interval: '15min', exchange_timezone: 'America/New_York' },
      values: [raw('2026-12-03 21:45:00'), raw('2026-12-03 22:00:00')] });
  }), () => clock);
  const batch = await feed.read(gold, 'M15');
  const market = createMultiData(gold);
  ingestNative(market, 'M15', batch);
  const native = market.series.M15;
  assert.equal(native.lastResponse.bar.t, utc('2026-12-03T22:00Z'));
  assert.equal(native.lastResponse.bar.displayOnly, true);
  assert.equal(native.native.length, 1);
  assert.equal(dataStatus(market, 'M15', clock).status, 'degraded');
  const app = initialState();
  processBatch(app, { instrument: gold, frame: 'M15', ...batch });
  const series = app.series[seriesKey(gold.id, 'M15')];
  const chart = chartBars(series.history, series.provisional, native.display, native.lastResponse.requestedAt);
  assert.equal(chart.at(-1).c, 3901);
  assert.equal(chart.at(-1).displayOnly, true);
  assert.equal(series.history.length, 1);
  assert.equal(series.info.healthy, false);
});

test('un batch bloccato non produce ingressi, neppure con una strategia di prova che produrrebbe BUY', () => {
  const strategy = { version: 'test', evaluate() {
    return { atr: 1, buy: { direction: 1, score: 100 }, sell: { direction: -1, score: 0 } };
  } };
  const state = initialState(), frame = 'M15';
  configure(state, { enabled: true }, utc('2026-12-03T19:00Z'));
  const evaluate = (state, time, validation, displayOnly = false) => {
    const t = utc('2026-12-03T' + time + 'Z');
    const end = t + frames[frame].ms;
    return processBatch(state, { instrument: gold, frame, strategy, observedAt: end + GRACE, validation,
      bars: [{ t, end, o: 3900, h: 3902, l: 3898, c: 3901, displayOnly }] });
  };
  evaluate(state, '20:00');
  const normal = structuredClone(state), tagged = structuredClone(state);
  evaluate(normal, '20:15');
  assert.equal(normal.signals[0].type, 'BUY');
  evaluate(tagged, '20:15', undefined, true);
  assert.equal(tagged.signals.length, 0);
  assert.equal(tagged.series[seriesKey(gold.id, frame)].history.length, 1);
  evaluate(state, '20:15', { blocked: true });
  assert.equal(state.signals.length, 0);
  assert.match(state.series[seriesKey(gold.id, frame)].info.message, /Validazione locale/);
});

test('HTTP, errori applicativi Twelve Data e validazione del payload sono distinti', async () => {
  const request = { instrument: gold, frame: 'H4', now: () => clock, limit: 1, signal: new AbortController().signal };
  const calls = [
    [Response.json({ status: 'error', code: 403 }, { status: 403 }), 'http', /HTTP 403/],
    [Response.json({ status: 'error', code: 403 }), 'api', /API Twelve Data 403/],
    [Response.json({ meta: { symbol: gold.id, interval: '4h' }, values: [] }), 'validation', /Validazione locale/]
  ];
  for (const [response, kind, message] of calls) {
    const adapter = createTwelveDataAdapter(() => 'fixture', async () => response);
    await assert.rejects(adapter.read(request), error => error.kind === kind && message.test(error.message));
  }
});
