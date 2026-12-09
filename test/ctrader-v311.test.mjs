import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DEMO_ENDPOINT, demoProtocol, PERIODS } from '../broker/protocol.js';
import { decodeBars, mapSymbols, PERIOD_MS, symbolDetails, updateQuote } from '../broker/model.js';
import { createDemoSession, demoAccounts } from '../broker/session.js';
import { createBrokerServer, readSettings } from '../broker/server.js';
import { createBrokerClient } from '../src/broker/client.js';
import { brokerBarStatus, brokerWindows } from '../src/broker/calendar.js';
import { createBrowserPlatform } from '../src/platform.js';
import { hasGap, inspectBars } from '../src/market.js';

const settings = readSettings({
  CTRADER_APP_ORIGIN: 'https://trading.example.test',
  CTRADER_CLIENT_ID: 'fixture-client', CTRADER_CLIENT_SECRET: 'fixture-private',
  CTRADER_DEMO_ACCOUNTS: '101,102'
});
const base = Date.parse('2026-03-16T13:30:00Z');
const minute = 60_000;
const raw = { utcTimestampInMinutes: base / minute, low: '200000000',
  deltaOpen: 40_000, deltaHigh: 80_000, deltaClose: 60_000, volume: '12' };
const light = { symbolId: 7, symbolName: 'XAUUSD', quoteAssetId: 1 };
const schedule = { scheduleTimeZone: 'America/New_York', schedule: [{ startSecond: 120600, endSecond: 147600 }],
  symbolId: 7, digits: 2, lotSize: '10000', minVolume: '100', stepVolume: '100', leverageId: 11,
  commissionType: 'USD_PER_LOT', preciseTradingCommissionRate: '300000000' };

test('trendbar cTrader in UTC, scala prezzi, volumi, duplicati e sei timeframe', () => {
  for (const [frame, period] of Object.entries(PERIODS)) {
    assert.ok(period > 0);
    const [bar] = decodeBars([raw, raw], frame, base, base + 1);
    assert.deepEqual(bar, { t: base, sourceAt: base, end: base + PERIOD_MS[frame], l: 2000, o: 2000.4,
      h: 2000.8, c: 2000.6, volume: 12 });
    assert.equal(decodeBars([raw], frame, base - minute, base).length, 0);
  }
  assert.throws(() => decodeBars([raw, { ...raw, deltaClose: 0 }], 'M5', base, base + 1), /conflitto/);
  assert.throws(() => decodeBars([{ ...raw, deltaHigh: 0 }], 'M5', base, base + 1), /incoerente/);
});

test('catalogo demo, scala dei lotti e quotazioni con lati asincroni', () => {
  assert.deepEqual(mapSymbols([light, { ...light, symbolId: 8, symbolName: 'GOLD' }]), {});
  assert.equal(mapSymbols([light, { ...light, symbolId: 8, symbolName: 'GOLD' }], { 'XAU/USD': 'GOLD' })['XAU/USD'].symbolId, 8);
  const spec = symbolDetails(schedule, light, new Map([[1, 'USD']]));
  assert.deepEqual([spec.contractSize, spec.minLot, spec.lotStep, spec.tickSize, spec.quoteCurrency], [100, 0.01, 0.01, 0.01, 'USD']);
  assert.equal(spec.leverageId, 11);
  const bid = updateQuote(null, { bid: '200040000', timestamp: base }, base + 3);
  assert.equal(bid.at, undefined);
  const quote = updateQuote(bid, { ask: '200060000', timestamp: base + 2 }, base + 7);
  assert.equal(quote.at, base);
  assert.equal(quote.latencyMs, 5);
  assert.ok(Math.abs(quote.spread - 0.2) < 1e-10);
  assert.deepEqual(updateQuote(quote, { bid: '300000000', timestamp: base + 3 }, base + 4), quote);
  assert.deepEqual(updateQuote(quote, { bid: '200040000' }, base + 4), quote);
});

test('calendario cTrader gestisce ora legale e festività e impedisce uso anticipato', () => {
  const holiday = Date.parse('2026-03-16T00:00:00Z') / 86_400_000;
  const spec = symbolDetails({ ...schedule, holiday: [{ scheduleTimeZone: 'America/New_York',
    holidayDate: holiday, startSecond: 36000, endSecond: 39600 }] }, light, new Map());
  const instrument = { brokerSource: 'ctrader', brokerCalendar: spec.calendar };
  const time = value => Date.parse(value);
  assert.equal(brokerWindows(spec.calendar, time('2026-03-02T00:00Z'), time('2026-03-03T00:00Z'))[0].start, time('2026-03-02T14:30Z'));
  assert.equal(brokerWindows(spec.calendar, time('2026-03-09T00:00Z'), time('2026-03-10T00:00Z'))[0].start, base - 7 * 86_400_000);
  assert.equal(hasGap(instrument, time('2026-03-16T14:00Z'), time('2026-03-16T15:00Z')), false);
  assert.match(brokerBarStatus(instrument, 'M15', { t: base - 5 * minute, end: base + 10 * minute }), /cavallo/);
  const bars = decodeBars([raw], 'M5', base, base + 1);
  assert.equal(inspectBars(instrument, 'M5', bars, bars[0].end).confirmed.length, 0);
  assert.equal(inspectBars(instrument, 'M5', bars, bars[0].end + minute).confirmed.length, 1);
});

