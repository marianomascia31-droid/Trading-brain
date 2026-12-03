import test from 'node:test';
import assert from 'node:assert/strict';
import { createStructureTrack, ingestStructure, createStructureFlow, transitionStructure } from '../src/price-action/structure-flow.js';
import { createOpeningBook, ingestOpeningMinutes, nextOpeningRequest, normalizeOpeningMinutes, openingContext,
  openingSettings, openingWindows, recordOpeningEntry } from '../src/price-action/opening-pulse.js';
import { createPriceStudy, observeStructureStudy, planStructuralRisk, priceStudyContext, studyLines } from '../src/price-action/modules.js';
import { strategyLabel, strategyReason, variantLabel } from '../src/strategies/names.js';
import { evaluateDecision } from '../src/strategies/decision.js';
import { strategies } from '../src/strategies/registry.js';
import { createTwelveDataAdapter } from '../src/feed.js';
import { createBudget, createBudgetedAdapter } from '../src/multi-timeframe/budget.js';
import { createMultiData, ingestNative } from '../src/multi-timeframe/data.js';
import { frames, GRACE, MINUTE, instrumentFor } from '../src/market.js';
import { ALL_VARIANTS, importCsv, simulationFrames, VARIANTS } from '../src/simulation/data.js';
import { createSimulation, runComparison, runValidation } from '../src/simulation/replay.js';
import { fillEntry } from '../src/positions.js';
import { alertText } from '../src/live/alerts.js';

const XAU = instrumentFor('XAU/USD'), SPY = instrumentFor('SPY');
const stamp = text => Date.parse(text + 'Z');
const at = stamp('2026-03-10T07:00');
const bar = (t, duration, c) => ({ t, end: t + duration, o: c, h: c + 0.4, l: c - 0.4, c });
const bars = [100, 102, 105, 102, 101, 106.5, 105.6, 107, 104].map((c, i) => bar(at + i * frames.M5.ms, frames.M5.ms, c));
const minutes = window => [0, 1, 2].map(i => bar(window.start + i * MINUTE, MINUTE, 100 + i));
const finish = replay => { while (replay.step()) {} return replay.report(); };

test('nomenclatura nuova anche per storico legacy, ID e contratti precedenti conservati', () => {
  const aliases = { baseline: 'Core Momentum', trend: 'Trend Flow', pullback: 'Trend Recovery', breakout: 'Level Break',
    reversal: 'Structure Shift', range: 'Range Edge', 'compression-breakout': 'Volatility Release' };
  const display = Object.fromEntries(ALL_VARIANTS);
  for (const [id, label] of Object.entries(aliases)) assert.equal(display[id], label);
  assert.equal(strategyLabel('Baseline V2'), aliases.baseline);
  assert.equal(strategyReason('Precedenza al setup Trend Following'), 'Precedenza al setup Trend Flow');
  assert.match(variantLabel('baseline-spread', 'Baseline · filtro spread/stop'), /^Core Momentum/);
  assert.match(alertText({ type: 'buy', strategy: 'Trend Following', at }, String).body, /^Trend Flow/);
  assert.deepEqual(VARIANTS.slice(0, 7).map(([id]) => id), Object.keys(aliases));
  assert.equal(strategies.length, 6);
  assert.ok(strategies.every(strategy => strategy.version === strategy.id + '/1.0'));
});

test('Swing e rottura causali, ritracciamento osservativo e reazione su barra distinta', () => {
  const track = createStructureTrack();
  for (let i = 0; i < 4; i++) ingestStructure(track, bars.slice(0, i + 1), bars[i].end);
  assert.equal(track.levels.internal.high, null);
  ingestStructure(track, bars.slice(0, 5), bars[4].end);
  assert.equal(track.levels.internal.high.pivotAt, bars[2].t);
  assert.equal(track.levels.internal.high.confirmedAt, bars[4].end);
  assert.equal(track.flow.phase, 'search');
  ingestStructure(track, [bars[5]], bars[5].end - 1);
  assert.equal(track.flow.phase, 'search');
  const delayed = { ...bars[5], availableAt: bars[5].end + MINUTE };
  ingestStructure(track, [delayed], bars[5].end);
  assert.equal(track.flow.phase, 'search');
  ingestStructure(track, [delayed], delayed.availableAt);
  assert.equal(track.flow.phase, 'broken');
  assert.equal(track.flow.broken.observedAt, delayed.availableAt);
  ingestStructure(track, [bars[6]], bars[6].end);
  assert.equal(track.flow.phase, 'awaitingRetracement');
  assert.equal(track.flow.touch.confirmedAt, bars[6].end);
  assert.equal(track.flow.resumption, null);
  ingestStructure(track, [bars[7]], bars[7].end);
  assert.equal(track.flow.resumption.confirmedAt, bars[7].end);
  assert.equal(track.flow.phase, 'awaitingRetracement');
  const copy = structuredClone(track);
  ingestStructure(copy, bars, bars.at(-1).end);
  assert.deepEqual(copy.flow, track.flow);
});

