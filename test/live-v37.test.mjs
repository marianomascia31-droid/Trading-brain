import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { join, relative, sep } from 'node:path';
import { readFile, readdir } from 'node:fs/promises';
import { configure, initialState, processBatch } from '../src/engine.js';
import { capitalSettings, createCapitalBook, allocateCapital, markCapital } from '../src/capital/engine.js';
import { configurePaperCapital, paperCapitalHooks } from '../src/capital/paper.js';
import { observeDay, recordDailyClose } from '../src/capital/daily.js';
import { resolveRoles } from '../src/multi-timeframe/analysis.js';
import { createBudget, reserveRequest } from '../src/multi-timeframe/budget.js';
import { createMultiData, ingestNative } from '../src/multi-timeframe/data.js';
import { frames, GRACE, MINUTE, instrumentFor } from '../src/market.js';
import { operationalTrigger, planLiveRequests, requestIsDue, scannerSettings, monitoringStatus, monitorRecovery } from '../src/live/scheduler.js';
import { baselineObservation, describeScanner, radarObservation } from '../src/live/scanner.js';
import { assessAllocation, marginAssessment, paperAllocationSettings, portfolioRisk, queueStopOut, riskGuardSettings } from '../src/live/risk-guard.js';
import { alertText, claimLocalAlerts, dailyAlerts, feedAlert, localAlertAdapter, radarAlerts, remoteAlertAdapter, tradeAlert } from '../src/live/alerts.js';
import { dailyDashboard } from '../src/live/dashboard.js';

const at = Date.parse('2026-03-10T12:00Z');
const empty = () => initialState();
const scanner = scannerSettings({ watch: ['SPY', 'QQQ', 'EUR/USD'], priority: ['SPY'], entries: true, frame: 'H1', enabledAt: at });
const XAU = instrumentFor('XAU/USD');
const spec = { leverage: 20, contractSize: 1, minLot: 1, lotStep: 1, tickSize: .01, tickValue: 0, quoteToEur: 1 };
const settings = capitalSettings({ initial: 250, mode: 'lots', fixedLots: 10, brokers: { 'XAU/USD': spec, SPY: spec, QQQ: spec } });
const position = (id, instrument, time = at) => ({ id, instrument, frame: 'M15', status: 'open', direction: 1,
  entry: { at: time, price: 100 }, stop: 95, target: 110, atr: 3, reference: 100 });
const bar = (symbol, time, price = 100) => ({ t: time, end: time + frames[symbol].ms, o: price, h: price + 1,
  l: price - 1, c: price });
const roles = resolveRoles('scalping');
const choose = root => ({ root, selected: 'XAU/USD', frame: 'M15', trigger: 'M5', roles, visible: true, historical: false });

test('scanner deduplica la serie, assegna la riserva alle posizioni e ruota gli strumenti con priorità configurata', () => {
  const root = { ...empty(), scanner, positions: { SPY: position('one', 'SPY'), 'XAU/USD': position('two', 'XAU/USD') } };
  const cycles = Array.from({ length: 4 }, (_, cursor) => planLiveRequests({ ...choose(root), cursor }));
  assert.deepEqual(cycles[0].rows.slice(0, 2).map(row => [row.instrument, row.priority]),
    [['SPY', 'operational'], ['XAU/USD', 'operational']]);
  assert.deepEqual(cycles.map(plan => plan.rows.find(row => row.instrument !== 'XAU/USD' && row.priority === 'analysis').instrument),
    ['SPY', 'QQQ', 'EUR/USD', 'SPY']);
  assert.equal(new Set(cycles[0].rows.map(row => row.instrument + '|' + row.frame)).size, cycles[0].rows.length);
  assert.deepEqual(cycles[0].rows.filter(row => row.priority === 'operational').map(row => row.instrument), ['SPY', 'XAU/USD']);
  const passive = { ...empty(), scanner: { ...scanner, entries: false } };
  assert.equal(planLiveRequests(choose(passive)).rows.find(row => row.instrument === 'SPY' && row.frame === 'M5').process, false);
  assert.equal(operationalTrigger(root, 'QQQ', 'XAU/USD', 'M15', null, true), 'H1');
  assert.equal(operationalTrigger(root, 'QQQ', 'XAU/USD', 'M5', 'M5', true), 'M5');
  assert.equal(operationalTrigger(passive, 'QQQ', 'XAU/USD', 'M5', 'M5', true), null);
  assert.equal(operationalTrigger(root, 'QQQ', 'XAU/USD', 'M5', 'M5', false), null);
  assert.throws(() => scannerSettings({ frame: 'M2' }), RangeError);
});

