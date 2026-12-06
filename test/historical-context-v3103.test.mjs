import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { contextAvailability } from '../src/multi-timeframe/availability.js';
import { classifyFeedBars, frames, GRACE, instrumentFor, sessionExclusionCategory, tradingSession } from '../src/market.js';
import { SETUPS } from '../src/institutional/setups.js';
import { acquireSimulationHistory } from '../src/simulation/acquire.js';
import { fetchHistory } from '../src/simulation/data.js';
import { prepareHistoricalContext } from '../src/simulation/historical-context.js';
import { QUICK_FUSION, quickFusionCapital } from '../src/simulation/presets.js';
import { runComparison } from '../src/simulation/replay.js';
import { historyCsv } from '../src/simulation/history.js';

const instrument = instrumentFor('XAU/USD');
const start = Date.parse('2026-11-19T00:00:00Z');
const end = start + 210 * frames.M5.ms;
const seedFrom = start - 4 * frames.D1.ms;
const sample = { ...QUICK_FUSION, start, end, variants: [QUICK_FUSION.variant], historical: true,
  capital: quickFusionCapital(), captureHistory: true, researchEnabled: false };
const required = ['M5', 'H1', 'M15'];
function fixture() {
  let index = 0, close = 3_900, seed = 17;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const result = [];
  for (let t = seedFrom; t < end; t += frames.M5.ms) {
    if (!tradingSession(instrument, t)) continue;
    const phase = index++ % 36, scale = phase < 23 ? 3 : phase < 32 ? .26 : 6;
    const o = close, c = close += (rand() - .485) * scale;
    result.push({ t, sourceAt: t, end: t + frames.M5.ms, o, h: Math.max(o, c) + rand() * scale * .24,
      l: Math.min(o, c) - rand() * scale * .24, c, volume: 1 });
  }
  return result;
}
const source = fixture();
function budgetLimited() {
  const calls = [];
  const adapter = { async read(request) {
    calls.push(request.frame);
    if (request.frame !== 'M5') throw Object.assign(new Error('Budget analisi raggiunto'), { kind: 'budget' });
    return { bars: source.filter(bar => bar.t < request.before) };
  } };
  return { adapter, calls };
}

test('quota esaurita dopo M5 riproduce il vecchio zero; il nuovo percorso deriva M15 e H1 senza ulteriori crediti', async () => {
  const old = budgetLimited();
  const failed = await fetchHistory(old.adapter, instrument, required, { start, end, now: () => end });
  assert.ok(failed.series.M5.length > 0);
  assert.equal(failed.series.H1.length, 0);
  assert.match(failed.acquisition.M15.issue, /Non richiesto/);
  const oldReport = runComparison(failed, { ...sample, historical: false, lab: '' })[0];
  assert.equal(oldReport.decisionChecks, 0);
  assert.equal(oldReport.stats.final, 1_000);

  const fixed = budgetLimited();
  const dataset = await acquireSimulationHistory(fixed.adapter, instrument, sample, { now: () => end });
  const plan = prepareHistoricalContext(dataset, sample);
  assert.deepEqual(fixed.calls, ['M5']);
  assert.ok(plan.ready > 100);
  assert.equal(plan.stats.M15.native, 0);
  assert.ok(plan.stats.H1.warmup >= 44 && plan.stats.H1.aggregate > 0);
  const again = await acquireSimulationHistory(fixed.adapter, instrument, sample, { cached: dataset, now: () => end });
  assert.deepEqual(again.series, dataset.series);
  assert.deepEqual(fixed.calls, ['M5']);
});

test('la copertura insufficiente blocca il worker e una serie vuota resta richiedibile al retry', async () => {
  const insufficient = { instrument, series: { M5: source.slice(-28) }, warnings: ['H1: Budget analisi raggiunto'] };
  const failed = await executeWorker(insufficient, sample);
  assert.match(failed.error, /Backtest non avviato.*M5: copertura insufficiente.*H1:.*Budget analisi/);
  assert.equal(failed.results, undefined);
  const calls = [];
  const adapter = { async read({ frame }) {
    calls.push(frame);
    return { bars: frame === 'M5' ? source.slice(-28) : [] };
  } };
  const pending = await acquireSimulationHistory(adapter, instrument, sample, { now: () => end });
  await acquireSimulationHistory(adapter, instrument, sample, { now: () => end, cached: pending });
  assert.ok(calls.filter(frame => frame === 'H1').length >= 2);
  assert.ok(calls.filter(frame => frame === 'M15').length >= 2);
});

function executeWorker(dataset, options) {
  const target = new URL('../src/simulation/worker.js', import.meta.url).href;
  const worker = new Worker(`import { parentPort } from 'node:worker_threads';
    const listeners = [];
    globalThis.self = { addEventListener(_type, listener) { listeners.push(listener); },
      postMessage(value) { parentPort.postMessage(value); } };
    await import(${JSON.stringify(target)});
    parentPort.on('message', data => listeners.forEach(listener => listener({ data })));
  `, { eval: true, type: 'module' });
  return new Promise((resolve, reject) => {
    worker.on('error', reject);
    worker.on('message', message => {
      if (message.progress) return;
      resolve(message);
      void worker.terminate();
    });
    worker.postMessage({ dataset, options });
  });
}

