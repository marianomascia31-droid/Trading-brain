import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeShortcuts, defaultShortcuts } from '../src/mobile-preferences.js';
import { manualSignal, searchInstruments, sparkline } from '../src/live/professional.js';
import { mapSymbols, portfolioRows } from '../broker/model.js';
import { REQUESTS, DEMO_ENDPOINT } from '../broker/protocol.js';
import { alertRoute } from '../src/live/alerts.js';
import { planLiveRequests } from '../src/live/scheduler.js';

const at = 1_800_000_000_000;
const signal = { positionId: 'live-1', observedAt: at - 1000, direction: 1, type: 'BUY', manual: { stop: 90, target: 120 } };
const quote = { bid: 100, ask: 101, at };

test('accessi inferiori sicuri, univoci e limitati a cinque', () => {
  assert.deepEqual(normalizeShortcuts(['unknown', 'chart', 'chart', 'capital']), ['chart', 'capital']);
  assert.deepEqual(normalizeShortcuts(['home','chart','scanner','signals','catalog','capital']), defaultShortcuts);
  assert.deepEqual(['forming','macro','feed','loss','test'].map(alertRoute), ['signals','macro','connection','capital','notifications']);
});

test('ricerca catalogo tramite nome, alias e preferenze mantenendo disponibilità broker', () => {
  const rows = [{ id: 'XAU/USD', name: 'Oro', market: 'metal', brokerName:'GOLD' }, { id: 'USD/JPY', name: 'Yen', market: 'fx' }];
  assert.deepEqual(searchInstruments(rows, { query: 'xauusd' }), [rows[0]]);
  assert.deepEqual(searchInstruments(rows, { query: 'gold', category: 'fx' }), []);
  assert.deepEqual(searchInstruments(rows, { category:'recent', recent:['USD/JPY','XAU/USD'] }), rows.slice().reverse());
  assert.deepEqual(searchInstruments(rows, { query: 'GER40' }), []);
  assert.equal(sparkline([{ c: 1 }, { c: 1 }]), '0.0,12.0 50.0,12.0');
  assert.equal(sparkline([{ c: 1 }]), null);
});

test('segnale manuale usa lato quotazione, intervallo verificato e freschezza causale', () => {
  assert.equal(manualSignal(signal, null, quote, at).brokerPrice, 101);
  assert.equal(manualSignal({ ...signal, direction:-1, manual:{ stop: 120, target: 90 } }, null, quote, at).brokerPrice, 100);
  assert.equal(manualSignal(signal, null, { ...quote, at: at - 15001 }, at).status, 'unavailable');
  assert.equal(manualSignal(signal, null, { ...quote, at: at + 1 }, at).status, 'unavailable');
  assert.equal(manualSignal({ ...signal, manual:{ ...signal.manual, entryRange:[97,100] } }, null, quote, at).status, 'outside');
  assert.equal(manualSignal({ ...signal, manual:{ ...signal.manual, target: 100 } }, null, quote, at).status, 'invalid');
});

test('scadenza e invalidazione proteggono la scheda da uno stato attivo successivo', () => {
  assert.equal(manualSignal({ ...signal, manual:{ ...signal.manual, expiresAt: at } }, null, quote, at).status, 'expired');
  assert.equal(manualSignal({ ...signal, manual:{ ...signal.manual, invalidatedAt: at - 1 } }, null, quote, at).status, 'invalid');
  assert.equal(manualSignal(signal, { id:'old', status:'closed' }, quote, at).status, 'available');
  assert.equal(manualSignal(signal, { id:signal.positionId, status:'closed' }, quote, at).status, 'closed');
});

test('watchlist sospesa conserva la priorità per il monitoraggio delle posizioni aperte', () => {
  const root = { positions:{ 'US30':{ frame:'M5' } }, cooldown:{}, monitoring:{ paused:true },
    scanner:{ watch:['GER40','US30'], entries:true } };
  const result = planLiveRequests({root, selected:'XAU/USD', frame:'M15', visible:true, historical:false});
  assert.equal(result.rows.some(row => row.instrument === 'GER40'), false);
  assert.ok(result.rows.some(row => row.instrument === 'US30' && row.priority === 'operational'));
});

test('mappa i simboli presenti sul conto e scarta alias ambigui e simboli disabilitati', () => {
  const map = mapSymbols([{ symbolId:2, symbolName:'USD/JPY' }, { symbolId:3, symbolName:'EURUSD', enabled:false },
    { symbolId:4, symbolName:'XAGUSD' }, { symbolId:5, symbolName:'SILVER' }]);
  assert.deepEqual(Object.keys(map), ['USD/JPY']);
  assert.equal(map['USD/JPY'].symbolId, 2);
});

test('converte volumi, margine e P&L demo senza attribuire una strategia o confondere aperture e ordini', () => {
  const trade = { symbolId:2, volume:'100000', tradeSide:'BUY', openTimestamp:123 };
  const rows = portfolioRows({ snapshot: {
    position:[{ positionId:13, positionStatus:'POSITION_STATUS_OPEN', tradeData:trade, price:123, usedMargin:'20101', moneyDigits:2 },
      { positionId:14, positionStatus:3, tradeData:trade }],
    order:[{ orderId:15, orderStatus:1, tradeData:{...trade, tradeSide:2}, stopPrice:122 }]
  }, catalog:new Map([[2,'USDJPY']]), pnl:{ moneyDigits:2, positionUnrealizedPnL:[{positionId:13,netUnrealizedPnL:'-125'}]},
  history:{ hasMore:true, deal:[{dealId:16, symbolId:2, tradeSide:2, dealStatus:2, executionTimestamp:789,
    filledVolume:'100000', executionPrice:125, closePositionDetail:{ entryPrice:123, grossProfit:920, swap:-10, commission:-20, moneyDigits:2 }}]},
  at, currency:'EUR' });
  assert.equal(rows.positions.length, 1);
  assert.equal(rows.positions[0].units, 1000);
  assert.equal(rows.positions[0].pnl, -1.25);
  assert.equal(rows.positions[0].strategy, undefined);
  assert.equal(rows.orders[0].side, 'SELL');
  assert.equal(rows.usedMargin, 201.01);
  assert.equal(rows.exits[0].side,'BUY');
  assert.equal(rows.exits[0].gross,9.2);
  assert.equal(rows.historyTruncated,true);
  assert.deepEqual(REQUESTS.reconcile,[2124,2125]);
  assert.deepEqual(REQUESTS.deals,[2133,2134]);
  assert.match(DEMO_ENDPOINT,/^wss:\/\/demo\./);
});