test('sessione Open API limita conti demo e associa le letture al conto selezionato', async () => {
  const accounts = { permissionScope: 'SCOPE_VIEW', ctidTraderAccount: [
    { ctidTraderAccountId: 101 }, { ctidTraderAccountId: 102, isLive: true }, { ctidTraderAccountId: 103 }
  ] };
  assert.deepEqual(demoAccounts(accounts, settings.allowed).map(row => row.id), [101]);
  assert.throws(() => demoAccounts({ ...accounts, permissionScope: 'SCOPE_TRADE' }, settings.allowed), /sola lettura/);
  const calls = [];
  let spot;
  const demo = createDemoSession(settings, { access: 'fixture', expiry: base + 10 * minute }, { now: () => base + 100,
    protocol({ onSpot, onDisconnect }) {
      spot = onSpot;
      return { connected: true, connect() {}, close() { onDisconnect(); },
        async ask(operation, args) {
          calls.push([operation, args.ctidTraderAccountId]);
          return {
            accounts, symbols: { symbol: [light] }, assets: { asset: [{ assetId: 1, name: 'USD' }] },
            symbol: { ctidTraderAccountId: 101, symbol: [schedule] }, trader: { trader: { balance: 100000, depositAssetId: 1, leverageInCents: 2000 } },
            pnl: { moneyDigits: 2, positionUnrealizedPnL: [{ netUnrealizedPnL: -450 }] },
            leverage: { leverage: { tiers: [{ volume: 100_000, leverage: 20 }] } },
            margin: { moneyDigits: 2, margin: [{ buyMargin: 300, sellMargin: 320 }] },
            bars: { ctidTraderAccountId: 101, symbolId: 7, period: 'M5', trendbar: [raw] }
          }[operation];
        }
      };
    }
  });
  try {
    await demo.status();
    await assert.rejects(() => demo.select(102), { status: 403 });
    await demo.select(101);
    spot({ ctidTraderAccountId: 102, symbolId: 7, bid: 200040000, ask: 200060000, timestamp: base });
    assert.deepEqual((await demo.status()).quotes, {});
    spot({ ctidTraderAccountId: 101, symbolId: 7, bid: 200040000, ask: 200060000, timestamp: base });
    const status = await demo.status();
    assert.equal(status.quotes['XAU/USD'].at, base);
    assert.deepEqual(status.account, { balance: 1000, equity: 995.5, currency: 'USD', leverage: 20, at: base + 100 });
    assert.equal((await demo.specification('XAU/USD')).indicativeMargin.buy, 3);
    await assert.rejects(() => demo.history('XAU/USD', 'M5', base + 1, base, 1, 102), { status: 403 });
    assert.equal((await demo.history('XAU/USD', 'M5', base + 1, base, 1, 101)).bars.length, 1);
    assert.equal(calls.filter(([op]) => op === 'bars').length, 1);
    assert.equal(calls.some(([, id]) => id === 102), false);
  } finally { demo.close(); }
});

test('protocollo WebSocket demo fisso e nessun messaggio di trading', async () => {
  let socket;
  class FixtureSocket extends EventTarget {
    readyState = 0;
    constructor(url) {
      super();
      socket = this;
      assert.equal(url, DEMO_ENDPOINT);
      queueMicrotask(() => { this.readyState = 1; this.dispatchEvent(new Event('open')); });
    }
    send(content) {
      const value = JSON.parse(content);
      assert.equal(value.payloadType, 2114);
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ payloadType: 2115,
        clientMsgId: value.clientMsgId, payload: { symbol: [] } }) }));
    }
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
  }
  const wire = demoProtocol({ WebSocket: FixtureSocket });
  await assert.rejects(() => wire.ask('order', {}), /non consentito/);
  assert.equal(socket, undefined);
  assert.deepEqual(await wire.ask('symbols', {}), { symbol: [] });
  wire.close();
  assert.equal(wire.connected, false);
});

