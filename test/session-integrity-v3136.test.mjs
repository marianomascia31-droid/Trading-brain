import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { brokerBarStatus, brokerExecutionBar, brokerGapCategory, brokerWindows } from '../src/broker/calendar.js';
import { hasGap, inspectBars } from '../src/market.js';
import { createSimulation } from '../src/simulation/replay.js';
import { protectiveExit } from '../src/positions.js';
import { brokerParameters } from '../src/capital/broker-inputs.js';
import { costFingerprint, quickProfile } from '../src/simulation/quick-profile.js';

const calendar = JSON.parse(await readFile(new URL('./fixtures/pepperstone-xau-v3135-calendar.json', import.meta.url), 'utf8'));
const instrument = { id: 'XAU/USD', brokerSource: 'ctrader', brokerCalendar: calendar };
const utc = value => Date.parse(value + ':00Z');
const bar = (start, end, volume = 643) => ({ t: utc(start), sourceAt: utc(start), end: utc(end), o: 2300, l: 2290, h: 2310, c: 2300, volume });

test('calendario Pepperstone reale: bucket di riapertura M5/M15, volume e minuto nominale', () => {
  for (const [frame, end] of [['M5', '23:05'], ['M15', '23:15']]) {
    const candle = bar('2026-12-07T23:00', '2026-12-07T' + end);
    assert.equal(brokerBarStatus(instrument, frame, candle), null);
    assert.match(brokerBarStatus(instrument, frame, { ...candle, volume: 0 }), /cavallo/);
    const execution = brokerExecutionBar(instrument, frame, candle);
    assert.equal(execution.t, utc('2026-12-07T23:01'));
    assert.equal(candle.t, utc('2026-12-07T23:00'));
    assert.equal(hasGap(instrument, utc('2026-12-07T22:00'), candle.t), false);
    assert.equal(hasGap(instrument, utc('2026-12-07T22:00'), utc('2026-12-07T23:05')), true);
    assert.deepEqual(protectiveExit({ direction: 1, stop: 2302, target: 2380 }, execution),
      { reason: 'STOP_GAP', price: 2300, at: execution.t });
    assert.deepEqual(protectiveExit({ direction: 1, stop: 2250, target: 2298 }, execution),
      { reason: 'TARGET_GAP', price: 2298, at: execution.t });
  }
});

test('buchi del 26/27 novembre nello ZIP e chiusure settimanali seguono il calendario dichiarato', () => {
  assert.equal(brokerGapCategory(calendar, utc('2026-11-26T19:30'), utc('2026-11-26T23:00')), 'lacuna_in_sessione');
  assert.equal(brokerGapCategory(calendar, utc('2026-11-27T19:45'), utc('2026-11-29T23:00')), 'lacuna_in_sessione');
  assert.equal(brokerGapCategory(calendar, utc('2026-11-27T21:55'), utc('2026-11-29T23:00')), 'chiusura_settimanale');
  assert.equal(brokerGapCategory(calendar, utc('2026-12-07T22:00'), utc('2026-12-07T23:00')), 'pausa_giornaliera');
  assert.equal(brokerGapCategory(calendar, utc('2026-12-24T20:00'), utc('2026-12-24T23:55')), 'chiusura_anticipata_calendario');
  assert.equal(brokerWindows(calendar, utc('2026-11-02T23:01'), utc('2026-11-02T23:02')).length, 1);
  assert.equal(brokerWindows(calendar, utc('2026-10-26T22:01'), utc('2026-10-26T22:02')).length, 1);
});

test('bordo finale: una candela non ancora confermabile non è una lacuna', () => {
  const last = bar('2026-12-09T23:50', '2026-12-09T23:55');
  assert.equal(inspectBars(instrument, 'M5', [last], utc('2026-12-10T00:00')).stale, false);
  assert.equal(inspectBars(instrument, 'M5', [last], utc('2026-12-10T00:01')).stale, true);
});

test('una lacuna nel warm-up non rende parziale il nuovo segmento che parte piatto', () => {
  const bars = [bar('2026-11-27T19:40', '2026-11-27T19:45'),
    bar('2026-11-29T23:00', '2026-11-29T23:05'), bar('2026-11-29T23:05', '2026-11-29T23:10')];
  const simulation = createSimulation({ instrument, series: { M5: bars }, warnings: [] }, {
    start: utc('2026-11-29T23:00'), end: utc('2026-11-29T23:11'), frame: 'M5', variant: 'baseline'
  });
  while (simulation.step()) { /* Advance on available OHLC only. */ }
  assert.equal(simulation.report().processed, 2);
  assert.equal(simulation.report().gaps, 0);
  assert.equal(simulation.report().coverageComplete, true);
});

test('commissione zero non verificata conserva la stima e overnight zero resta personalizzabile', () => {
  const spec = { contractSize: 100, minLot: .01, lotStep: .01, tickSize: .01, quoteCurrency: 'USD',
    commission: { type: 'USD_PER_LOT', rawRate: 0, minRaw: 0 } };
  const costs = brokerParameters(spec, null, null, { historical: true });
  assert.equal(costs.commissionQuotePerLot, null);
  assert.match(costs.missing.join(' '), /zero non verificato/);
  const preset = quickProfile();
  const broker = preset.capital.brokers[preset.instrument];
  assert.equal(broker.commissionPerLot, 3);
  assert.equal(broker.overnightBps, 1);
  const explicit = quickProfile({ ...preset, capital: { ...preset.capital,
    brokers: { [preset.instrument]: { ...broker, overnightBps: 0 } } } });
  assert.equal(explicit.capital.brokers[preset.instrument].overnightBps, 0);
  assert.notEqual(costFingerprint(preset), costFingerprint(explicit));
  const migrated = quickProfile({ capital: { brokers: { [preset.instrument]: {
    ...broker, commissionPerLot: 0, commissionQuotePerLot: 0, overnightBps: 0
  } } } }).capital.brokers[preset.instrument];
  assert.equal(migrated.commissionPerLot, 3);
  assert.equal(migrated.commissionQuotePerLot, undefined);
  assert.equal(migrated.overnightBps, 1);
});