test('budget scanner protetto, una richiesta di uscita usa l’ultima unità riservata', () => {
  const budget = createBudget();
  budget.config = { perMinute: 4, perDay: 4, reserve: 1 };
  const root = { ...empty(), scanner };
  const plan = planLiveRequests(choose(root));
  assert.ok(plan.rows.length > 4);
  for (const [i, task] of plan.rows.slice(0, 3).entries()) assert.equal(reserveRequest(budget, at + i, task.priority), null);
  assert.match(reserveRequest(budget, at + 3, plan.rows[3].priority).reason, /riserva/);
  const positionPlan = planLiveRequests(choose({ ...root, positions: { SPY: position('one', 'SPY') } }));
  assert.equal(reserveRequest(budget, at + 4, positionPlan.rows[0].priority), null);
  assert.match(reserveRequest(budget, at + 5, 'operational').reason, /al minuto/);
});

test('modalità storiche e pagina nascosta mantengono le serie di uscita e sospendono gli ingressi', () => {
  const root = { ...empty(), scanner, positions: { SPY: { ...position('one', 'SPY'), risk: {}, setup: { roles } } } };
  const historical = planLiveRequests({ ...choose(root), historical: true });
  assert.equal(historical.rows[0].instrument, 'SPY');
  assert.equal(historical.rows[0].priority, 'operational');
  assert.ok(historical.rows.length > 1 && historical.rows.every(row => row.instrument === 'SPY'));
  assert.ok(historical.rows.slice(1).every(row => !row.process));
  const hidden = planLiveRequests({ ...choose(root), visible: false });
  assert.deepEqual(hidden.rows.map(row => [row.instrument, row.frame]), [['SPY', 'M15']]);
  assert.equal(planLiveRequests(choose({ ...root, positions: {} })).rows.some(row => row.instrument === 'QQQ'), false);
  assert.deepEqual(monitorRecovery(at, at + 12 * MINUTE), { from: at, resumedAt: at + 12 * MINUTE, durationMs: 12 * MINUTE });
  assert.equal(monitoringStatus({ now: at, online: false, key: true, storage: true, lastCycle: at }).status, 'offline');
  assert.equal(monitoringStatus({ now: at + 8 * MINUTE, online: true, key: true, storage: true, lastCycle: at }).interrupted, true);
});

test('scanner distingue prezzo non operativo, assenza di dati e un segnale realmente presente', () => {
  const root = empty();
  root.multiTimeframe = { [XAU.id]: createMultiData(XAU) };
  assert.equal(describeScanner(root, XAU.id, 'M15', 'M5', false, at).state, 'WAIT');
  assert.equal(describeScanner(root, XAU.id, 'M15', 'M5', false, at).price, null);
  const candle = bar('M15', at - frames.M15.ms);
  const observation = at + GRACE;
  ingestNative(root.multiTimeframe[XAU.id], 'M15', { bars: [], displayBars: [{ ...candle, displayOnly: true }],
    observedAt: observation, requestedAt: observation, validation: { blocked: true } });
  const result = describeScanner(root, XAU.id, 'M15', 'M5', false, observation);
  assert.equal(result.price, candle.c);
  assert.equal(result.displayOnly, true);
  assert.equal(result.state, 'WAIT');
  const filled = position('one', XAU.id);
  root.positions[XAU.id] = filled;
  root.signals.push({ id: 'one:BUY', positionId: 'one', instrument: XAU.id, type: 'BUY', score: 90, frame: 'M15' });
  assert.equal(describeScanner(root, XAU.id, 'M15', 'M5', false, observation).state, 'BUY');
  assert.equal(describeScanner(root, XAU.id, 'M15', 'M5', false, observation).score, 90);
  assert.equal(baselineObservation([candle], 80), null);
});

