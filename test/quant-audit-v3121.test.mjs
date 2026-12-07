import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { recordEntry, tradeDiagnostics } from '../src/capital/diagnostics.js';
import { frames, GRACE, instrumentFor } from '../src/market.js';
import { createBacktestZip, dailyCsv, segmentReports, summaryCsv } from '../src/simulation/exports.js';
import { GLOBAL_AUDIT_LAB, globalAuditVariants, labScenarios } from '../src/simulation/lab.js';
import { resultsCsv } from '../src/simulation/performance.js';
import { QUICK_GLOBAL_AUDIT, quickMomentumCapital } from '../src/simulation/presets.js';
import { quantitativeTradeAudit } from '../src/simulation/quantitative-audit.js';
import { runComparison, runValidation } from '../src/simulation/replay.js';
import { compareOutOfSample, overlapsAuditArchive } from '../src/simulation/validation.js';

const instrument = instrumentFor('XAU/USD'), step = frames.M5.ms, week = 7 * 86400_000;
const t = Date.parse('2026-03-16T00:00:00Z');
const capital = quickMomentumCapital();

function fixture(from, size = 180) {
  return Array.from({ length: size }, (_, i) => {
    const start = from + step * i, c = 2000 + .2 * i;
    return { t: start, end: start + step, h: c + .08, l: c - 2.2, o: c - .15, c };
  });
}
function zipFiles(buffer) {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const decode = new TextDecoder('utf-8', { ignoreBOM: true });
  const result = {};
  for (let cursor = 0; view.getUint32(cursor, true) === 0x04034b50;) {
    assert.equal(view.getUint16(cursor + 8, true), 0);
    const length = view.getUint16(cursor + 26, true), extras = view.getUint16(cursor + 28, true);
    const size = view.getUint32(cursor + 18, true);
    const offset = cursor + 30 + length + extras;
    result[decode.decode(bytes.subarray(cursor + 30, cursor + 30 + length))] = decode.decode(bytes.subarray(offset, offset + size));
    cursor = offset + size;
  }
  return result;
}

test('ZIP e CSV includono le operazioni realmente chiuse e il capitale fine giornata nei due segmenti', async () => {
  const before = fixture(t), after = fixture(t + week);
  const dataset = { instrument, source: 'fixture', series: { M5: [...before, ...after] } };
  const bounds = { start: before[65].t, end: after.at(-1).end + GRACE + 1, frames: ['M5'] };
  const validation = runValidation(dataset, { ...bounds, frame: 'M5', capital, variant: 'baseline',
    variants: ['baseline'], validation: { evaluationStart: after[0].t, testDays: 5 }, researchEnabled: false });
  const all = segmentReports(validation.training, validation);
  assert.deepEqual(all.map(report => report.segment), ['development', 'out-of-sample']);
  assert.ok(all.every(report => report.trades.length > 0 && report.trades.length === report.stats.count));
  for (const report of all) {
    assert.equal(report.analysis.equityDays[0].openingEquity, report.stats.initial);
    assert.equal(report.analysis.equityDays.at(-1).closingEquity, report.stats.final);
  }
  const csv = zipFiles(await createBacktestZip(validation.training, { dataset, bounds }, [], validation).arrayBuffer());
  assert.equal(csv['trading-brain-operazioni.csv'], '\uFEFF' + resultsCsv(all));
  assert.equal(csv['trading-brain-giornaliero.csv'], '\uFEFF' + dailyCsv(all));
  assert.equal(csv['trading-brain-riepilogo.csv'], '\uFEFF' + summaryCsv(all));
  assert.match(csv['trading-brain-giornaliero.csv'], /openingEquity,closingEquity,equityDelta/);
  assert.match(csv['trading-brain-audit-quantitativo.csv'], /"out-of-sample".*"totale"/);
  assert.match(csv['trading-brain-audit-momentum.csv'], /"out-of-sample"/);
});

test('il preset globale conserva 24 strategie operative con un unico capitale e senza moduli osservativi', async () => {
  const options = { ...QUICK_GLOBAL_AUDIT, capital, threshold: 80 };
  const matrix = labScenarios(options);
  assert.equal(matrix.length, 24);
  assert.equal(new Set(matrix.map(row => row.variant)).size, 24);
  assert.deepEqual(matrix.map(row => row.variant), globalAuditVariants);
  assert.ok(matrix.every(row => !row.capital && !row.threshold && !row.costs));
  assert.equal(matrix[0].management, 'original');
  assert.ok(matrix.some(row => row.variant === 'institutional-fusion/displacement'));
  assert.ok(!matrix.some(row => ['structure-flow', 'opening-pulse'].includes(row.variant)));
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  assert.match(html, /id="sim-quick-global"[^>]*>Test rapido globale/);
});

