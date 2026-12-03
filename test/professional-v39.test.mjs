import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { moveViewport, visibleCandles } from '../src/chart-viewport.js';
import { applyOperatingProfile, operatingProfile } from '../src/capital/operating-profiles.js';
import { capitalSettings, createCapitalBook, allocateCapital } from '../src/capital/engine.js';
import { estimatePaperTrade, tradeTicket } from '../src/live/trade-ticket.js';
import { createBrowserPlatform, STORAGE_NAMES } from '../src/platform.js';
import { studyRuleConfiguration } from '../src/price-action/rule-config.js';
import { labScenarios, strategyExclusion } from '../src/simulation/lab.js';
import { runComparison } from '../src/simulation/replay.js';
import { configure, initialState, processBatch } from '../src/engine.js';
import { frames, GRACE, instrumentFor } from '../src/market.js';

const instrument = instrumentFor('XAU/USD');
const begin = Date.parse('2026-03-10T00:00Z');
const step = frames.M5.ms;
const fixture = () => {
  let seed = 1, close = 100;
  const bars = Array.from({ length: 250 }, (_, i) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const o = close;
    close += (seed / 2 ** 32 - .46) * 1.6;
    return { t: begin + i * step, end: begin + (i + 1) * step, o, h: Math.max(o, close) + .05,
      l: Math.min(o, close) - .05, c: close };
  });
  return { instrument, series: { M5: bars }, source: 'Test sintetico V3.9' };
};
const spec = { leverage: 20, minLot: .01, lotStep: .01, quoteToEur: .9, contractSize: 100, tickSize: .01,
  spreadTicks: 10, commissionPerLot: 2, slippageTicks: 2, overnightBps: 5 };
const options = { start: begin, end: begin + 251 * step, frame: 'M5', variants: ['baseline'], variant: 'baseline', threshold: 80 };
const settings = () => capitalSettings({ initial: 2500, brokers: { [instrument.id]: spec } });
const approximate = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, a + ' vs ' + b);

test('viewport ancora la cronologia agli istanti e segue automaticamente il mercato solo dal bordo destro', () => {
  const { series: { M5: bars } } = fixture();
  const original = { count: 40, rightAt: null };
  assert.deepEqual(visibleCandles(bars, original.count, original.rightAt), { start: 210, end: 250, count: 40, offset: 0 });
  const shifted = moveViewport(bars, original, { shift: -10 });
  assert.equal(shifted.rightAt, bars[239].t);
  const extended = [...bars, { t: bars.at(-1).t + step }];
  assert.equal(visibleCandles(extended, shifted.count, shifted.rightAt).end, 240);
  assert.equal(visibleCandles(extended, original.count, original.rightAt).end, 251);
  assert.equal(moveViewport(bars, shifted, { shift: 1000 }).rightAt, null);
  assert.equal(moveViewport(bars, original, { scale: .01, anchor: 1 }).count, 12);
  assert.equal(moveViewport(bars, shifted, { scale: 20 }).count, 180);
});

test('profili agiscono su ruoli e dimensionamento senza sovrascrivere strategia, soglie, capitale o posizioni', () => {
  const root = initialState();
  root.config.threshold = 90;
  root.decisionMode = 'experimental';
  root.experimentalRisk = { minimumScore: 80 };
  root.paperCapital = { enabled: false, settings: settings(), book: createCapitalBook(2500) };
  root.positions[instrument.id] = { id: 'existing', direction: 1, risk: { stop: 10 }, capitalPlan: { initialRisk: 20 } };
  const existing = structuredClone(root.positions);
  applyOperatingProfile(root, 'aggressive-scalping', {}, begin);
  assert.equal(root.multiProfile, 'scalping');
  assert.equal(root.paperCapital.settings.profile, 'scalping');
  assert.equal(root.paperCapital.settings.profiles.scalping, 5);
  assert.equal(root.paperCapital.enabled, false);
  assert.equal(root.paperCapital.book.initial, 2500);
  assert.deepEqual(root.positions, existing);
  assert.equal(root.config.threshold, 90);
  assert.equal(root.experimentalRisk.minimumScore, 80);
  assert.equal(root.decisionMode, 'experimental');
  const reloaded = structuredClone(root);
  applyOperatingProfile(reloaded, 'custom', { timeframes: 'intraday', risk: 'conservative' }, begin + 1);
  assert.equal(reloaded.paperCapital.settings.profile, 'conservative');
  assert.equal(reloaded.decisionSince, begin + 1);
  assert.throws(() => operatingProfile('custom', { risk: 'unknown' }), RangeError);
});