test('gateway OAuth controlla origine, stato monouso, sessione e perimetro di sola lettura', async t => {
  let exchanges = 0;
  const server = createBrokerServer(settings, {
    fetcher: async endpoint => {
      exchanges++;
      assert.equal(endpoint.origin, 'https://openapi.ctrader.com');
      assert.equal(endpoint.searchParams.get('client_secret'), settings.clientSecret);
      return Response.json({ accessToken: 'fixture-token', refreshToken: 'fixture-refresh', expiresIn: 1000 });
    },
    sessionFactory: () => ({
      status: () => ({ connected: true }), select: () => {}, close() {},
      history: (symbol, frame, before, from, limit, account) => {
        if (frame === 'M15') throw Object.assign(new Error('raw-private-payload'), {
          status: 502, code: 'BROKER_UPSTREAM_REJECTED', providerCode: 'INVALID_REQUEST'
        });
        return { symbol, frame, limit, account, bars: [] };
      }
    })
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const local = 'http://127.0.0.1:' + server.address().port;
  const api = (path, options = {}) => fetch(local + '/api/broker/' + path, { redirect: 'manual', ...options });
  assert.equal((await api('connect', { method: 'POST' })).status, 403);
  const response = await api('connect', { method: 'POST', headers: { Origin: settings.origin } });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('set-cookie'), /HttpOnly; SameSite=Lax; Max-Age=300; Secure/);
  const oauthCookie = response.headers.getSetCookie()[0].split(';')[0];
  const { authorize } = await response.json();
  const url = new URL(authorize), state = url.searchParams.get('state');
  assert.equal(url.searchParams.get('scope'), 'accounts');
  assert.equal(url.searchParams.get('redirect_uri'), settings.redirect);
  assert.ok(!authorize.includes(settings.clientSecret));
  assert.equal((await api('callback?code=fixture&state=' + state)).headers.get('location'), '/?broker=denied');
  assert.equal((await api('callback?code=fixture', { headers: { Cookie: oauthCookie } })).headers.get('location'), '/?broker=denied');
  assert.equal(exchanges, 0);
  const callback = await api('callback?code=fixture&state=' + state, { headers: { Cookie: oauthCookie } });
  assert.equal(callback.headers.get('location'), '/?broker=connected');
  assert.equal(exchanges, 1);
  const Cookie = callback.headers.getSetCookie().find(value => value.startsWith('__Host-tb_broker=')).split(';')[0];
  assert.equal((await api('callback?code=fixture&state=' + state, { headers: { Cookie: oauthCookie } })).headers.get('location'), '/?broker=denied');
  assert.equal((await api('status', { headers: { Cookie } })).headers.get('cache-control'), 'no-store');
  assert.equal((await api('bars?symbol=XAU%2FUSD&frame=M1&limit=2')).status, 401);
  assert.equal((await api('bars?symbol=XAU%2FUSD&frame=M1&limit=2', { headers: { Cookie } })).status, 400);
  const data = await (await api('bars?symbol=XAU%2FUSD&frame=M1&limit=2&account=101', { headers: { Cookie } })).json();
  assert.deepEqual(data, { symbol: 'XAU/USD', frame: 'M1', limit: 2, account: 101, bars: [] });
  const failed = await api('bars?symbol=XAU%2FUSD&frame=M15&limit=2&account=101', { headers: { Cookie } });
  assert.equal(failed.status, 502);
  assert.deepEqual(await failed.json(), { code: 'BROKER_UPSTREAM_REJECTED',
    error: 'Open API ha rifiutato la richiesta cTrader', providerCode: 'INVALID_REQUEST' });
  assert.equal((await api('order', { method: 'POST', headers: { Cookie, Origin: settings.origin } })).status, 404);
  assert.equal((await fetch(local + '/broker/start.js')).status, 404);
});

test('adapter separa candele fuori seduta, quote obsolete e rate limit HTTP', async () => {
  const instrument = { id: 'XAU/USD', brokerAccount: 101, brokerCalendar: symbolDetails(schedule, light, new Map()).calendar };
  const earlier = { ...raw, utcTimestampInMinutes: raw.utcTimestampInMinutes - 180 };
  const client = createBrokerClient(async path => {
    assert.match(path, /account=101/);
    return Response.json({ bars: decodeBars([earlier, raw], 'M5', 0, base + 1) });
  });
  const reply = await client.read({ instrument, frame: 'M5', limit: 2, now: () => base + minute });
  assert.equal(reply.bars.length, 1);
  assert.equal(reply.displayBars.length, 2);
  assert.equal(reply.displayBars[0].displayOnly, true);
  const limited = createBrokerClient(async () => Response.json({ error: 'Limite' }, { status: 429, headers: { 'Retry-After': '8' } }));
  await assert.rejects(() => limited.status(), { limit: 'ctrader-rate', retryAfterMs: 8000 });
});

test('coda storica cTrader distanzia le richieste e propaga il limite del provider', async () => {
  const sent = [];
  class LimitedSocket extends EventTarget {
    readyState = 0;
    constructor() {
      super();
      queueMicrotask(() => { this.readyState = 1; this.dispatchEvent(new Event('open')); });
    }
    send(content) {
      sent.push(Date.now());
      const { clientMsgId } = JSON.parse(content);
      const data = sent.length === 2 ? { payloadType: 2142, payload: { errorCode: 'REQUEST_FREQUENCY_EXCEEDED', retryAfter: 30 } } :
        { payloadType: 2138, payload: {} };
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ ...data, clientMsgId }) }));
    }
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
  }
  const wire = demoProtocol({ WebSocket: LimitedSocket });
  try {
    assert.deepEqual(await wire.ask('bars', {}), {});
    await assert.rejects(() => wire.ask('bars', {}), error => error.status === 429 && error.retryAt - Date.now() >= 29000);
    assert.ok(sent[1] - sent[0] >= 240);
    await assert.rejects(() => wire.ask('bars', {}), { status: 429 });
    assert.equal(sent.length, 2);
  } finally { wire.close(); }
});

