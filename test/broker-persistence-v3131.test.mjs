import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createBrokerServer, readSettings } from '../broker/server.js';
import { createDemoSession } from '../broker/session.js';
import { createSessionVault, newSessionId } from '../broker/vault.js';
import { createBrokerClient } from '../src/broker/client.js';
import { createBrowserPlatform } from '../src/platform.js';

const settings = readSettings({
  CTRADER_APP_ORIGIN: 'https://trading.example.test',
  CTRADER_CLIENT_ID: 'fixture-client', CTRADER_CLIENT_SECRET: 'fixture-secret',
  CTRADER_DEMO_ACCOUNTS: '101,102'
});
const config = { url: 'https://fixture.upstash.io', token: 'fixture-redis', namespace: 'test',
  key: Buffer.alloc(32, 99) };
const offline = () => Response.json({ error: 'fixture-secret' }, { status: 503 });
function redis() {
  const values = new Map(), requests = [];
  let unavailable = false, loseCommitResponse = false;
  return { values, requests, stop: value => { unavailable = value; }, loseCommit: () => { loseCommitResponse = true; },
    async fetch(_url, { method, headers, body }) {
      assert.equal(method, 'POST');
      assert.equal(headers.Authorization, 'Bearer fixture-redis');
      if (unavailable) return offline();
      const [command, key, value, ...args] = JSON.parse(body);
      requests.push(command);
      let result;
      if (command === 'SET') {
        result = values.has(key) && args.includes('NX') ? null : 'OK';
        if (result === 'OK') values.set(key, value);
      } else if (command === 'GET') result = values.get(key) ?? null;
      else if (command === 'EXPIRE') result = Number(values.has(key));
      else if (command === 'EVAL' && value === 1) {
        const [lock, lease] = args;
        result = Number(values.get(lock) === lease && values.delete(lock));
      } else if (command === 'EVAL' && value === 2) {
        const [record, lock, lease, before, after] = args;
        result = Number(values.get(lock) === lease && values.get(record) === before);
        if (result) {
          if (after) values.set(record, after); else values.delete(record);
          if (loseCommitResponse) { loseCommitResponse = false; return offline(); }
        }
      } else throw new Error('Comando inatteso');
      return Response.json({ result });
    }
  };
}

test('cassaforte AES-GCM, cookie opaco firmato, lock tra istanze, scrittura senza risposta e manomissione', async () => {
  const backend = redis(), first = createSessionVault(config, backend.fetch), restarted = createSessionVault(config, backend.fetch);
  const id = newSessionId(), cookie = first.browserCookie(id);
  assert.equal(restarted.browserId(cookie), id);
  assert.equal(restarted.browserId(cookie + 'x'), null);
  const initial = { tokens: { access: 'raw-access-fixture', refresh: 'raw-refresh-fixture', expiry: 10 }, selected: 101 };
  await first.create(id, initial);
  assert.deepEqual(await restarted.read(id), initial);
  assert.doesNotMatch(JSON.stringify([...backend.values]), /raw-access|raw-refresh/);
  let release, locked;
  const entered = new Promise(resolve => { locked = resolve; }), gate = new Promise(resolve => { release = resolve; });
  backend.loseCommit();
  const write = first.update(id, async saved => { locked(); await gate; return { ...saved, selected: 102 }; });
  await entered;
  await assert.rejects(restarted.update(id, () => { throw new Error('never authorized'); }), { code: 'BROKER_STORE' });
  release();
  assert.equal((await write).selected, 102);
  assert.equal((await restarted.read(id)).selected, 102);
  const [storageKey, ciphertext] = [...backend.values][0];
  const parts = ciphertext.split('.');
  parts[2] = (parts[2][0] === 'A' ? 'B' : 'A') + parts[2].slice(1);
  backend.values.set(storageKey, parts.join('.'));
  await assert.rejects(restarted.read(id), { code: 'BROKER_STORE' });
});

test('configurazione vault all-or-nothing, HTTPS e chiave a 32 byte', () => {
  const env = {
    CTRADER_APP_ORIGIN: settings.origin, CTRADER_CLIENT_ID: settings.clientId, CTRADER_CLIENT_SECRET: settings.clientSecret,
    CTRADER_DEMO_ACCOUNTS: '101', CTRADER_VAULT_URL: config.url, CTRADER_VAULT_TOKEN: config.token,
    CTRADER_VAULT_KEY: config.key.toString('base64url')
  };
  assert.equal(readSettings(env).persistence.key.length, 32);
  assert.throws(() => readSettings({ ...env, CTRADER_VAULT_URL: 'https://fixture.upstash.io.evil.test' }), /HTTPS Upstash/);
  assert.throws(() => readSettings({ ...env, CTRADER_VAULT_KEY: '' }), /CTRADER_VAULT_KEY/);
  assert.deepEqual(readSettings({ ...env, CTRADER_ENABLED: 'false' }), { enabled: false });
});