test('ticket monetario usa lotto, costi e cambio congelati e separa stima e allocazione', () => {
  const paper = { settings: settings(), enabled: true, book: createCapitalBook(2500) };
  const position = { id: 'p', instrument: instrument.id, frame: 'M5', direction: 1, reference: 100, atr: 2, signalAt: begin };
  const mark = { type: 'BUY', reference: 100, score: 80 };
  const before = tradeTicket({ instrument: instrument.id, position, mark, paper, fallbackName: 'baseline' });
  assert.equal(before.name, 'Core Momentum');
  assert.equal(before.stop, 97);
  assert.equal(before.target, 106);
  assert.equal(before.estimated, true);
  assert.ok(before.lots > 0 && before.risk > 0);
  const plan = estimatePaperTrade(paper, position);
  const stop = 97 - spec.tickSize * (spec.spreadTicks / 2 + spec.slippageTicks);
  const exit = 106 - spec.tickSize * (spec.spreadTicks / 2 + spec.slippageTicks);
  approximate(before.risk, (plan.entryPrice - stop) * 90 * plan.lots + 4 * plan.lots);
  approximate(before.projected, (exit - plan.entryPrice) * 90 * plan.lots - 4 * plan.lots);
  approximate(before.ratio, before.projected / before.risk);
  Object.assign(position, { entry: { at: begin, price: 99 }, stop: 95, target: 107 });
  allocateCapital(paper.book, position, begin, paper.settings);
  const live = tradeTicket({ instrument: instrument.id, position, mark, paper, fallbackName: 'baseline' });
  paper.settings = capitalSettings({ ...paper.settings, brokers: { [instrument.id]: { ...spec, quoteToEur: 1.4 } } });
  assert.deepEqual(tradeTicket({ instrument: instrument.id, position, mark, paper, fallbackName: 'baseline' }), live);
  assert.equal(live.estimated, false);
  assert.equal(tradeTicket({ instrument: instrument.id, best: { score: 50 }, fallbackName: 'baseline' }).risk, null);
});

test('Strategy Lab esegue scenari fissi, espone motivi e preserva opzioni e dataset originali', () => {
  const data = fixture(), original = structuredClone(data);
  const thresholds = runComparison(data, { ...options, lab: 'thresholds' });
  assert.deepEqual(thresholds.map(row => row.labLabel), ['Soglia 70', 'Soglia 80', 'Soglia 90']);
  assert.ok(thresholds.every(row => Object.keys(row.entryChecks).length > 0));
  for (const [index, threshold] of [70, 80, 90].entries()) assert.ok(thresholds[index].trades.every(trade => trade.score >= threshold));
  const baseline = runComparison(data, options)[0];
  const { labLabel, ...compare80 } = thresholds[1];
  assert.deepEqual(compare80, baseline);
  for (const candle of data.series.M5) candle.spreadTicks = 10;
  const costs = runComparison(data, { ...options, lab: 'costs', capital: settings(), researchEnabled: false });
  assert.deepEqual(costs.map(row => row.labLabel), ['Costi ×1', 'Costi ×0,5', 'Costi ×1,5']);
  for (const [i, factor] of [1, .5, 1.5].entries()) {
    assert.ok(costs[i].trades.length > 0);
    assert.ok(costs[i].trades.every(trade => trade.spec.spreadTicks === 10 * factor && trade.exitSpreadTicks === 10 * factor));
  }
  assert.ok(data.series.M5.every(row => row.spreadTicks === 10));
  assert.deepEqual(data.series.M5.map(({ spreadTicks, ...row }) => row), original.series.M5);
  assert.equal(labScenarios({ ...options, lab: 'costs', costs: { capital: 100, spreadBps: 12 } })[2].costs.spreadBps, 18);
  const entries = {};
  strategyExclusion(entries, { id: 'trend', status: 'excluded', reason: 'Dati confermati insufficienti: H4 (test)' });
  assert.deepEqual(entries, { trend: { 'Dati confermati insufficienti': 1 } });
});