test('export OHLC cTrader e reimport senza ricostruire timestamp o candele', async () => {
  const { historyCsv } = await import('../src/simulation/history.js');
  const { historyUsesBroker, importCsv } = await import('../src/simulation/data.js');
  const { aggregateBars } = await import('../src/multi-timeframe/aggregation.js');
  const instrument = { id: 'XAU/USD', brokerSource: 'ctrader', brokerCalendar: symbolDetails(schedule, light, new Map()).calendar };
  const series = decodeBars([raw], 'M5', base, base + 1);
  const dataset = { instrument, source: 'cTrader demo (OHLC provider) storico', series: { M5: series } };
  const csv = historyCsv(dataset, { start: base, end: base + 15 * minute, frames: ['M5'] });
  assert.equal(historyUsesBroker(csv), true);
  assert.deepEqual(importCsv(csv, instrument, 'M5', base + 20 * minute).series.M5.map(({ availableAt, ...bar }) => bar), series);
  const contiguous = [0, 1, 2].map(i => {
    const t = base + 5 * minute * i;
    return { ...series[0], t, end: t + 5 * minute, availableAt: t + 6 * minute };
  });
  assert.deepEqual(aggregateBars(instrument, 'M5', 'M15', contiguous, base + 20 * minute), []);
});

test('Render può avviare il frontend e rispondere al health check prima dell’approvazione OAuth', async t => {
  const env = { NODE_VERSION: '22', BIND: '0.0.0.0', CTRADER_ENABLED: 'false', PORT: '10000' };
  const withoutOrigin = readSettings(env);
  assert.deepEqual(withoutOrigin, { enabled: false });
  assert.deepEqual(readSettings({ ...env, RENDER_EXTERNAL_URL: '' }), withoutOrigin);
  assert.deepEqual(readSettings({ ...env, CTRADER_ENABLED: ' false ', CTRADER_APP_ORIGIN: 'invalid' }), withoutOrigin);
  const server = createBrokerServer(withoutOrigin, {
    fetcher: () => assert.fail('L’API cTrader deve restare disattivata'),
    sessionFactory: () => assert.fail('Il gateway disattivato non può creare una sessione')
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const local = 'http://127.0.0.1:' + server.address().port;
  const health = await fetch(local + '/healthz');
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await health.json(), { ok: true });
  assert.equal((await fetch(local + '/')).status, 200);
  assert.deepEqual(await (await fetch(local + '/api/broker/status')).json(), {
    configured: false, connected: false, authorized: false
  });
  assert.equal((await fetch(local + '/api/broker/connect', { method: 'POST' })).status, 503);
  assert.equal((await fetch(local + '/api/broker/callback?code=fixture&state=fixture')).status, 503);
});

test('OAuth attivo continua a richiedere origine valida e credenziali', () => {
  const env = {
    RENDER_EXTERNAL_URL: 'https://trading-demo.onrender.com', CTRADER_ENABLED: 'true',
    CTRADER_CLIENT_ID: 'fixture', CTRADER_CLIENT_SECRET: 'fixture', CTRADER_DEMO_ACCOUNTS: '101'
  };
  assert.equal(readSettings({ ...env, CTRADER_APP_ORIGIN: ' ' }).redirect, 'https://trading-demo.onrender.com/api/broker/callback');
  assert.equal(readSettings({ ...env, CTRADER_APP_ORIGIN: 'https://custom.example.test' }).origin, 'https://custom.example.test');
  assert.throws(() => readSettings({ ...env, RENDER_EXTERNAL_URL: '' }), /RENDER_EXTERNAL_URL/);
  assert.throws(() => readSettings({ ...env, CTRADER_CLIENT_SECRET: '' }), /incompleta/);
  assert.throws(() => readSettings({ ...env, CTRADER_APP_ORIGIN: 'https://sensitive@example.test/' }), error =>
    error.message.includes('senza percorso o credenziali') && !error.message.includes('sensitive'));
});

test('XAU/USD: il minuto del primo tick non sposta la chiusura M5 e M15', async () => {
  for (const frame of ['M5', 'M15']) {
    const delayedOpeningTick = { ...raw, utcTimestampInMinutes: raw.utcTimestampInMinutes + 2 };
    const [bar] = decodeBars([delayedOpeningTick], frame, base, base + 3 * minute);
    assert.equal(bar.sourceAt, base + 2 * minute);
    assert.equal(bar.t, base);
    assert.equal(bar.end, base + PERIOD_MS[frame]);
    const instrument = { id: 'XAU/USD', brokerSource: 'ctrader', brokerAccount: 101,
      brokerCalendar: symbolDetails(schedule, light, new Map()).calendar };
    assert.deepEqual(inspectBars(instrument, frame, [bar], bar.end - 1).confirmed, []);
    assert.deepEqual(inspectBars(instrument, frame, [bar], bar.end + minute).confirmed, [bar]);
  }
});

test('una trendbar incompatibile non svuota il grafico e blocca nuovi ingressi', async () => {
  const wrong = { ...raw, low: '0' };
  const decoded = decodeBars([wrong, raw], 'M5', base, base + minute, { preserveValid: true });
  assert.equal(decoded.rejected, 1);
  assert.equal(decoded.bars.length, 1);
  const instrument = { id: 'XAU/USD', brokerAccount: 101 };
  const client = createBrokerClient(async () => Response.json(decoded));
  const result = await client.read({ instrument, frame: 'M5', limit: 10, now: () => base + minute });
  assert.equal(result.displayBars.length, 1);
  assert.equal(result.bars.length, 0);
  assert.equal(result.validation.rejected, 1);
  assert.equal(result.validation.blocked, true);
});

test('cTrader distingue timeout, annullamento, HTTP gateway e storico vuoto', async () => {
  const fetcher = (_path, { signal }) => new Promise((resolve, reject) => {
    if (signal.aborted) reject(new Error('abort'));
    else signal.addEventListener('abort', () => reject(new Error('abort')), { once: true });
  });
  const instrument = { id: 'XAU/USD', brokerAccount: 101 };
  const control = new AbortController();
  const args = { instrument, frame: 'M5', limit: 2, now: () => base, signal: control.signal };
  await assert.rejects(() => createBrokerClient(fetcher, '/api/', 5).read(args), { kind: 'timeout' });
  const cancelled = createBrokerClient(fetcher).read(args);
  control.abort();
  await assert.rejects(cancelled, { kind: 'cancelled' });
  const error = createBrokerClient(async () => Response.json({ code: 'BROKER_TIMEOUT', error: 'Timeout Open API' }, { status: 504 }));
  await assert.rejects(() => error.status(), { kind: 'timeout', httpStatus: 504, code: 'BROKER_TIMEOUT' });
  const empty = createBrokerClient(async () => Response.json({ bars: [] }));
  await assert.rejects(() => empty.read({ ...args, signal: undefined }), { kind: 'empty' });
  assert.deepEqual((await empty.read({ ...args, signal: undefined, before: base })).bars, []);
});

test('la fonte live viene ripristinata per la stessa installazione e resta isolata dall’anteprima', () => {
  const values = new Map(), browser = { localStorage: {
    getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value)
  } };
  const first = createBrowserPlatform('standalone', browser);
  assert.deepEqual(first.readMarketSource(), { source: 'twelve', account: null });
  first.writeKey('existing-key');
  first.writeMarketSource('ctrader', 101);
  const reopened = createBrowserPlatform('standalone', browser);
  assert.deepEqual(reopened.readMarketSource(), { source: 'ctrader', account: 101 });
  assert.equal(reopened.readKey(), 'existing-key');
  assert.deepEqual(createBrowserPlatform('preview', browser).readMarketSource(), { source: 'twelve', account: null });
  reopened.writeMarketSource('twelve', null);
  assert.deepEqual(first.readMarketSource(), { source: 'twelve', account: null });
});

