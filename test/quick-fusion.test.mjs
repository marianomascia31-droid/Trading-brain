import test from 'node:test';
import assert from 'node:assert/strict';
import { capitalBudget, sizeCapitalPosition } from '../src/capital/engine.js';
import { SETUPS } from '../src/institutional/setups.js';
import { frames, GRACE, instrumentFor } from '../src/market.js';
import { simulationFrames } from '../src/simulation/data.js';
import { createBacktestZip, dailyCsv, summaryCsv } from '../src/simulation/exports.js';
import { historyCsv } from '../src/simulation/history.js';
import { funnelCsv } from '../src/simulation/lab.js';
import { resultsCsv } from '../src/simulation/performance.js';
import { QUICK_FUSION, quickFusionCapital } from '../src/simulation/presets.js';
import { runComparison } from '../src/simulation/replay.js';
import { createZip } from '../src/simulation/zip.js';

test('preset Fusion riutilizza le specifiche e il rischio effettivi del motore', () => {
  const capital = quickFusionCapital();
  assert.equal(QUICK_FUSION.source, 'twelve');
  assert.equal(QUICK_FUSION.capitalModel, 'advanced');
  assert.deepEqual([QUICK_FUSION.start, QUICK_FUSION.end], ['2026-11-19', '2026-12-04']);
  assert.deepEqual(simulationFrames({ ...QUICK_FUSION, variants: [QUICK_FUSION.variant] }), ['M5', 'H1', 'M15']);
  assert.equal(capitalBudget(capital.initial, capital), 30);
  assert.equal(capitalBudget(1200, capital), 36);
  assert.deepEqual(capital.daily, { target: 50, lossLimit: 60, maxTrades: 0, stopAtTarget: false });
  const symbol = QUICK_FUSION.instrument;
  const broker = capital.brokers[symbol];
  assert.deepEqual(broker, { leverage: 20, contractSize: 100, marginCap: 0, minLot: .01, lotStep: .01,
    tickSize: .01, tickValue: 0, quoteToEur: .87, spreadTicks: 20, commissionPerLot: 3, slippageTicks: 5, overnightBps: 0 });
  const { trade } = sizeCapitalPosition({
    id: 'test', instrument: symbol, direction: 1, entry: { price: 2500, at: 0 }, stop: 2475
  }, capital, 1000, 1000);
  assert.equal(trade.pointEur, 87);
  assert.equal(trade.entryPrice, 2500.15);
  assert.equal(trade.riskBudget, 30);
});

test('ZIP contiene esattamente i cinque CSV del run, anche senza ingressi, e CRC e indice validi', async () => {
  const t = Date.parse(QUICK_FUSION.start + 'T09:00:00Z');
  const end = t + frames.M5.ms;
  const instrument = instrumentFor(QUICK_FUSION.instrument);
  const dataset = { instrument, source: 'Twelve Data storico · test',
    series: { M5: [{ t, end, o: 2500, h: 2502, l: 2499, c: 2501, volume: 12 }] } };
  const bounds = { start: t, end: end + GRACE, frames: ['M5', 'M15', 'H1'] };
  const reports = runComparison(dataset, { ...QUICK_FUSION, ...bounds, variants: [QUICK_FUSION.variant],
    capital: quickFusionCapital(), captureHistory: true, researchEnabled: false });
  assert.equal(reports.length, 7);
  assert.deepEqual(reports[0].fusion.enabled, Object.keys(SETUPS));
  assert.ok(reports.every(row => row.stats.count === 0 && row.stats.initial === 1000));

  const zip = createBacktestZip(reports, { dataset, bounds });
  assert.equal(zip.type, 'application/zip');
  const bytes = await zip.arrayBuffer(), view = new DataView(bytes);
  const endOffset = view.byteLength - 22;
  const read16 = offset => view.getUint16(offset, true), read32 = offset => view.getUint32(offset, true);
  assert.equal(read32(endOffset), 0x06054b50);
  assert.equal(read16(endOffset + 10), 5);
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const files = {};
  let offset = read32(endOffset + 16);
  for (let i = 0; i < 5; i++) {
    assert.equal(read32(offset), 0x02014b50);
    const local = read32(offset + 42), length = read16(offset + 28);
    assert.equal(read32(local), 0x04034b50);
    assert.equal(read32(offset + 16), read32(local + 14));
    const filename = decoder.decode(bytes.slice(offset + 46, offset + 46 + length));
    const start = local + 30 + length;
    files[filename] = decoder.decode(bytes.slice(start, start + read32(local + 22)));
    offset += 46 + length;
  }
  assert.equal(offset, endOffset);
  assert.deepEqual(files, {
    'trading-brain-operazioni.csv': '\uFEFF' + resultsCsv(reports),
    'trading-brain-riepilogo.csv': '\uFEFF' + summaryCsv(reports),
    'trading-brain-giornaliero.csv': '\uFEFF' + dailyCsv(reports),
    'trading-brain-storico-ohlc.csv': '\uFEFF' + historyCsv(dataset, bounds, reports),
    'trading-brain-funnel.csv': '\uFEFF' + funnelCsv(reports)
  });
  const example = new DataView(await createZip([['crc.txt', '123456789']]).arrayBuffer());
  assert.equal(example.getUint32(14, true), 0xcbf43926);
});
