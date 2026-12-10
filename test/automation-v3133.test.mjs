import test from 'node:test';
import assert from 'node:assert/strict';
import { costFingerprint, lastQuickResult, loadQuickProfile, quickPeriod, quickProfile, saveQuickProfile } from '../src/simulation/quick-profile.js';
import { connectSimulationBroker } from '../src/simulation/broker-ready.js';
import { createBrokerClient } from '../src/broker/client.js';
import { createHistoricalQueue } from '../src/simulation/request-queue.js';
import { acquireSimulationHistory } from '../src/simulation/acquire.js';
import { memoryHistoryCache } from '../src/simulation/history-cache.js';
import { runComparison } from '../src/simulation/replay.js';
import { quantitativeRank } from '../src/simulation/ranking.js';
import { frames } from '../src/market.js';

const start = Date.parse('2026-03-16T00:00Z'), day = frames.D1.ms;
const instrument = { id: 'XAU/USD', brokerSource: 'ctrader', brokerAccount: 3,
  brokerCalendar: { zone: 'UTC', schedule: [{ from: 0, to: 604800 }], holidays: [] } };

test('profilo iniziale, consenso versionato e capitale personalizzato restano persistenti senza credenziali', () => {
  const values = new Map(), storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const initial = loadQuickProfile(storage);
  assert.deepEqual([initial.instrument, initial.frame, initial.source, initial.threshold, initial.profile], ['XAU/USD', 'M5', 'ctrader', 80, 'scalping']);
  assert.deepEqual([initial.capital.initial, initial.capital.profiles.moderate, initial.capital.marginLimitPercent, initial.capital.compound], [1000, 1, 50, true]);
  const accepted = costFingerprint(initial);
  saveQuickProfile(storage, { ...initial, accepted, secret: 'private-test', capital: { ...initial.capital, initial: 250,
    profile: 'custom', profiles: { custom: .25 } } });
  const restored = loadQuickProfile(storage);
  assert.equal(restored.capital.profiles.custom, .25);
  assert.equal(restored.capital.initial, 250);
  assert.equal(costFingerprint(restored), accepted);
  for (const profile of [{ ...restored, source: 'twelve' }, { ...restored, fxMode: 'estimate' }, { ...restored, instrument: 'US100' }]) {
    assert.notEqual(costFingerprint(quickProfile(profile)), accepted);
  }
  assert.ok([...values.values()].every(value => !value.includes('private-test')));
  const summary = { label: 'Globale', instrument: 'XAU/USD', end: start, closed: 3, net: -2 };
  assert.deepEqual(lastQuickResult(storage, summary), summary);
  assert.deepEqual(lastQuickResult(storage), summary);
});

test('finestre automatiche UTC escludono oggi e impediscono la sovrapposizione della valutazione al campione già visto', () => {
  const now = Date.parse('2026-12-10T18:43Z');
  assert.deepEqual(quickPeriod({ now }), { start: '2026-11-26', end: '2026-12-09', validation: '' });
  assert.equal(quickPeriod({ holdout: true, now }).evaluationStart, '2026-12-05');
  assert.throws(() => quickPeriod({ holdout: true, now: Date.parse('2026-12-06') }), /troppo breve/);
});

test('ripristino broker attende un riavvio temporaneo e seleziona il conto demo autorizzato una sola volta', async () => {
  const responses = [
    { configured: true, authorized: true, error: 'Interruzione temporanea' },
    { configured: true, authorized: true, accounts: [{ id: 2 }, { id: 3 }] },
    { configured: true, authorized: true, connected: true, selected: 3 }
  ];
  const selected = [], waits = [], messages = [];
  const broker = { refresh: async () => responses.shift(), preferredAccount: () => 3,
    client: { select: async id => { selected.push(id); } } };
  const account = await connectSimulationBroker(broker, new AbortController().signal,
    message => messages.push(message), async ms => { waits.push(ms); });
  assert.equal(account, 3);
  assert.deepEqual(selected, [3]);
  assert.deepEqual(waits, [1000]);
  assert.equal(messages.length, 3);
});

test('revoca dialoga con il flusso OAuth esistente e la cancellazione interrompe il ripristino', async () => {
  const controller = new AbortController();
  const broker = { refresh: async () => ({ needsAuthorization: true }) };
  await assert.rejects(connectSimulationBroker(broker, controller.signal, () => {}), /Autorizzazione.*non recuperabile/);
  const blocking = { refresh: async () => { controller.abort(); return { configured: true }; } };
  await assert.rejects(connectSimulationBroker(blocking, controller.signal, () => {}), { name: 'AbortError' });
});