test('calendario completo Open API: XAU/USD e quattro CFD, stringhe numeriche, zone Windows e pause', () => {
  const holidayDate = Date.parse('2026-03-16T00:00Z') / 86_400_000;
  const cases = [
    ['XAUUSD', 'Eastern Standard Time', /^America\/New_York$/],
    ['US500', 'Central Standard Time', /^America\/Chicago$/],
    ['NAS100', 'GMT Standard Time', /^Europe\/London$/],
    ['DJ30', 'E. Europe Standard Time', /^Europe\/Chisinau$/],
    ['DE40', 'W. Europe Standard Time', /^Europe\/Berlin$/]
  ];
  const mapped = mapSymbols(cases.map(([symbolName], index) => ({ symbolName, symbolId: index + 10 })));
  assert.deepEqual(Object.keys(mapped), ['XAU/USD', 'USA500', 'US100', 'US30', 'GER40']);
  for (const [symbolName, zone, expected] of cases) {
    const spec = symbolDetails({
      scheduleTimeZone: zone, schedule: [{ startSecond: '120600', endSecond: '147600' }],
      holiday: [{ scheduleTimeZone: zone, holidayDate: String(holidayDate), isRecurring: false, startSecond: '36000', endSecond: '0' }]
    }, { symbolName }, new Map());
    assert.match(spec.calendar.zone, expected);
    assert.deepEqual(spec.calendarInfo, { status: 'ready', zone: spec.calendar.zone, sessions: 1, holidays: 1 });
    assert.equal(spec.calendar.holidays[0].to, 86400);
  }
  const spec = symbolDetails({
    scheduleTimeZone: 'Eastern Standard Time',
    schedule: [{ startSecond: 86400, endSecond: 147600 }, { startSecond: 151200, endSecond: 172800 }]
  }, light, new Map());
  const instrument = { brokerSource: 'ctrader', brokerCalendar: spec.calendar };
  const time = Date.parse;
  assert.equal(hasGap(instrument, time('2026-03-16T21:00Z'), time('2026-03-16T22:00Z')), false);
  assert.match(brokerBarStatus(instrument, 'M15', { t: time('2026-03-16T20:55Z'), end: time('2026-03-16T21:10Z') }), /cavallo/);
  assert.equal(brokerBarStatus(instrument, 'M5', { t: time('2026-03-16T22:00Z'), end: time('2026-03-16T22:05Z') }), null);
});