test('radar causale: evidenze, livelli e invalidazione senza creare eventi BUY/SELL', () => {
  const trend = { regime: 'up', trend: 'up', volatility: { atr: 1 }, momentum: { direction: 'up' },
    structure: { internal: { high: { price: 101 }, low: { price: 98 }, breaks: [] }, external: {} }, patterns: [], patternHistory: [],
    levels: { previousHigh: 103, previousLow: 95, supports: [], resistances: [] } };
  const snapshot = (time, price) => {
    const data = { status: 'ready', lastPrice: price, lastCloseAt: time - GRACE };
    return { observedAt: time, direction: 'up', profile: 'scalping', roles: { structure: 'H1', trigger: 'M5' },
      frames: { H1: { data, context: { ...trend, asOf: time } }, M5: { data, context: { ...trend, asOf: time } } }, levels: [],
      confluence: { missing: [], directional: 'aligned', defense: { price: 97 } } };
  };
  const options = { enabledStrategies: ['trend'] };
  const result = radarObservation(snapshot(at, 100), null, options);
  assert.equal(result.state, 'forming');
  assert.equal(result.setup.evidence.level, 101);
  assert.ok(result.setup.evidence.satisfied.length > 1);
  assert.match(result.setup.evidence.missing[0], /BOS/);
  assert.match(result.setup.invalidation, /pivot/);
  assert.equal(radarObservation(snapshot(at, 100), result, options), null);
  assert.equal(radarObservation(snapshot(at + 5 * MINUTE, 97), result, options).state, 'invalidated');
  const root = empty();
  radarAlerts(root, XAU.id, result);
  assert.equal(root.signals.length, 0);
});

test('avvisi operativi deduplicati, score e riferimenti anche sul CLOSE con stop / target', () => {
  const root = { ...empty(), alertPreferences: { local: true, types: ['buy', 'close', 'stop', 'target'] } };
  const p = position('one', XAU.id);
  const buy = { id: 'one:BUY', type: 'BUY', positionId: p.id, instrument: XAU.id, frame: 'M15',
    observedAt: at, score: 80, reference: 100, reason: 'Baseline' };
  const exit = { ...buy, id: 'one:CLOSE', type: 'CLOSE', observedAt: at + 1, score: null, reason: 'STOP_GAP', execution: 90 };
  root.signals.push(buy, exit);
  const first = tradeAlert(root, buy, p, { initialRisk: 25 });
  assert.equal(first.reference, 100);
  assert.equal(tradeAlert(root, buy, p, {}), null);
  p.capitalPlan = { initialRisk: 25 };
  const closed = tradeAlert(root, exit, p);
  assert.equal(closed.type, 'stop');
  assert.equal(closed.score, 80);
  assert.equal(closed.exit, 90);
  assert.match(alertText(closed, String).body, /Rif. 100.*SL 95.*TP 110.*80\/100.*25.00/);
  assert.equal(tradeAlert(root, exit, p), null);
  const restored = structuredClone(root);
  assert.deepEqual(claimLocalAlerts(restored, at + 2).map(item => item.id), [buy.id, exit.id]);
  assert.deepEqual(claimLocalAlerts(structuredClone(restored), at + 2), []);
  assert.deepEqual(claimLocalAlerts(structuredClone(root), at + 10 * MINUTE), []);
  assert.equal(tradeAlert(root, { ...exit, id: 'other', reason: 'STOP_OUT' }, p).type, 'close');
  assert.equal(tradeAlert(root, { ...exit, id: 'target', reason: 'TARGET_GAP' }, p).type, 'target');
});