test('il confronto globale marca una guida assente e continua con gli scenari a singolo timeframe', () => {
  const bars = fixture(t, 125);
  const dataset = { instrument, series: { M5: bars }, source: 'fixture' };
  const scenarios = ['baseline', 'momentum-precision'].map(variant => ({ variant }));
  const common = { scenarios, frame: 'M5', start: bars[65].t, end: bars.at(-1).end + GRACE, historical: true,
    variants: scenarios.map(row => row.variant), lab: GLOBAL_AUDIT_LAB, capital, researchEnabled: false };
  const [base, precision] = runComparison(dataset, common);
  assert.equal(base.stats.initial, 1000);
  assert.ok(base.executions.signals > 0);
  assert.equal(base.unavailable, undefined);
  assert.equal(precision.executions.signals, 0);
  assert.match(precision.unavailable, /copertura insufficiente/);
  assert.equal(precision.coverageComplete, false);
  assert.ok(summaryCsv([precision]).includes('executionAssumptions'));
});

test('volatilità e stop iniziale usano soltanto informazioni disponibili all’apertura', () => {
  const history = fixture(t, 140), bar = history.at(-1);
  const snapshot = { signal: {} }, altered = { signal: {} };
  recordEntry(snapshot, bar, instrument, 'M5', history.slice(0, -1));
  recordEntry(altered, { ...bar, h: 9900 }, instrument, 'M5', [...history.slice(0, -1), { ...bar, h: 9900 }]);
  assert.deepEqual(altered, snapshot);
  const trade = { entryRaw: bar.o, initialStop: bar.o - 4, entryAt: bar.t, exitAt: bar.end };
  const result = tradeDiagnostics(snapshot, trade);
  assert.equal(result.initialStopDistance, 4);
  assert.equal(result.initialStopATR, 4 / result.entryATR);
  assert.ok(result.entryNATR > 0);
  assert.ok(Number.isFinite(result.entryVolatilityPercentile));
});

test('audit per regime ricompone netto, costi e numerosità senza replicare le strisce di perdite', () => {
  const sample = [
    { direction: 1, signalRegime: 'up', entrySession: 'London', net: 5, r: .5, fees: .5, mfeR: 1, maeR: .25 },
    { direction: -1, signalRegime: 'range', entrySession: 'New York', net: -2, r: -.5, fees: .25, mfeR: .2, maeR: 1 },
    { direction: 1, signalRegime: 'up', entrySession: 'London', net: -3, r: -1, fees: .3, initialStopATR: 1.5 }
  ];
  const rows = quantitativeTradeAudit(sample);
  const total = rows.find(row => row.dimension === 'totale');
  const perRegime = rows.filter(row => row.dimension === 'regime al segnale');
  assert.equal(total.net, 0);
  assert.equal(total.maxConsecutiveLosses, 2);
  assert.deepEqual(perRegime.map(row => [row.bucket, row.count, row.net]), [['up', 2, 2], ['range', 1, -2]]);
  assert.equal(perRegime[0].meanStopATR, 1.5);
  assert.equal(perRegime[0].maxConsecutiveLosses, undefined);
});

test('le finestre già osservate e il confronto descrittivo non producono p-value né selezioni automatiche', () => {
  assert.equal(overlapsAuditArchive([{ start: Date.UTC(2026, 9, 5), end: Date.UTC(2026, 10, 19) }]), true);
  assert.equal(overlapsAuditArchive([{ start: Date.UTC(2026, 10, 19), end: Date.UTC(2026, 11, 5) }]), true);
  assert.equal(overlapsAuditArchive([{ start: Date.UTC(2026, 11, 5), end: Date.UTC(2027, 0, 15) }]), false);
  const report = net => ({ start: t, end: t + week, coverageComplete: true, gaps: 0, warnings: [], decisionChecks: 100,
    stats: { count: 40, initial: 1000 },
    analysis: { equityDays: Array.from({ length: 35 }, (_, i) => ({ day: String(i), net: net + i % 4 })) } });
  const runs = [{ variant: 'baseline', windows: [report(1)] }, { variant: 'momentum-plus', windows: [report(5)] }];
  assert.ok(compareOutOfSample(runs).rows[0].estimate);
  const exploratory = compareOutOfSample(runs, 'baseline', undefined, { descriptiveOnly: true });
  assert.equal(exploratory.rows[0].estimate, null);
  assert.equal(exploratory.rows[0].holmP, null);
  assert.equal(exploratory.descriptiveOnly, true);
});