test('calendario assente e calendario incompatibile producono motivi espliciti e nessuna barra operativa', async () => {
  const values = [undefined, { ...schedule, scheduleTimeZone: 'sconosciuta' },
    { ...schedule, holiday: [{ holidayDate: 'non-valida' }] }];
  const client = createBrokerClient(async () => Response.json({ bars: decodeBars([raw], 'M5', base, base + 1) }));
  for (const [index, row] of values.entries()) {
    const { calendar, calendarInfo } = symbolDetails(row, light, new Map());
    assert.equal(calendarInfo.status, index === 0 ? 'missing' : 'invalid');
    const result = await client.read({ instrument: { id: 'XAU/USD', brokerAccount: 101, brokerCalendar: calendar,
      brokerCalendarInfo: calendarInfo }, frame: 'M5', limit: 1, now: () => base + 10 * minute });
    assert.equal(result.displayBars.length, 1);
    assert.equal(result.bars.length, 0);
    assert.equal(result.validation.blocked, true);
    assert.match(result.displayBars[0].exclusion, index === 0 ? /assente/ : /incompatibile/);
  }
});

test('un errore sui dettagli simbolo mantiene le quotazioni e ritenta il calendario in sola lettura', async () => {
  let clock = base, calls = 0, emit;
  const demo = createDemoSession(settings, { access: 'fixture', expiry: base + 20 * minute }, {
    now: () => clock, protocol({ onSpot }) {
      emit = onSpot;
      return { connected: true, connect() {}, close() {},
        async ask(operation) {
          if (operation === 'symbol') {
            if (++calls === 1) throw Object.assign(new Error('timeout'), { status: 504 });
            return { ctidTraderAccountId: 101, symbol: [{ ...schedule, scheduleTimeZone: 'Eastern Standard Time' }] };
          }
          return { accounts: { permissionScope: 'SCOPE_VIEW', ctidTraderAccount: [{ ctidTraderAccountId: 101 }] },
            symbols: { symbol: [light] }, assets: {}, trader: {} }[operation] ?? {};
        } };
    }
  });
  try {
    await demo.select(101);
    emit({ ctidTraderAccountId: 101, symbolId: 7, bid: 200040000, ask: 200060000, timestamp: base });
    const first = await demo.status();
    assert.equal(first.connected, true);
    assert.equal(first.symbols['XAU/USD'].calendarInfo.status, 'error');
    assert.equal(first.quotes['XAU/USD'].at, base);
    clock += 31_000;
    await demo.status();
    const next = await demo.status();
    assert.equal(next.symbols['XAU/USD'].calendar.zone, 'America/New_York');
    assert.equal(next.symbols['XAU/USD'].calendarInfo.status, 'ready');
    assert.equal(calls, 2);
  } finally { demo.close(); }
});

test('i sei timeframe cTrader rispettano chiusura e grace; la V3.11.1 senza calendario resta a 0 e il recupero completa il warm-up', async () => {
  const { createMultiData, ingestNative, dataStatus } = await import('../src/multi-timeframe/data.js');
  const { ingestOpeningMinutes, createOpeningBook } = await import('../src/price-action/opening-pulse.js');
  const { calendar } = symbolDetails({ scheduleTimeZone: 'UTC', schedule: [{ startSecond: 0, endSecond: 604800 }] }, light, new Map());
  const valid = { id: 'XAU/USD', market: 'fx', brokerSource: 'ctrader', brokerAccount: 101, brokerCalendar: calendar };
  const archive = createMultiData(valid);
  for (const [frame, step] of Object.entries(PERIOD_MS)) {
    const anchor = Math.floor(base / step) * step;
    const rows = Array.from({ length: 60 }, (_, index) => ({ ...raw, utcTimestampInMinutes: (anchor - (59 - index) * step) / minute }));
    const last = anchor + step;
    const client = createBrokerClient(async () => Response.json({ bars: decodeBars(rows, frame, 0, last) }));
    const previous = await client.read({ instrument: { ...valid, brokerCalendar: null }, frame, limit: 60, now: () => last });
    assert.equal(previous.bars.length, 0);
    const current = await client.read({ instrument: valid, frame, limit: 60, now: () => last });
    assert.equal(current.bars.length, 60);
    assert.equal(inspectBars(valid, frame, current.bars, last).confirmed.length, 59);
    assert.equal(inspectBars(valid, frame, current.bars, last + minute).confirmed.length, 60);
    if (frame === 'M1') {
      const book = createOpeningBook();
      ingestOpeningMinutes(book, current.bars, last);
      assert.equal(book.minutes[anchor], undefined);
      ingestOpeningMinutes(book, current.bars, last + minute);
      assert.equal(book.minutes[anchor].end, last);
    } else {
      const received = Math.max(archive.asOf + minute, last);
      ingestNative(archive, frame, { ...previous, requestedAt: received, observedAt: received });
      assert.equal(dataStatus(archive, frame, received).availableBars, 0);
      ingestNative(archive, frame, { ...current, requestedAt: received + minute, observedAt: received + minute });
      assert.equal(dataStatus(archive, frame, received + minute).availableBars, 60);
    }
  }
});