test('episodi feed/radar e limiti giornalieri distaccano nuovi eventi dalle notifiche duplicate', () => {
  const root = { ...empty(), alertPreferences: { types: ['feed', 'forming', 'invalidated', 'goal', 'loss'] } };
  feedAlert(root, XAU.id, 'M5', 'degraded', 'price stale', at);
  feedAlert(root, XAU.id, 'M5', 'degraded', 'price stale', at + 1);
  feedAlert(root, XAU.id, 'M5', 'ready', 'feed ok', at + 2);
  feedAlert(root, XAU.id, 'M5', 'unavailable', 'offline', at + 3);
  assert.equal(root.liveAlerts.events.length, 2);
  const idea = { strategyId: 'trend', name: 'Trend', frame: 'M5', direction: 1, anchor: 95 };
  const observation = { state: 'forming', setup: idea, candidates: [idea], observedAt: at + 4, candleCloseAt: at };
  radarAlerts(root, XAU.id, observation);
  radarAlerts(root, XAU.id, { ...observation, candleCloseAt: at + 5, candidates: [{ ...idea, anchor: 96 }] });
  radarAlerts(root, XAU.id, { ...observation, state: 'invalidated', candidates: [], observedAt: at + 6, candleCloseAt: at + 5 });
  assert.equal(root.liveAlerts.events.filter(item => item.type === 'forming').length, 1);
  assert.equal(root.liveAlerts.events.filter(item => item.type === 'invalidated').length, 1);
  configurePaperCapital(root, true, { ...settings, daily: { target: 30, lossLimit: 20 } });
  const day = observeDay(root.paperCapital.book, at);
  recordDailyClose(day, 40);
  dailyAlerts(root, at + 1);
  dailyAlerts(root, at + 2);
  recordDailyClose(day, -80);
  dailyAlerts(root, at + 3);
  assert.deepEqual(root.liveAlerts.events.slice(0, 2).map(item => item.type), ['loss', 'goal']);
  assert.equal(root.liveAlerts.events.filter(item => item.type === 'goal').length, 1);
});

test('adattatori locali senza dispositivi reali, Web Push e Telegram inattivi senza backend', async () => {
  const notifications = [];
  const local = localAlertAdapter({ Notification: { permission: 'granted' }, navigator: { serviceWorker: {
    getRegistration: async () => ({ active: true, showNotification: async (...args) => { notifications.push(args); } })
  } } });
  assert.ok(local.available());
  const event = { type: 'feed', id: 'feed-id', instrument: 'SPY', at };
  await local.send(event);
  assert.equal(notifications[0][1].tag, 'feed-id');
  for (const channel of ['web-push', 'telegram']) {
    assert.equal(remoteAlertAdapter(channel).available(), false);
    await assert.rejects(() => remoteAlertAdapter(channel).send(event), /backend/);
    const remote = remoteAlertAdapter(channel, async event => event.title);
    assert.ok(remote.available());
    assert.match(await remote.send(event), /SPY/);
  }
});

test('Risk Guard impedisce superamenti su due posizioni e gruppi senza assumere correlazioni', () => {
  const book = createCapitalBook(250);
  const first = allocateCapital(book, position('one', XAU.id), at, settings).trade;
  const second = { ...first, id: 'two', instrument: 'SPY', direction: -1 };
  assert.equal(first.initialRisk, 50);
  assert.equal(portfolioRisk(book), 50);
  assert.match(assessAllocation(book, second, riskGuardSettings({ maxRisk: 75 }), at), /complessivo/);
  const guard = riskGuardSettings({ maxRisk: 120, groups: [{ name: 'Gruppo configurato',
    instruments: [XAU.id, 'SPY'], limit: 90 }] });
  assert.match(assessAllocation(book, second, guard, at), /correlata/);
  assert.equal(assessAllocation(book, { ...second, instrument: 'QQQ' }, guard, at), null);
  assert.throws(() => riskGuardSettings({ marginCall: 100, stopOut: 120 }), RangeError);
  assert.throws(() => riskGuardSettings({ groups: [{ name: 'Sconosciuto', instruments: ['fake', 'SPY'], limit: 10 }] }), RangeError);
  const advanced = paperAllocationSettings({ ...settings, daily: { target: 30, lossLimit: 50, maxTrades: 1 } },
    riskGuardSettings({ enforceDailyLoss: false, enforceDailyTrades: false }));
  assert.deepEqual(advanced.daily, { target: 30, lossLimit: 0, maxTrades: 0 });
});