test('il browser accorpa le letture di stato concorrenti e recupera un HTTP 401 una sola volta', async () => {
  let specification = 0, status = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const broker = createBrokerClient(async url => {
    if (url.endsWith('status')) { status++; await gate; return Response.json({ authorized: true }); }
    if (++specification === 1) return Response.json({ code: 'BROKER_SESSION' }, { status: 401 });
    return Response.json({ contractSize: 100 });
  });
  const a = broker.status(), b = broker.status(), spec = broker.specification(instrument.id);
  assert.equal(a, b);
  release();
  assert.equal((await spec).contractSize, 100);
  assert.equal((await a).authorized, true);
  assert.ok(status <= 2);
  assert.equal(broker.requestCount, status + 2);
});

test('due corsie per i timeframe nativi rispettano il 429, riprovano il timeout e salvano il warm-up riutilizzabile', async () => {
  let active = 0, largest = 0, time = start, requests = 0;
  const attempts = new Map();
  const queue = createHistoricalQueue({ async read({ frame }) {
    largest = Math.max(largest, ++active);
    await Promise.resolve();
    active--;
    const attempt = (attempts.get(frame) ?? 0) + 1;
    attempts.set(frame, attempt);
    if (frame === 'M15' && attempt === 1) throw Object.assign(new Error('HTTP 429'), { status: 429, retryAt: time + 3000 });
    if (frame === 'H1' && attempt === 1) throw Object.assign(new Error('timeout'), { kind: 'timeout' });
    return frame;
  } }, { concurrency: 2, now: () => time, sleep: async ms => { time += ms; } });
  assert.deepEqual(await Promise.all(['M15', 'H1', 'M5'].map(frame => queue.read({ frame, instrument }))), ['M15', 'H1', 'M5']);
  assert.equal(largest, 2);
  assert.deepEqual([...attempts], [['M15', 2], ['H1', 2], ['M5', 1]]);

  const end = start + day, now = () => end + day, cache = memoryHistoryCache();
  const adapter = { sourceName: 'cTrader demo', async read({ frame, from, before }) {
    requests++;
    const step = frames[frame].ms, bars = [];
    for (let t = Math.ceil(from / step) * step; t + step <= before + 60_000; t += step) {
      bars.push({ t, sourceAt: t, end: t + step, o: 2300, h: 2301, l: 2299, c: 2300 });
    }
    return { bars };
  } };
  const options = { start, end, frame: 'M5', profile: 'scalping', variants: ['multi'] };
  const first = await acquireSimulationHistory(adapter, instrument, options, { cache, now });
  const cold = requests;
  const second = await acquireSimulationHistory(adapter, instrument, options, { cache, now });
  assert.ok(cold >= 3);
  assert.deepEqual(second.series, first.series);
  assert.equal(requests, cold);
});

test('il riuso della timeline e degli indicatori conserva integralmente i risultati di scenari separati', () => {
  const options = { start, end: start + 5 * frames.M5.ms, frame: 'M5', historical: true, variant: 'baseline',
    variants: ['baseline'], scenarios: [{ variant: 'baseline', threshold: 70 }, { variant: 'baseline', threshold: 90 }],
    captureHistory: true };
  const { ms } = frames.M5;
  const bars = Array.from({ length: 60 }, (_, i) => {
    const t = start + (i - 55) * ms, c = 2300 + Math.sin(i / 5);
    return { t, end: t + ms, o: c, h: c + 1, l: c - 1, c, availableAt: t + ms + 60_000 };
  });
  const dataset = { instrument, series: { M5: bars }, source: 'fixture' };
  const shared = runComparison(dataset, options);
  for (const [i, scenario] of options.scenarios.entries()) {
    const [separate] = runComparison(dataset, { ...options, scenarios: [scenario], captureHistory: i === 0 });
    assert.deepEqual(shared[i], separate);
  }
});

test('classifica descrittiva esclude campioni insufficienti e coperture discordanti', () => {
  const row = (variant, profit, processed = 200) => ({ variant, instrument: 'XAU/USD', frame: 'M5', start, end: start + day,
    source: 'fixture', processed, coverageComplete: true, decisionChecks: 5, threshold: 80,
    stats: { profit, maxDrawdownPercent: 3, expectancy: profit / 30, profitFactor: 1.4, count: 30 },
    analysis: { equityDays: [{ day: '2026-03-16', net: profit }] } });
  const partial = { ...row('partial', 99), coverageComplete: false };
  const sparse = row('sparse', 99);
  sparse.stats.insufficient = true;
  const [rank] = quantitativeRank([row('baseline', 10), row('trend', 15), row('discordante', 99, 199), partial, sparse]);
  assert.deepEqual(rank.rows.map(entry => entry.report.variant), ['trend', 'baseline']);
  assert.ok(!rank.comparables.includes('holdout') && !rank.comparables.includes('costSensitivity'));
});