test('Strategy Lab e Replay condividono lo storico confermato; CSV mantiene il primo tick separato dal bucket', async () => {
  const { acquireSimulationHistory } = await import('../src/simulation/acquire.js');
  const { memoryHistoryCache } = await import('../src/simulation/history-cache.js');
  const { createSimulation, runComparison } = await import('../src/simulation/replay.js');
  const { historyCsv } = await import('../src/simulation/history.js');
  const { importCsv } = await import('../src/simulation/data.js');
  const { calendar } = symbolDetails({ scheduleTimeZone: 'UTC', schedule: [{ startSecond: 0, endSecond: 604800 }] }, light, new Map());
  const instrument = { id: 'XAU/USD', market: 'fx', brokerSource: 'ctrader', brokerAccount: 101, brokerCalendar: calendar };
  const options = { start: base, end: base + 60 * minute, frame: 'M5', variant: 'baseline', variants: ['baseline'], historical: true };
  const rawRows = Array.from({ length: 100 }, (_, index) => ({ ...raw, utcTimestampInMinutes: base / minute + (index - 85) * 5 + 2 }));
  const client = createBrokerClient(async url => {
    const params = new URL(url, 'https://test.invalid').searchParams;
    return Response.json({ bars: decodeBars(rawRows, 'M5', Number(params.get('from')), Number(params.get('before'))) });
  });
  const dataset = await acquireSimulationHistory({ ...client, sourceName: 'cTrader demo' }, instrument, options,
    { cache: memoryHistoryCache(), now: () => options.end + minute });
  assert.ok(dataset.series.M5.length >= 44);
  assert.ok(dataset.series.M5.every(bar => bar.availableAt === bar.end + minute));
  const csv = historyCsv(dataset, { ...options, frames: ['M5'] });
  const imported = importCsv(csv, instrument, 'M5', options.end + minute);
  assert.deepEqual(imported.series.M5.map(({ t, sourceAt }) => [t, sourceAt]), dataset.series.M5.map(({ t, sourceAt }) => [t, sourceAt]));
  const replay = createSimulation(dataset, options);
  while (replay.step()) { /* Advance on available candles only. */ }
  assert.equal(replay.report().processed, runComparison(dataset, options)[0].processed);
  assert.ok(replay.report().processed > 0);
});

test('H4 cTrader resta fresco fino alla prossima chiusura nella fase nativa del broker', async () => {
  const { createMultiData, ingestNative, dataStatus } = await import('../src/multi-timeframe/data.js');
  const duration = PERIOD_MS.H4, day = Date.parse('2026-03-16T00:00Z');
  const instrument = { id: 'XAU/USD', brokerSource: 'ctrader', brokerAccount: 101,
    brokerCalendar: { zone: 'UTC', schedule: [{ from: 0, to: 604800 }], holidays: [] } };
  const last = day + 60 * minute;
  const bars = Array.from({ length: 60 }, (_, i) => ({ t: last - (60 - i) * duration, end: last - (59 - i) * duration,
    o: 2000, h: 2001, l: 1999, c: 2000 }));
  const time = day + 4.5 * 60 * minute;
  const archive = createMultiData(instrument);
  ingestNative(archive, 'H4', { bars, requestedAt: last + minute, observedAt: last + minute });
  const result = dataStatus(archive, 'H4', time);
  assert.equal(result.status, 'ready');
  assert.equal(result.provider, 'cTrader demo');
  assert.equal(result.lastCloseAt, last);
  assert.equal(result.expectedCloseAt, last + duration);
  assert.equal(dataStatus(archive, 'H4', last + duration + minute).status, 'degraded');
});

test('la prossima chiusura cTrader salta le pause e riflette cambio di fuso D1 senza conferme anticipate', async () => {
  const { brokerNextClose } = await import('../src/broker/calendar.js');
  const time = Date.parse, calendar = { zone: 'America/New_York',
    schedule: [{ from: 0, to: 604800 }], holidays: [] };
  const instrument = { id: 'XAU/USD', brokerSource: 'ctrader', brokerAccount: 101, brokerCalendar: calendar };
  const start = time('2026-10-31T22:00Z'), nominal = start + PERIOD_MS.D1;
  const sample = t => ({ t, sourceAt: t, end: t + PERIOD_MS.D1, o: 2000, h: 2002, l: 1998, c: 2001 });
  const request = async (rows, at) => await createBrokerClient(async () => Response.json({ bars: rows }))
    .read({ instrument, frame: 'D1', limit: 3, now: () => at });
  const single = (await request([sample(start)], nominal + 2 * minute)).bars[0];
  assert.equal(single.end, time('2026-11-01T23:00Z'));
  assert.equal(inspectBars(instrument, 'D1', [single], nominal + 2 * minute).confirmed.length, 0);
  const next = time('2026-11-01T22:30Z');
  const both = (await request([sample(start), sample(next)], next + minute)).bars;
  assert.equal(both[0].end, next);
  assert.equal(both[0].closedByNextAt, next);
  assert.equal(inspectBars(instrument, 'D1', both, next).confirmed.length, 0);
  assert.deepEqual(inspectBars(instrument, 'D1', both, next + minute).confirmed, [both[0]]);
  const week = { zone: 'UTC', schedule: [{ from: 86400, to: 432000 }], holidays: [] };
  assert.equal(brokerNextClose(week, { end: time('2026-03-20T00:00Z') }, PERIOD_MS.H4, true), time('2026-03-23T04:00Z'));
});