test('contabilità paper blocca la seconda allocazione senza duplicare la posizione tecnica e preserva IndexedDB serializzabile', () => {
  const root = empty();
  configurePaperCapital(root, true, settings);
  root.riskGuard = riskGuardSettings({ maxRisk: 75 });
  const a = position('one', XAU.id), b = position('two', 'SPY');
  root.positions = { [XAU.id]: a, SPY: b };
  paperCapitalHooks(root).onFill(a, {}, at);
  paperCapitalHooks(root).onFill(b, {}, at);
  assert.equal(a.capitalStatus, 'allocated');
  assert.equal(b.capitalStatus, 'denied');
  assert.match(b.capitalReason, /complessivo/);
  assert.deepEqual(Object.keys(root.paperCapital.book.open), ['one']);
  const restored = structuredClone(root);
  assert.equal(restored.riskGuard.maxRisk, 75);
  assert.equal(restored.positions.SPY.capitalStatus, 'denied');
  assert.equal(portfolioRisk(restored.paperCapital.book), 50);
});

test('margin call e stop-out richiedono mark affidabili; eventuale chiusura solo alla prima apertura successiva', () => {
  const root = empty();
  configurePaperCapital(root, true, settings);
  const a = position('one', XAU.id), b = position('two', 'SPY');
  root.positions = { [XAU.id]: a, SPY: b };
  const book = root.paperCapital.book;
  const aTrade = allocateCapital(book, a, at, settings).trade;
  const bTrade = allocateCapital(book, b, at, settings).trade;
  assert.ok(aTrade && bTrade);
  root.riskGuard = riskGuardSettings({ marginCall: 180, stopOut: 120, maxMarkAgeMinutes: 2 });
  markCapital(book, 'one', 91, at + MINUTE, {}, at + MINUTE);
  assert.equal(marginAssessment(book, root.riskGuard, at + MINUTE, () => false).state, 'unverified');
  assert.equal(marginAssessment(book, root.riskGuard, at + MINUTE).state, 'marginCall');
  assert.match(assessAllocation(book, { ...aTrade, id: 'three' }, root.riskGuard, at + MINUTE), /margine/);
  markCapital(book, 'two', 95, at + 2 * MINUTE, {}, at + 2 * MINUTE);
  const now = at + 2 * MINUTE;
  assert.equal(marginAssessment(book, root.riskGuard, now).state, 'stopOut');
  assert.equal(marginAssessment(book, root.riskGuard, at + 5 * MINUTE).state, 'unverified');
  queueStopOut(root, now, () => true);
  assert.deepEqual(a.exitIntent, { reason: 'STOP_OUT', observedAt: now, reference: 91, score: null });
  queueStopOut(root, now + 1, () => true);
  assert.equal(b.exitIntent, undefined);
  // A queued exit may not use the already open candle. Protective levels retain their precedence.
  const historyBars = [bar('M15', at), bar('M15', at + frames.M15.ms)];
  const closeAt = historyBars[1].end + GRACE;
  processBatch(root, { instrument: XAU, frame: 'M15', bars: historyBars, observedAt: closeAt, allowEntries: false,
    ...paperCapitalHooks(root) });
  assert.equal(root.operations.at(-1).exit.reason, 'STOP_OUT');
  assert.equal(root.operations.at(-1).exit.at, historyBars[1].t);
  assert.equal(Object.keys(root.paperCapital.book.open).length, 1);
});

test('dashboard somma rischio e P&L corrente, obiettivo e perdita intragiornaliera nello stesso conto', () => {
  const root = empty();
  configurePaperCapital(root, true, { ...settings, daily: { target: 50, lossLimit: 30 } });
  const book = root.paperCapital.book;
  const day = observeDay(book, at);
  recordDailyClose(day, -22);
  recordDailyClose(day, 47);
  book.balance += 25;
  allocateCapital(book, position('a', XAU.id), at, root.paperCapital.settings);
  markCapital(book, 'a', 102, at + 1);
  const d = dailyDashboard(root.paperCapital, undefined, at + 1, XAU.id);
  assert.equal(d.dayInitial, 250);
  assert.equal(d.realized, 25);
  assert.equal(d.unrealized, 20);
  assert.equal(d.targetProgress, 50);
  assert.equal(d.worstRealized, -22);
  assert.equal(d.risk, 50);
  assert.equal(d.used, 50);
  assert.equal(d.free, 225);
  assert.equal(d.configured, true);
  assert.equal(dailyDashboard(root.paperCapital, undefined, at, 'EUR/USD').configured, false);
});