test('macchina a stati completa con evidenze esplicite, transizioni fuori ordine e invalidazioni', () => {
  let flow = createStructureFlow();
  const event = (type, clock, fields) => ({ type, observedAt: at + clock, confirmedAt: at + clock, ...fields });
  flow = transitionStructure(flow, event('break', 0, { id: 'BOS/1', direction: 1, price: 99 }));
  const skip = transitionStructure(flow, event('triggerConfirmed', 1, { validated: true, ruleVersion: 'test/1' }));
  assert.equal(skip, flow);
  flow = transitionStructure(flow, event('track', 1));
  assert.equal(transitionStructure(flow, event('retracementConfirmed', 2, {})), flow);
  const old = transitionStructure(flow, { ...event('retracementConfirmed', 2), confirmedAt: at, validated: true, ruleVersion: 'test/1' });
  assert.equal(old, flow);
  const invalid = transitionStructure(flow, event('invalidate', 2, { reason: 'livello invalidato dalla regola di test' }));
  assert.equal(invalid.phase, 'closed');
  assert.match(invalid.invalidation, /livello/);
  for (const [i, command] of ['retracementConfirmed', 'armTrigger', 'triggerConfirmed', 'positionOpened', 'positionClosed'].entries()) {
    flow = transitionStructure(flow, event(command, i + 2, { validated: true, ruleVersion: 'test/1' }));
  }
  assert.deepEqual(flow.history.map(item => item.phase), ['broken', 'awaitingRetracement', 'retraced',
    'awaitingTrigger', 'confirmed', 'virtual', 'closed']);
  assert.ok(flow.history.slice(2).every(item => item.ruleVersion === 'test/1'));
});

test('una lacuna azzera i pivot riutilizzabili e invalida l’osservazione, senza generare CLOSE', () => {
  const track = createStructureTrack();
  ingestStructure(track, bars.slice(0, 7), bars[6].end);
  assert.equal(track.flow.phase, 'awaitingRetracement');
  ingestStructure(track, [bars[8]], bars[8].end, { gap: (end, next) => end !== next });
  assert.equal(track.flow.phase, 'closed');
  assert.equal(track.levels.internal.high, null);
  assert.match(track.flow.invalidation, /lacuna/);
  const context = priceStudyContext({ structure: { M5: track } }, 'structure-flow', XAU, bars[8].end, { operating: 'M5' });
  assert.equal(context.status, 'invalidated');
  assert.deepEqual(context.execution, { enabled: false, score: null, stop: null, target: null });
});

test('guida e trigger hanno stati indipendenti e il piano strutturale richiede ancore esplicite', () => {
  const store = createPriceStudy(), archive = createMultiData(XAU);
  const observed = bars.at(-1).end + GRACE;
  ingestNative(archive, 'M5', { bars, requestedAt: observed, observedAt: observed });
  observeStructureStudy(store, archive, 'M5', 'H1', observed);
  assert.ok(store.structure.M5);
  assert.equal(store.structure.H1, undefined);
  const later = at + frames.H1.ms + GRACE;
  ingestNative(archive, 'H1', { bars: [bar(at, frames.H1.ms, 100)], observedAt: later, requestedAt: later });
  observeStructureStudy(store, archive, 'M5', 'H1', later);
  const read = priceStudyContext(store, 'structure-flow', XAU, later, { operating: 'M5', guide: 'H1' });
  assert.equal(read.levels.macro.lastCloseAt, later - GRACE);
  assert.equal(read.extensions.vwap, null);
  assert.equal(read.extensions.chart.renko, 'adapter-required');
  const plan = planStructuralRisk({ direction: 1, entry: 100, stopAnchor: 96, margin: 1, target: 2, type: 'rr', minimumRR: 1.5 });
  assert.deepEqual(plan, { anchor: 96, stop: 95, target: 110, rr: 2, minimumRR: 1.5, trailingATR: 0 });
  const position = { direction: 1, risk: plan };
  fillEntry(position, bar(at, frames.M5.ms, 100));
  assert.equal(position.status, 'open');
  assert.equal(position.executionRR, 2);
  assert.equal(planStructuralRisk({ direction: -1, entry: 100, stopAnchor: 96, margin: 1, target: 90, type: 'level', minimumRR: 1 }), null);
});

