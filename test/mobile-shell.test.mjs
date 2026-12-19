import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { defaultShortcuts, drawerGroups } from '../src/mobile-preferences.js';
import { brokerConnectionMessage, mobileRoutes, primaryRoute, routeName } from '../src/mobile-shell.js';

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');

test('navigazione mobile ha quattro destinazioni primarie, con dettaglio contestuale', () => {
  assert.deepEqual(defaultShortcuts, ['chart','signals','monitor','notifications']);
  assert.equal(primaryRoute('analysis', 'chart'), 'chart');
  assert.equal(primaryRoute('decisions', 'signals'), 'signals');
  assert.equal(primaryRoute('replay', 'home'), 'more');
  assert.equal(routeName('unexpected'), 'chart');
});

test('ogni destinazione e pannello hanno un solo identificativo e sono raggiungibili', () => {
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(([, id]) => id);
  assert.equal(new Set(ids).size, ids.length);
  for (const [, route] of html.matchAll(/\bdata-route="([^"]+)"/g)) {
    assert.ok(mobileRoutes.includes(route), route);
  }
  for (const [, rows] of drawerGroups) for (const [, route, target] of rows) {
    assert.ok(mobileRoutes.includes(route), route);
    if (target && target !== 'strategy-fusion') assert.ok(ids.includes(target), target);
  }
  for (const route of mobileRoutes) {
    if (['chart','replay','backtest'].includes(route)) continue;
    assert.ok(ids.includes('view-' + route), route);
  }
  for (const [, id] of html.matchAll(/\bdata-sheet="([^"]+)"/g)) {
    assert.ok(html.includes('<dialog id="' + id + '"'), id);
  }
});

test('il grafico mantiene zoom, scorrimento temporale, annullamento e comandi di disegno', () => {
  const chart = html.slice(html.indexOf('<div id="live-workspace"'), html.indexOf('<dialog id="ledger"'));
  for (const id of ['cv', 'wrap', 'tfs', 'menu', 'chart-full']) assert.ok(chart.includes('id="' + id + '"'));
  assert.doesNotMatch(chart,/data-chart-nav/);
  const controls=html.slice(html.indexOf('<dialog id="drawing-sheet"'),html.indexOf('<dialog id="strategy-sheet"'));
  assert.deepEqual([...controls.matchAll(/data-chart="([^"]+)"/g)].map(match => match[1]),
    ['left', 'right', 'in', 'out', 'latest', 'undo']);
  for (const tool of ['line', 'dot', 'level', 'crosshair', 'clear']) assert.ok(html.includes('data-t="' + tool + '"'));
});

test('stato broker distingue il conto ripristinato, il timeout, la verifica e OAuth scaduto', () => {
  assert.match(brokerConnectionMessage({ connected: true, selected: 7 }, 7), /ripristinato/);
  assert.match(brokerConnectionMessage({ connected: true, selected: 7 }, 8), /attiva/);
  assert.match(brokerConnectionMessage({ phase: 'vault' }), /Verifica/);
  assert.equal(brokerConnectionMessage({ error: 'Gateway · risposta oltre 8 s' }), 'Gateway · risposta oltre 8 s');
  assert.match(brokerConnectionMessage({ needsAuthorization: true, error: 'Timeout' }), /Sessione scaduta/);
});