test('il segreto generato da Render apre il vault dopo il riavvio e il formato Base64URL conserva le chiavi preesistenti', async () => {
  const env = {
    CTRADER_APP_ORIGIN: settings.origin, CTRADER_CLIENT_ID: settings.clientId, CTRADER_CLIENT_SECRET: settings.clientSecret,
    CTRADER_DEMO_ACCOUNTS: '101', CTRADER_VAULT_URL: config.url, CTRADER_VAULT_TOKEN: config.token
  };
  const secret = 'N5iA9tLm4Ye7Gb2QpS3Uf6Dx8CzRv1Hk';
  const render = readSettings({ ...env, CTRADER_VAULT_KEY: secret }).persistence;
  const legacy = readSettings({ ...env, CTRADER_VAULT_KEY: config.key.toString('base64url') }).persistence;
  assert.deepEqual(render.key, Buffer.from(secret, 'ascii'));
  assert.deepEqual(legacy.key, config.key);
  for (const invalid of [secret.slice(1), secret + 'Z', secret.slice(1) + '-', '!'.repeat(43)]) {
    assert.throws(() => readSettings({ ...env, CTRADER_VAULT_KEY: invalid }), /CTRADER_VAULT_KEY casuale/);
  }
  const backend = redis();
  const id = newSessionId(), otherId = newSessionId(), record = { selected: 101, tokens: { refresh: 'fixture' } };
  const before = createSessionVault({ ...legacy, key: config.key }, backend.fetch);
  await before.create(id, record);
  const upgraded = createSessionVault(legacy, backend.fetch);
  assert.equal(upgraded.browserId(before.browserCookie(id)), id);
  assert.deepEqual(await upgraded.read(id), record);

  const firstRender = createSessionVault(render, backend.fetch);
  await firstRender.create(otherId, record);
  const restarted = createSessionVault(readSettings({ ...env, CTRADER_VAULT_KEY: secret }).persistence, backend.fetch);
  assert.equal(restarted.browserId(firstRender.browserCookie(otherId)), otherId);
  assert.deepEqual(await restarted.read(otherId), record);
  assert.equal(upgraded.browserId(firstRender.browserCookie(otherId)), null);
  await assert.rejects(() => upgraded.read(otherId), { code: 'BROKER_STORE' });
});

test('gateway riparte con conto selezionato, ruota i token una volta, recupera accesso scaduto e richiede login solo dopo revoca', async t => {
  const backend = redis();
  let rotated = 0, rejectedAccess = false, revoked = false, clock = Date.now();
  const accounts = { permissionScope: 'SCOPE_VIEW', ctidTraderAccount: [{ ctidTraderAccountId: 101 }, { ctidTraderAccountId: 102 }] };
  const fullSymbol = { symbolId: 7, digits: 2, scheduleTimeZone: 'UTC', schedule: [{ startSecond: 0, endSecond: 604800 }] };
  const tokenExchange = async endpoint => {
    const refresh = endpoint.searchParams.get('refresh_token');
    if (refresh === null) return Response.json({ accessToken: 'access-0', refreshToken: 'refresh-0', expiresIn: 1000 });
    assert.equal(refresh, 'refresh-' + rotated);
    if (revoked) return Response.json({ errorCode: 'invalid_grant' }, { status: 400 });
    rotated++;
    return Response.json({ accessToken: 'access-' + rotated, refreshToken: 'refresh-' + rotated, expiresIn: 1e6 });
  };
  function sessionFactory(accountSettings, tokens, options) {
    return createDemoSession(accountSettings, tokens, { ...options, now: () => clock, protocol: () => {
      let connected = false;
      return { get connected() { return connected; }, connect() { connected = true; }, close() { connected = false; },
        async ask(operation, args) {
          if (operation === 'accounts') return accounts;
          if (operation === 'symbols') return { symbol: [{ symbolId: 7, symbolName: 'XAUUSD' }] };
          if (operation === 'symbol') return { ctidTraderAccountId: args.ctidTraderAccountId, symbol: [fullSymbol] };
          if (operation === 'bars') {
            if (rejectedAccess) { rejectedAccess = false; throw Object.assign(new Error('scaduto'), { code: 'BROKER_ACCESS' }); }
            return { ctidTraderAccountId: args.ctidTraderAccountId, symbolId: 7, period: 'M5', trendbar: [] };
          }
          return {};
        }
      };
    } });
  }
  async function start() {
    const instance = createBrokerServer(settings, { vault: createSessionVault(config, backend.fetch), fetcher: tokenExchange, sessionFactory });
    instance.listen(0, '127.0.0.1');
    await once(instance, 'listening');
    t.after(() => instance.close());
    const base = 'http://127.0.0.1:' + instance.address().port + '/api/broker/';
    return { close: () => new Promise(resolve => instance.close(resolve)), call(path, cookie, options = {}) {
      return fetch(base + path, { redirect: 'manual', ...options, headers: { Origin: settings.origin, ...(cookie ? { Cookie: cookie } : {}) } });
    } };
  }
  const first = await start();
  const connect = await first.call('connect', undefined, { method: 'POST' });
  const state = new URL((await connect.json()).authorize).searchParams.get('state');
  const callback = await first.call('callback?code=fixture&state=' + state, connect.headers.getSetCookie()[0].split(';')[0]);
  assert.equal(callback.headers.get('location'), '/?broker=connected');
  const sessionCookie = callback.headers.getSetCookie().find(s => s.includes('tb_broker='));
  assert.match(sessionCookie, /HttpOnly; SameSite=Lax; Max-Age=15552000; Secure/);
  assert.doesNotMatch(sessionCookie, /access-0|refresh-0/);
  const cookie = sessionCookie.split(';')[0];
  assert.equal((await first.call('account?id=102', cookie, { method: 'POST' })).status, 200);
  await first.close();

  backend.stop(true);
  const restarted = await start();
  const unavailable = await restarted.call('status', cookie);
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).code, 'BROKER_STORE');
  // A signed cookie without its MAC must not consume requests or authorize an account.
  const calls = backend.requests.length;
  assert.equal((await (await restarted.call('status', cookie + 'a')).json()).authorized, false);
  assert.equal(backend.requests.length, calls);
  backend.stop(false);
  clock += 1_200_000;
  await Promise.all([restarted.call('status', cookie), restarted.call('status', cookie)]);
  const status = await (await restarted.call('status', cookie)).json();
  assert.equal(status.authorized, true);
  assert.equal(status.selected, 102);
  assert.equal(rotated, 1);
  const bars = 'bars?symbol=XAU%2FUSD&frame=M5&limit=2&account=102';
  rejectedAccess = true;
  assert.equal((await restarted.call(bars, cookie)).status, 200);
  assert.equal(rotated, 2);
  assert.doesNotMatch(JSON.stringify([...backend.values]), /access-2|refresh-2/);

  revoked = true;
  rejectedAccess = true;
  const invalid = await restarted.call(bars, cookie);
  assert.equal(invalid.status, 401);
  assert.equal((await invalid.json()).code, 'BROKER_REAUTH');
  await restarted.close();
  const afterRevocation = await start();
  assert.equal((await (await afterRevocation.call('status', cookie)).json()).needsAuthorization, true);
});

