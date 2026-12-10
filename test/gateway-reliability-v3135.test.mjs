import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createBrokerServer } from '../broker/server.js';
import { createDemoSession, exchangeToken } from '../broker/session.js';
import { createBrokerClient } from '../src/broker/client.js';
import { connectSimulationBroker } from '../src/simulation/broker-ready.js';
import { createHistoricalQueue } from '../src/simulation/request-queue.js';

test('Render risponde con una pagina di risveglio: attende healthz prima di ripristinare il conto', async () => {
  const calls = [], delays = [], texts = [];
  let wake = 0, status = 0;
  const client = createBrokerClient(async (path, request) => {
    calls.push(path);
    if (path === '/healthz') {
      assert.equal(request.credentials, 'omit');
      if (++wake < 3) return new Response('Waking', { status: 503 });
      return Response.json({ ok: true });
    }
    assert.equal(request.headers.Prefer, 'respond-async');
    if (++status === 1) return Response.json({ configured: true, authorized: true, connected: false, phase: 'oauth' });
    return Response.json({ configured: true, authorized: true, connected: true, selected: 101, phase: 'ready' });
  });
  const result = await connectSimulationBroker({ client, refresh: client.status }, new AbortController().signal,
    line => texts.push(line), async ms => { delays.push(ms); });
  assert.equal(result, 101);
  assert.deepEqual(calls, ['/healthz', '/healthz', '/healthz', '/api/broker/status', '/api/broker/status']);
  assert.deepEqual(delays, [1000, 2000, 1000]);
  assert.ok(texts.some(line => line.includes('Rinnovo OAuth cTrader')));
});

test('status risponde durante OAuth e WebSocket e completa un solo ripristino', async () => {
  let releaseOAuth, releaseSocket, renewed = 0, connected = false;
  const oauthGate = new Promise(resolve => { releaseOAuth = resolve; });
  const socketGate = new Promise(resolve => { releaseSocket = resolve; });
  const events = [];
  const session = createDemoSession({ allowed: new Set([101]), symbols: {} }, { access: 'fixture', expiry: 0 }, {
    selected: 101,
    diagnostic: event => events.push(event),
    async refresh() { renewed++; await oauthGate; return { access: 'second-fixture', expiry: Date.now() + 1_000_000 }; },
    protocol: () => ({
      get connected() { return connected; },
      async connect() { await socketGate; connected = true; },
      close() { connected = false; },
      async ask(type) {
        if (type === 'accounts') return { permissionScope: 'SCOPE_VIEW', ctidTraderAccount: [{ ctidTraderAccountId: 101 }] };
        return {};
      }
    })
  });
  try {
    assert.equal((await session.status({ deferred: true })).connected, false);
    assert.equal((await session.status({ deferred: true })).phase, 'oauth');
    assert.equal(renewed, 1);
    releaseOAuth();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal((await session.status({ deferred: true })).phase, 'websocket');
    releaseSocket();
    await new Promise(resolve => setImmediate(resolve));
    const status = await session.status({ deferred: true });
    assert.equal(status.connected, true);
    assert.equal(status.selected, 101);
    assert.equal(renewed, 1);
    assert.deepEqual(events.map(event => event.next), ['oauth', 'websocket', 'authorization', 'metadata', 'ready']);
    assert.doesNotMatch(JSON.stringify(events), /fixture|101/);
  } finally { session.close(); }
});

test('OAuth temporaneamente indisponibile rimane recuperabile e separato dalla revoca', async () => {
  for (const [response, code] of [[Response.json({}, { status: 503 }), 'BROKER_OAUTH'],
    [Response.json({ error: 'invalid_grant' }, { status: 400 }), 'BROKER_REAUTH']]) {
    await assert.rejects(exchangeToken({ clientId: 'fixture', clientSecret: 'fixture' },
      { grant_type: 'refresh_token', refresh_token: 'fixture' }, async () => response), { code });
  }
});

test('la coda recupera lo stesso intervallo dopo la perdita del gateway senza riavviare il backtest', async () => {
  const trace = [], request = { frame: 'D1', from: 400, before: 600, signal: new AbortController().signal };
  let initial = true;
  const queue = createHistoricalQueue({ async read({ frame, from, before }) {
    trace.push([frame, from, before]);
    if (initial) { initial = false; throw Object.assign(new Error('Gateway indisponibile'), { kind: 'network' }); }
    return { bars: [] };
  } }, { async recover(error, signal) {
    assert.equal(signal, request.signal);
    trace.push(error.kind);
  } });
  assert.deepEqual(await queue.read(request), { bars: [] });
  assert.deepEqual(trace, [['D1', 400, 600], 'network', ['D1', 400, 600]]);
});

test('annullare durante il risveglio ferma il ripristino e non effettua richieste di sessione', async () => {
  const controller = new AbortController();
  const broker = { client: { async health() { controller.abort(); throw new Error('offline'); } },
    refresh() { assert.fail('Lettura sessione dopo cancellazione'); } };
  await assert.rejects(connectSimulationBroker(broker, controller.signal, () => {}), { name: 'AbortError' });
});

test('un timeout Open API sui dati mantiene la politica di retry dei dati', async () => {
  let reads = 0, clock = 0;
  const queue = createHistoricalQueue({ async read() {
    if (++reads === 1) throw Object.assign(new Error('Open API'), { kind: 'timeout', code: 'BROKER_TIMEOUT' });
    return { bars: [] };
  } }, { recover() { assert.fail('Un timeout Open API non impone un nuovo OAuth'); },
    now: () => clock, sleep: async duration => { clock += duration; } });
  assert.deepEqual(await queue.read({ frame: 'M5' }), { bars: [] });
  assert.equal(clock, 1000);
});

test('il gateway espone lo stato differito dopo Upstash e registra fasi senza identificativi', async t => {
  const events = [], modes = [];
  const server = createBrokerServer({ enabled: true, origin: 'http://127.0.0.1' }, {
    vault: {
      browserId: value => value === 'test-cookie' ? 'fixture-id' : null,
      read: async () => ({ tokens: { access: 'fixture-access' }, selected: 101 }),
      touch: async () => true,
      browserCookie: () => 'test-cookie'
    },
    diagnostic: event => events.push(event),
    sessionFactory: () => ({
      async status({ deferred }) { modes.push(deferred); return { connected: false, phase: 'authorization' }; },
      close() {}
    })
  });
  t.after(() => server.close());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/broker/status', {
    headers: { Cookie: 'tb_broker=test-cookie', Prefer: 'respond-async' }
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { configured: true, authorized: true, connected: false,
    phase: 'authorization', persistent: true });
  assert.deepEqual(modes, [true]);
  assert.equal(events[0].phase, 'vault');
  assert.equal(events[0].outcome, 'restored');
  assert.doesNotMatch(JSON.stringify(events), /fixture|cookie|101/);
});