test('apertura USA ancorata a New York e finestra europea a Roma durante gli sfasamenti DST', () => {
  for (const [day, europe, usa] of [
    ['2026-03-06', '08:00', '14:30'], ['2026-03-12', '08:00', '13:30'],
    ['2026-03-30', '07:00', '13:30'], ['2026-10-27', '08:00', '13:30']
  ]) {
    const windows = openingWindows(XAU, stamp(day + 'T12:00'));
    assert.equal(windows[0].open, stamp(day + 'T' + europe));
    assert.equal(windows[1].open, stamp(day + 'T' + usa));
    assert.ok(windows.every(window => window.open - window.start === 3 * MINUTE && window.expires - window.open === 45 * MINUTE));
  }
  assert.deepEqual(openingWindows(SPY, stamp('2026-04-03T14:00')), []);
  assert.deepEqual(openingWindows(XAU, stamp('2026-03-14T14:00')), []);
  assert.deepEqual(openingWindows(SPY, at).map(window => window.id), ['america']);
});

test('range composto da tre minuti esatti, conferma effettiva, rifiuto M5 e duplicati in conflitto', () => {
  const window = openingWindows(XAU, at)[0], data = minutes(window);
  const book = createOpeningBook();
  const final = window.open + GRACE;
  ingestOpeningMinutes(book, [bar(window.start, frames.M5.ms, 123), ...data.slice(0, 2)], final);
  assert.equal(openingContext(book, XAU, final).status, 'insufficient');
  assert.equal(openingContext(book, XAU, final).window.covered, 2);
  ingestOpeningMinutes(book, [data[2]], final - 1);
  assert.equal(openingContext(book, XAU, final).window.range, null);
  ingestOpeningMinutes(book, [data[2]], final);
  assert.deepEqual(openingContext(book, XAU, final).window.range, { low: 99.6, high: 102.4, observedAt: final });
  assert.equal(openingContext(book, XAU, final - 1).window.range, null);
  assert.equal(studyLines(openingContext(book, XAU, final))[0].from, final);
  assert.equal(openingContext(book, XAU, window.expires).status, 'expired');
  ingestOpeningMinutes(book, [bar(data[2].t, MINUTE, 120)], final + MINUTE);
  assert.ok(openingContext(book, XAU, final).window.range);
  const revised = openingContext(book, XAU, final + MINUTE);
  assert.equal(revised.window.range, null);
  assert.equal(revised.status, 'invalidated');
  assert.match(revised.window.reason, /conflitto/);
});

test('limite Opening Pulse per strumento, condiviso tra le finestre, persistente e applicabile con range valido', () => {
  const [europe, usa] = openingWindows(XAU, at), book = createOpeningBook();
  const now = europe.open + GRACE;
  ingestOpeningMinutes(book, minutes(europe), now);
  assert.equal(recordOpeningEntry(book, XAU, 'a', now, {}), false);
  assert.equal(recordOpeningEntry(book, XAU, 'a', now, {}, true), true);
  const restored = structuredClone(book);
  ingestOpeningMinutes(restored, minutes(usa), usa.open + GRACE);
  assert.equal(recordOpeningEntry(restored, XAU, 'b', usa.open + GRACE, {}, true), false);
  assert.equal(recordOpeningEntry(restored, XAU, 'a', usa.open + GRACE, { dailyLimit: 2 }, true), false);
  assert.equal(recordOpeningEntry(restored, XAU, 'b', usa.open + GRACE, { dailyLimit: 2 }, true), true);
  assert.equal(recordOpeningEntry(restored, XAU, 'c', usa.expires, { dailyLimit: 3 }, true), false);
  assert.equal(nextOpeningRequest(restored, XAU, usa.open + GRACE), null);
  const spyUSA = openingWindows(SPY, at)[0];
  ingestOpeningMinutes(restored, minutes(spyUSA), spyUSA.open + GRACE);
  assert.equal(recordOpeningEntry(restored, SPY, 'a', spyUSA.open + GRACE, {}, true), true);
  assert.throws(() => openingSettings({ dailyLimit: 0 }), RangeError);
});

test('adattatore M1 usa 1min, UTC, pre-market esplicito, budget condiviso e separazione dagli altri timeframe', async () => {
  const [window] = openingWindows(SPY, at);
  const [row] = minutes(window);
  const data = { datetime: new Date(row.t).toISOString().slice(0, 19) + 'Z', open: row.o, high: row.h, low: row.l, close: row.c };
  assert.throws(() => normalizeOpeningMinutes([data, { ...data, close: 100.1 }], window.open), /conflitto/);
  const before = window.open;
  const ledger = { apiBudget: createBudget() };
  const adapter = createTwelveDataAdapter(() => 'fixture-only', async url => {
    const params = new URL(url).searchParams;
    assert.equal(params.get('interval'), '1min');
    assert.equal(params.get('timezone'), 'UTC');
    assert.equal(params.get('prepost'), 'true');
    assert.equal(Date.parse(params.get('end_date').replace(' ', 'T') + 'Z'), before - 1000);
    return new Response(JSON.stringify({ meta: { symbol: SPY.id, interval: '1min' }, values: [data] }));
  });
  const strict = createBudgetedAdapter(adapter, () => ({ update: async mutate => mutate(ledger) }), () => before + GRACE);
  const reply = await strict.read({ instrument: SPY, frame: 'M1', limit: 6, now: () => before + GRACE,
    signal: new AbortController().signal, before, priority: 'analysis' });
  assert.equal(ledger.apiBudget.requests.length, 1);
  assert.equal(reply.bars[0].end - reply.bars[0].t, MINUTE);
  assert.equal(frames.M1, undefined);
});