test('pacchetto PWA relativo e cache con versione e inventario completo', async () => {
  const root = new URL('../', import.meta.url);
  const raw = await readFile(new URL('pwa-assets.js', root), 'utf8');
  const expected = new Set(['./index.html', './manifest.webmanifest', './mobile.css']);
  for (const folder of ['src', 'icons']) {
    for (const entry of await readdir(new URL(folder + '/', root), { withFileTypes: true, recursive: true })) {
      if (entry.isFile()) expected.add('./' + relative(fileURLToPath(root), join(entry.parentPath, entry.name)).split(sep).join('/'));
    }
  }
  assert.deepEqual(new Set([...raw.matchAll(/'([.][/][^']+)'/g)].map(match => match[1])), expected);
  const pkg = JSON.parse(await readFile(new URL('package.json', root), 'utf8'));
  assert.ok(raw.includes(pkg.version));
  const manifest = JSON.parse(await readFile(new URL('manifest.webmanifest', root), 'utf8'));
  assert.equal(manifest.scope, './');
  assert.equal(manifest.start_url, './');
  for (const icon of manifest.icons) {
    const data = await readFile(new URL(icon.src, root));
    const [width, height] = icon.sizes.split('x').map(Number);
    assert.deepEqual([data.readUInt32BE(16), data.readUInt32BE(20)], [width, height]);
  }
});

test('il browser che riprende evita ingressi retroattivi e il motore conserva le uscite', () => {
  const root = empty();
  const interval = frames.M15.ms;
  const strategy = { warmup: 1, version: 'test-resume', evaluate: () => ({ atr: 1,
    buy: { direction: 1, score: 90, contributions: [] }, sell: { direction: -1, score: 0, contributions: [] } }) };
  configure(root, { enabled: true }, at - 1);
  processBatch(root, { instrument: XAU, frame: 'M15', bars: [bar('M15', at)], observedAt: at + interval + GRACE, strategy });
  const spy = instrumentFor('SPY');
  const open = Date.parse('2026-03-10T14:00Z');
  const running = position('spy', 'SPY', open);
  root.positions.SPY = running;
  processBatch(root, { instrument: spy, frame: 'M15', bars: [bar('M15', open, 94)],
    observedAt: open + interval + GRACE, allowEntries: false });
  assert.equal(root.operations.at(-1).exit.reason, 'STOP_GAP');
  const resume = at + 2 * interval + GRACE;
  processBatch(root, { instrument: XAU, frame: 'M15', bars: [bar('M15', at + interval)], observedAt: resume,
    entryAfter: resume, strategy });
  assert.equal(root.positions[XAU.id], undefined);
  const third = bar('M15', at + 2 * interval);
  processBatch(root, { instrument: XAU, frame: 'M15', bars: [third], observedAt: third.end + GRACE, entryAfter: resume, strategy });
  assert.equal(root.positions[XAU.id].status, 'pending');
});

test('uno strumento con serie fresca e mercato chiuso non spreca un turno di quota', () => {
  const spy = instrumentFor('SPY');
  const archive = createMultiData(spy), end = Date.parse('2026-03-10T20:00Z');
  const duration = frames.M15.ms;
  const now = end + 2 * MINUTE;
  const task = { instrument: spy.id, frame: 'M15', process: false };
  const last = bar('M15', end - duration);
  ingestNative(archive, 'M15', { bars: [last], observedAt: now, requestedAt: now });
  const root = { ...empty(), multiTimeframe: { SPY: archive } };
  assert.equal(requestIsDue(root, task, now + 5 * MINUTE, true), false);
  assert.equal(requestIsDue(root, { ...task, process: true }, now + 5 * MINUTE, false), true);
  assert.equal(requestIsDue(root, task, end + 19 * 60 * MINUTE, false), true);
});