test('migrazione temporale mantiene registri e M5; M1 si sincronizza senza ruoli decisionali', async () => {
  const { createMultiData, dataStatus, ingestNative, synchronizedFrames } = await import('../src/multi-timeframe/data.js');
  const { migrateBrokerTiming } = await import('../src/multi-timeframe/integration.js');
  const calendar = { zone: 'UTC', schedule: [{ from: 0, to: 604800 }], holidays: [] };
  const instrument = { id: 'XAU/USD', brokerSource: 'ctrader', brokerAccount: 101, brokerCalendar: calendar };
  const broker = createMultiData(instrument), twelve = createMultiData({ id: 'XAU/USD', market: 'metal' });
  const bar = decodeBars([raw], 'M1', base, base + 1)[0], at = bar.end + minute;
  delete broker.series.M1; // Existing V3.11.2 archive.
  ingestNative(broker, 'M1', { bars: [bar], requestedAt: at - 1, observedAt: at });
  assert.equal(dataStatus(broker, 'M1', at).lastCloseAt, null);
  ingestNative(broker, 'M1', { bars: [bar], requestedAt: at, observedAt: at });
  assert.equal(dataStatus(broker, 'M1', at).lastCloseAt, bar.end);
  assert.equal(dataStatus(twelve, 'M5', at).provider, 'Twelve Data');
  assert.equal(synchronizedFrames(broker, at).M1, undefined);
  const root = { multiTimeframe: { 'XAU/USD': broker }, operations: ['old'], positions: { saved: true } };
  broker.series.H4.native.push(bar);
  broker.series.M5.display = [bar];
  migrateBrokerTiming(root);
  assert.equal(broker.series.H4.native.length, 0);
  assert.deepEqual(broker.series.M5.display, [bar]);
  assert.deepEqual(root.operations, ['old']);
  assert.deepEqual(root.positions, { saved: true });
});

test('Strategy Lab conserva la prova della chiusura H4 tra pagine e la esporta con il CSV', async () => {
  const { collectHistoryFrame, memoryHistoryCache } = await import('../src/simulation/history-cache.js');
  const { createHistoricalQueue } = await import('../src/simulation/request-queue.js');
  const { historyCsv } = await import('../src/simulation/history.js');
  const { importCsv } = await import('../src/simulation/data.js');
  const instrument = { id: 'XAU/USD', brokerSource: 'ctrader', brokerAccount: 101, market: 'metal',
    brokerCalendar: { zone: 'UTC', schedule: [{ from: 0, to: 604800 }], holidays: [] } };
  const duration = PERIOD_MS.H4, first = base - 4 * duration, second = first + duration - 30 * minute;
  const times = [first, second, second + duration, second + 2 * duration];
  let calls = 0;
  const api = createBrokerClient(async url => {
    calls++;
    const params = new URL(url, 'https://test.invalid').searchParams, before = Number(params.get('before'));
    return Response.json({ bars: times.filter(t => t < before).slice(-3)
      .map(t => ({ t, sourceAt: t, end: t + duration, o: 2000, h: 2001, l: 1999, c: 2000 })) });
  });
  const end = times.at(-1) + duration + 2 * minute, now = () => end + minute;
  const cache = memoryHistoryCache(), queue = createHistoricalQueue(api, { now });
  const result = await collectHistoryFrame(queue, cache, instrument, 'H4', { from: first, end, now, reuse: true });
  assert.ok(calls >= 2);
  assert.equal(result.acquisition.issue, null);
  assert.equal(result.bars[0].end, second);
  assert.equal(result.bars[0].availableAt, second + minute);
  const csv = historyCsv({ instrument, source: 'cTrader demo storico', series: { H4: result.bars } }, { start: first, end, frames: ['H4'] });
  assert.deepEqual(importCsv(csv, instrument, 'H4', now()).series.H4, result.bars);
  const other = { ...instrument, brokerAccount: 102, brokerCalendar: { ...instrument.brokerCalendar, zone: 'Europe/Rome' } };
  const prior = calls;
  await collectHistoryFrame(queue, cache, other, 'H4', { from: first, end, now, reuse: true });
  assert.ok(calls > prior);
});

test('il riepilogo cTrader mostra traffico del gateway e pausa Open API, senza una quota Twelve Data', async () => {
  const { brokerBudgetSummary } = await import('../src/multi-timeframe/panel.js');
  const label = brokerBudgetSummary({ usedMinute: 4, pending: 2, spacingMs: 250, retryAt: base + 1000 }, base);
  assert.match(label, /4 richieste storiche/);
  assert.match(label, /2 in corso/);
  assert.match(label, /250 ms/);
  assert.match(label, /pausa Open API/);
  assert.doesNotMatch(label, /Twelve Data/);
});
