import test from 'node:test';
import assert from 'node:assert/strict';
import { readSettings } from '../broker/server.js';
import { createDemoSession } from '../broker/session.js';
import { createBrokerClient } from '../src/broker/client.js';
import { brokerParameters, euroRateAt, historicalEuroRates, withHistoricalEuroRates } from '../src/capital/broker-inputs.js';
import { capitalSettings, sizeCapitalPosition, valueCapitalTrade } from '../src/capital/engine.js';
import { hasGap, inspectBars, MINUTE } from '../src/market.js';
import { createSimulation } from '../src/simulation/replay.js';
import { resultsCsv } from '../src/simulation/performance.js';

const day = 1440 * MINUTE;
const date = Date.parse('2026-11-24T00:00:00Z');
const full = { zone: 'UTC', schedule: [{ from: 0, to: 604800 }], holidays: [] };
const native = (t, end, price = 100) => ({ t, end, sourceAt: t, o: price, h: price + 1, l: price - 1, c: price });
const brokerInstrument = { id: 'XAU/USD', market: 'metal', brokerSource: 'ctrader', brokerAccount: 101, brokerCalendar: full };

test('i bordi nativi cTrader coprono la pausa, mantengono chiusura nominale e non occultano buchi reali', async () => {
  const closeAt = date + 22 * 60 * MINUTE, reopenAt = closeAt + 60 * MINUTE;
  const fixture = [native(closeAt - 5 * MINUTE, closeAt), native(reopenAt, reopenAt + 5 * MINUTE)];
  const instrument = { ...brokerInstrument, brokerCalendar: { ...full, schedule: [
    { from: 0, to: (closeAt - date + 2 * day) / 1000 - 20 },
    { from: (reopenAt - date + 2 * day) / 1000 + 20, to: 604800 }
  ] } };
  const client = createBrokerClient(async () => Response.json({ bars: fixture }));
  const result = await client.read({ instrument, frame: 'M5', limit: 2, now: () => reopenAt + 5 * MINUTE });
  assert.equal(result.bars.length, 2);
  assert.equal(hasGap(instrument, result.bars[0].end, result.bars[1].t), false);
  assert.equal(hasGap(instrument, result.bars[0].end, result.bars[1].end), true);
  assert.equal(inspectBars(instrument, 'M5', result.bars, reopenAt + 5 * MINUTE).confirmed.length, 1);
});

test('la commissione cTrader in valuta quotata usa il cambio di ogni lato; la tariffa ambigua richiede una stima', () => {
  const spec = { contractSize: 100, minLot: 0.01, lotStep: 0.01, tickSize: 0.01, quoteCurrency: 'USD',
    accountLeverage: 20, commission: { type: 'USD_PER_LOT', rawRate: 300_000_000, minRaw: 0 } };
  const model = brokerParameters(spec, { at: date, spread: 0.2 }, { at: date, rate: 0.8, pair: 'EURUSD' }, { now: date });
  assert.equal(model.commissionQuotePerLot, 3);
  assert.equal(model.values.quoteToEur, 0.8);
  assert.equal(model.values.spreadTicks, 20);
  assert.equal(model.missing.length, 0);
  assert.match(brokerParameters({ ...spec, commission: null }, null, null).missing.join(' '), /Commissione/);
  const settings = capitalSettings({ initial: 1000, mode: 'lots', fixedLots: 0.01, brokers: {
    'XAU/USD': { ...model.values, commissionQuotePerLot: model.commissionQuotePerLot }
  } });
  const result = sizeCapitalPosition({ id: 'paper', instrument: 'XAU/USD', direction: 1, entry: { at: date, price: 100 }, stop: 98 },
    settings, 1000, 1000);
  assert.ok(result.trade);
  assert.ok(Math.abs(valueCapitalTrade(result.trade, 102, date + MINUTE, { quoteToEur: 0.9 }).fees - 0.051) < 1e-10);
});

test('il cambio D1 inverso entra solo dopo chiusura e grace; lo storico mancante non usa il cambio corrente', () => {
  const second = date + day, response = { pair: 'EURUSD', calendar: full, inverse: true,
    bars: [native(date, second, 1.25), native(second, second + day, 1)] };
  const rates = historicalEuroRates(response, second + day + MINUTE);
  assert.equal(euroRateAt(rates, second), null);
  const firstRate = euroRateAt(rates, second + MINUTE);
  assert.equal(firstRate.rate, 0.8);
  const bar = native(second + MINUTE, second + 6 * MINUTE);
  const dataset = withHistoricalEuroRates({ series: { M5: [bar] } }, rates, 'M5');
  assert.equal(dataset.series.M5[0].quoteToEur, 0.8);
  assert.equal(dataset.series.M5[0].quoteAvailableAt, second + MINUTE);
  assert.throws(() => withHistoricalEuroRates({ series: { M5: [native(second, second + 5 * MINUTE)] } }, rates, 'M5'), /Cambio storico/);
});