test('osservatore delle decisioni non modifica il risultato live né raddoppia le valutazioni a parità di candela', () => {
  const left = initialState(), right = initialState(), calls = [];
  configure(left, { enabled: true }, begin - 1);
  configure(right, { enabled: true }, begin - 1);
  for (const row of fixture().series.M5) {
    const input = { instrument, frame: 'M5', observedAt: row.end + GRACE, bars: [row] };
    processBatch(left, input);
    processBatch(right, { ...input, onEntryCheck: (code, bar) => calls.push([code, bar.t]) });
    processBatch(right, { ...input, onEntryCheck: () => { throw Error('Duplicazione'); } });
  }
  assert.deepEqual(right, left);
  assert.equal(new Set(calls.map(([, t]) => t)).size, calls.length);
  assert.ok(calls.some(([code]) => code === 'entered'));
});

test('adattatori browser isolano la chiave V2 e mappano il ciclo di vita, i moduli incompleti restano osservativi', () => {
  const local = new Map([[STORAGE_NAMES.standalone.key, 'v2-fixture']]);
  const events = new Map();
  const host = { navigator: { onLine: true }, localStorage: {
    getItem: key => local.get(key), setItem: (key, value) => local.set(key, value), removeItem: key => local.delete(key)
  }};
  const subscribe = (name, handler) => events.set(name, handler);
  const unsubscribe = name => events.delete(name);
  host.addEventListener = subscribe;
  host.removeEventListener = unsubscribe;
  host.document = { hidden: false, addEventListener: subscribe, removeEventListener: unsubscribe };
  const browser = createBrowserPlatform('preview', host);
  browser.writeKey('new-fixture');
  assert.equal(browser.readKey(), 'new-fixture');
  assert.equal(local.get(STORAGE_NAMES.standalone.key), 'v2-fixture');
  const lifecycle = [];
  const dispose = browser.lifecycle({ pause: () => lifecycle.push('pause'), offline: () => lifecycle.push('offline'),
    resume: () => lifecycle.push('resume') });
  host.document.hidden = true;
  events.get('visibilitychange')();
  events.get('offline')();
  events.get('pageshow')({ persisted: true });
  assert.deepEqual(lifecycle, ['pause', 'offline', 'resume']);
  dispose();
  assert.equal(events.size, 0);
  browser.writeKey('');
  assert.equal(browser.readKey(), '');
  for (const id of ['structure-flow', 'opening-pulse']) {
    const config = studyRuleConfiguration(id, { executionEnabled: true, reference: '  specifica futura  ' });
    assert.equal(config.executionEnabled, false);
    assert.equal(config.reference, 'specifica futura');
    assert.equal(config.schemaVersion, 1);
  }
});

test('il documento limita connessioni e script, e il campo chiave è oscurato', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /Content-Security-Policy/);
  assert.match(html, /script-src 'self'/);
  assert.match(html, /connect-src 'self' https:\/\/api\.twelvedata\.com/);
  assert.match(html, /name="credential" type="password"/);
});

test('il recupero di una serie priva di cursore ignora stop e target anteriori all’ingresso persistito', () => {
  const state = initialState();
  const entryAt = begin + 3 * step;
  state.positions[instrument.id] = { id: 'legacy', instrument: instrument.id, frame: 'M5',
    status: 'open', strategyVersion: 'v2-baseline/3.1', direction: 1, entry: { at: entryAt, price: 100 }, stop: 95, target: 110 };
  const make = (i, o, h, l) => ({ t: begin + i * step, end: begin + (i + 1) * step, o, h, l, c: o });
  const historical = [make(0, 100, 102, 90), make(1, 120, 122, 119), make(2, 100, 103, 97)];
  processBatch(state, { instrument, frame: 'M5', observedAt: entryAt + GRACE, bars: historical });
  assert.equal(state.positions[instrument.id].id, 'legacy');
  assert.equal(state.signals.length, 0);
  processBatch(state, { instrument, frame: 'M5', observedAt: entryAt + step + GRACE, bars: [make(3, 100, 111, 97)] });
  assert.equal(state.positions[instrument.id], undefined);
  assert.equal(state.signals[0].reason, 'TARGET');
  assert.equal(state.signals[0].candleAt, entryAt);
});