test('client riprova una sola lettura dopo HTTP 401 e conserva la selezione del provider', async () => {
  const seen = [];
  const client = createBrokerClient(async path => {
    const action = path.split('/').at(-1).split('?')[0]; seen.push(action);
    if (action === 'status') return Response.json({ authorized: true, connected: true });
    if (seen.length === 1) return Response.json({ code: 'BROKER_SESSION' }, { status: 401 });
    return Response.json({ instrument: 'XAU/USD' });
  });
  assert.equal((await client.specification('XAU/USD')).instrument, 'XAU/USD');
  assert.deepEqual(seen, ['spec', 'status', 'spec']);
});

test('Aggiorna applicazione attiva il worker e ricarica senza cancellare le preferenze', async () => {
  const worker = new EventTarget();
  let updates = 0, reloads = 0, sent;
  const reg = { waiting: null, async update() {
    updates++;
    this.waiting = { postMessage(message) { sent = message; worker.controller = {}; worker.dispatchEvent(new Event('controllerchange')); } };
  } };
  const pref = new Map();
  const browser = { navigator: { serviceWorker: worker }, location: { reload() { reloads++; } },
    localStorage: { getItem: key => pref.get(key), setItem: (key, value) => pref.set(key, value) } };
  const platform = createBrowserPlatform('standalone', browser);
  platform.writeMarketSource('ctrader', 102);
  platform.writeKey('keep-twelve');
  assert.equal(await platform.applyUpdate(reg), true);
  assert.deepEqual(sent, { type: 'activate-release' });
  assert.equal(updates, 1);
  assert.equal(reloads, 1);
  assert.equal(platform.readMarketSource().account, 102);
  assert.equal(platform.readKey(), 'keep-twelve');
});

test('dopo la sospensione del collegamento il socket ripristina lo stesso conto senza OAuth manuale', async () => {
  let suspend, connections = 0, selected = 0;
  const session = createDemoSession(settings, { access: 'fixture', refresh: 'fixture', expiry: Date.now() + 1_000_000 }, {
    selected: 101, refresh: async () => { throw new Error('Il token valido non va ruotato'); },
    protocol({ onDisconnect }) {
      let connected = false;
      suspend = () => { connected = false; onDisconnect(); };
      return { get connected() { return connected; }, connect() { connected = true; connections++; },
        close() { connected = false; },
        async ask(operation, args) {
          if (operation === 'accounts') return { permissionScope: 'SCOPE_VIEW', ctidTraderAccount: [{ ctidTraderAccountId: 101 }] };
          if (operation === 'account') { assert.equal(args.ctidTraderAccountId, 101); selected++; }
          if (operation === 'symbols') return { symbol: [] };
          return {};
        }
      };
    }
  });
  try {
    assert.equal((await session.status()).selected, 101);
    suspend();
    assert.equal((await session.status()).connected, false);
    await new Promise(resolve => setTimeout(resolve, 1100));
    const status = await session.status();
    assert.equal(status.connected, true);
    assert.equal(status.selected, 101);
    assert.equal(status.needsAuthorization, false);
    assert.equal(connections, 2);
    assert.equal(selected, 2);
  } finally { session.close(); }
});