test('CSV multilivello e replay Opening Pulse osservano M1 senza anticipazioni o esecuzioni', () => {
  const opening = openingWindows(XAU, at)[0], size = frames.M5.ms;
  const timeISO = value => new Date(value).toISOString().slice(0, 19) + 'Z';
  const display = Array.from({ length: 10 }, (_, index) => bar(opening.open - 2 * size + index * size, size, 101));
  const rows = [...display.map(row => ['M5', row]), ...minutes(opening).map(row => ['M1', row])];
  const csv = ['timeframe,timestamp,open,high,low,close,available_at', ...rows.map(([frame, row]) =>
    [frame, timeISO(row.t), row.o, row.h, row.l, row.c, timeISO(row.end + GRACE)].join(','))].join('\n');
  const end = display.at(-1).end + GRACE;
  const sample = importCsv(csv, XAU, 'M5', end);
  assert.deepEqual(simulationFrames({ frame: 'M5', profile: 'scalping', variants: ['opening-pulse'] }), ['M5', 'M1']);
  const settings = { frame: 'M5', start: display[0].t, end, variant: 'opening-pulse' };
  const replay = createSimulation(sample, settings);
  replay.step();
  assert.equal(replay.view().study.window.range, null);
  const completed = finish(replay);
  assert.equal(completed.openingCoverage.complete, 1);
  assert.equal(completed.analysisOnly, true);
  assert.deepEqual(completed.trades, []);
  assert.deepEqual(replay.view().marks, []);
  assert.equal(completed.decisionChecks, 0);
  replay.reset();
  assert.deepEqual(finish(replay), completed);
  const withoutM1 = createSimulation({ ...sample, series: { M5: display } }, settings);
  assert.equal(finish(withoutM1).openingCoverage.complete, 0);
  assert.ok(withoutM1.report().warnings.some(warning => warning.includes('M1')));
});

test('studio Structure Flow riproducibile nel replay e invariato da una modifica futura', () => {
  const options = { frame: 'M5', start: at, end: bars.at(-1).end + GRACE, variant: 'structure-flow' };
  const original = { instrument: XAU, source: 'fixture', series: { M5: bars }, warnings: [] };
  const copy = structuredClone(original);
  Object.assign(copy.series.M5.at(-1), { c: 120, h: 121 });
  const a = createSimulation(original, options), b = createSimulation(copy, options);
  for (let i = 0; i < 7; i++) { assert.ok(a.step()); assert.ok(b.step()); }
  assert.deepEqual(a.view(), b.view());
  assert.equal(a.view().study.flow.phase, 'awaitingRetracement');
  assert.equal(studyLines(a.view().study)[0].from, bars[4].end + GRACE);
  const comparison = runComparison(original, { ...options, variants: ['baseline', 'structure-flow'] });
  assert.equal(comparison.length, 2);
  assert.equal(comparison[1].analysisOnly, true);
  assert.equal(comparison[1].stats.count, 0);
  assert.equal(comparison[0].analysisOnly, undefined);
});

test('studio senza regole escluso dalle decisioni, dal paper e dalle inferenze fuori campione', () => {
  const decision = evaluateDecision(null, { enabledStrategies: ['opening-pulse', 'structure-flow'] });
  assert.equal(decision.state, 'noTrade');
  assert.match(decision.reason, /regole operative/);
  const position = evaluateDecision(null, { position: { entry: {} }, enabledStrategies: ['structure-flow'] });
  assert.equal(position.state, 'open');
  const data = { instrument: XAU, source: 'fixture', series: { M5: bars }, warnings: [] };
  const run = runValidation(data, { start: at - MINUTE, end: at + 86400000, frame: 'M5', variants: ['opening-pulse'],
    validation: { evaluationStart: at, outOfSampleOnly: true } });
  assert.equal(run.comparison.rows[0].analysisOnly, true);
  assert.equal(run.comparison.rows[0].estimate, null);
  assert.equal(run.comparison.rows[0].holmP, null);
});