test('worker: Fusion completa e tutti i setup isolati valutano MTF da M5 e auditano gli aggregati usati', async () => {
  const { adapter } = budgetLimited();
  const dataset = await acquireSimulationHistory(adapter, instrument, sample, { now: () => end });
  const { results, error } = await executeWorker(dataset, sample);
  assert.equal(error, undefined);
  assert.equal(results.length, 7);
  assert.equal(results[0].funnel.length, 6);
  assert.deepEqual(results.slice(1).map(item => item.variant.split('/').at(-1)), Object.keys(SETUPS));
  for (const result of results) {
    assert.ok(result.decisionChecks > 0);
    assert.ok(result.contexts.evaluated >= result.decisionChecks);
    assert.equal(result.contexts.valid + result.contexts.neutral, result.decisionChecks);
    assert.equal(result.timeframes.M15.source, 'aggregate');
    assert.equal(result.timeframes.H1.source, 'aggregate');
    assert.ok(result.funnel.every(row => row.evaluations > 0));
  }
  const csv = historyCsv(dataset, { start, end, frames: required }, results);
  assert.match(csv, /"used_aggregate","XAU\/USD","H1"/);
  assert.match(csv, /"used_aggregate","XAU\/USD","M15"/);
  assert.ok(results[0].history.every(({ bar, observedAt }) => observedAt >= bar.end + GRACE && observedAt >= bar.availableAt));
});

test('bucket incompleti o ritardati non saltano la conferma; il calendario distingue pausa, weekend e scostamento', () => {
  const t = start + 10 * frames.H1.ms;
  const rows = source.filter(bar => bar.t >= t && bar.t < t + 2 * frames.H1.ms);
  const late = t + 4 * frames.H1.ms;
  const altered = rows.filter(bar => bar.t !== t + 2 * frames.M5.ms).map(bar =>
    bar.t === t + frames.H1.ms ? { ...bar, availableAt: late } : bar);
  const plan = prepareHistoricalContext({ instrument, series: { M5: altered } }, { ...sample, end: late });
  assert.ok(!plan.series.H1.some(bar => bar.t === t));
  assert.equal(plan.series.H1[0].availableAt, late);
  const known = 'Candela fuori dalla sessione supportata';
  const date = '2026-11-26T';
  for (const [iso, category] of [[date + '22:15:00Z', 'pausa_giornaliera_New_York'],
    ['2026-11-28T15:15:00Z', 'chiusura_settimanale_New_York'], [date + '21:55:00Z', 'orario_supportato_da_verificare']]) {
    assert.equal(sessionExclusionCategory(instrument, Date.parse(iso), known), category);
  }
  const normalized = classifyFeedBars(['2026-11-26T21:55:00Z', '2026-11-26T22:15:00Z', '2026-11-28T15:15:00Z']
    .map(datetime => ({ datetime, open: 100, high: 102, low: 99, close: 101 })), instrument, 'M5', Date.parse('2026-12-01T00:00:00Z'));
  assert.equal(normalized.bars.length, 1);
  assert.equal(normalized.validation.displayOnly, 2);
  const state = { observedAt: t, roles: { structure: 'H1' }, direction: 'unknown',
    frames: { H1: { data: { status: 'warming' }, context: {} } }, confluence: { missing: ['H1'], majorConflict: false } };
  assert.equal(contextAvailability(state, t).kind, 'warming');
  state.confluence.missing = [];
  assert.equal(contextAvailability(state, t).kind, 'neutral');
  state.confluence.majorConflict = true;
  assert.equal(contextAvailability(state, t).kind, 'conflict');
});

test('quando M5 non basta per H1, richiede il nativo e mantiene M15 aggregato senza richieste aggiuntive', async () => {
  const calls = [];
  const observed = source.map(bar => ({ ...bar, availableAt: bar.end + GRACE }));
  const { aggregateBars } = await import('../src/multi-timeframe/aggregation.js');
  const nativeH1 = aggregateBars(instrument, 'M5', 'H1', observed, end).map(bar => ({ ...bar, sourceAt: bar.t }));
  const adapter = { async read({ frame, before }) {
    calls.push(frame);
    const lookup = frame === 'M5' ? source.slice(-276) : nativeH1;
    return { bars: lookup.filter(bar => bar.t < before) };
  } };
  const acquired = await acquireSimulationHistory(adapter, instrument, sample, { now: () => end });
  const plan = prepareHistoricalContext(acquired, sample);
  assert.ok(calls.includes('H1'));
  assert.ok(!calls.includes('M15'));
  assert.equal(plan.stats.H1.source, 'native');
  assert.equal(plan.stats.M15.source, 'aggregate');
  assert.ok(plan.ready > 0);
});