test('il gateway usa una coppia FX del conto demo per spot e storico, mantenendo la lista richieste in sola lettura', async () => {
  const settings = readSettings({ CTRADER_APP_ORIGIN: 'https://test.invalid', CTRADER_CLIENT_ID: 'fixture',
    CTRADER_CLIENT_SECRET: 'fixture', CTRADER_DEMO_ACCOUNTS: '101' });
  const approved = { permissionScope: 'SCOPE_VIEW', ctidTraderAccount: [{ ctidTraderAccountId: 101 }] };
  const fullSpec = { digits: 2, scheduleTimeZone: 'UTC', schedule: [{ startSecond: 0, endSecond: 604800 }] };
  const calls = [];
  let tick;
  const session = createDemoSession(settings, { access: 'fixture', expiry: date + day }, { now: () => date,
    protocol({ onSpot }) {
      tick = onSpot;
      return { connected: true, connect() {}, close() {}, async ask(operation, args) {
        calls.push([operation, args]);
        switch (operation) {
          case 'accounts': return approved;
          case 'assets': return { asset: [{ assetId: 1, name: 'USD' }, { assetId: 2, name: 'EUR' }] };
          case 'symbols': return { symbol: [{ symbolId: 7, symbolName: 'XAUUSD', quoteAssetId: 1 },
            { symbolId: 8, symbolName: 'EURUSD', baseAssetId: 2, quoteAssetId: 1 }] };
          case 'symbol': return { ctidTraderAccountId: 101, symbol: [{ symbolId: 7, ...fullSpec }, { symbolId: 8, ...fullSpec }] };
          case 'bars': return { ctidTraderAccountId: 101, period: 'D1', symbolId: 8, trendbar: [] };
          default: return {};
        }
      } };
    }
  });
  try {
    await session.select(101);
    assert.deepEqual(calls.find(([name]) => name === 'spots')[1].symbolId, [7, 8]);
    tick({ ctidTraderAccountId: 101, symbolId: 8, bid: 124_990, ask: 125_010, timestamp: date });
    assert.equal((await session.status()).fx.USD.rate, 0.8);
    await assert.rejects(() => session.conversionHistory('USD', date, date - day, 10, 102), { status: 403 });
    assert.equal((await session.conversionHistory('USD', date, date - day, 10, 101)).pair, 'EURUSD');
    const [page] = calls.filter(([name]) => name === 'bars');
    assert.equal(page[1].symbolId, 8);
    assert.equal(page[1].toTimestamp, date - MINUTE);
    await session.conversionHistory('USD', date + 1, date - day + 1, 10, 101);
    const [, inclusive] = calls.filter(([name]) => name === 'bars').at(-1);
    assert.equal(inclusive.toTimestamp, date);
    assert.equal(inclusive.fromTimestamp, date - day + MINUTE);
    await assert.rejects(() => session.conversionHistory('CHF', date, date - day, 10, 101), { code: 'BROKER_FX' });
  } finally { session.close(); }
});

test('l’export distingue operazioni aperte o congelate e non le conta tra le chiusure', () => {
  const csv = resultsCsv([{ variant: 'baseline', trades: [{ entryAt: date, exitAt: date + 5 * MINUTE, net: 10 }],
    openTrades: [{ entryAt: date, status: 'frozen', markAt: date + 5 * MINUTE, markNet: 6, gapFrom: date + 5 * MINUTE }] }]);
  assert.match(csv, /"closed"/);
  assert.match(csv, /"frozen","2026-11-24T00:05:00.000Z","","6"/);
  const replay = createSimulation({ instrument: brokerInstrument, series: { M5: [native(date, date + 5 * MINUTE)] } },
    { frame: 'M5', variant: 'baseline', variants: ['baseline'], start: date, end: date + day });
  while (replay.step()) {}
  assert.deepEqual(replay.report().openTrades, []);
});

test('il monitoraggio cTrader riprende dalla prima candela confermata dopo la pausa prevista', async () => {
  const { initialState, processBatch } = await import('../src/engine.js');
  const closeAt = date + 22 * 60 * MINUTE, reopenAt = closeAt + 60 * MINUTE;
  const instrument = { ...brokerInstrument, brokerCalendar: { ...full, schedule: [
    { from: 0, to: (closeAt - date + 2 * day) / 1000 },
    { from: (reopenAt - date + 2 * day) / 1000, to: 604800 }
  ] } };
  const last = native(closeAt - 5 * MINUTE, closeAt);
  const after = { ...native(reopenAt, reopenAt + 5 * MINUTE), h: 106 };
  const state = initialState();
  state.positions[instrument.id] = { id: 'existing-paper', instrument: instrument.id, frame: 'M5',
    status: 'open', direction: 1, entry: { at: last.t, price: 100 }, stop: 95, target: 105 };
  const update = (bars, observedAt) => processBatch(state, { instrument, frame: 'M5', bars, observedAt, allowEntries: false });
  update([last], closeAt + MINUTE);
  assert.equal(state.positions[instrument.id].id, 'existing-paper');
  update([after], after.end);
  assert.equal(state.positions[instrument.id].id, 'existing-paper');
  update([after], after.end + MINUTE);
  assert.equal(state.positions[instrument.id], undefined);
  assert.equal(state.operations[0].exit.reason, 'TARGET');
  assert.equal(state.operations[0].exit.price, 105);
});
