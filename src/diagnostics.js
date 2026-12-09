import { brokerBudgetSummary } from './multi-timeframe/panel.js';
import { MINUTE } from './market.js';
import { budgetStatus, createBudget } from './multi-timeframe/budget.js';
import { dataStatus, FRAME_ORDER } from './multi-timeframe/data.js';

export const APP_VERSION = '3.13.1';
const date = time => time == null ? '—' : new Date(time).toLocaleString('it-IT');
const range = bar => bar?.dateLabel ? bar.dateLabel + ' (data provider)' : bar ? date(bar.t) + ' – ' + date(bar.end) : '—';
const text = (tag, value) => {
  const element = document.createElement(tag);
  element.textContent = value;
  return element;
};

function connection({ hasKey, online, pending, selected, monitor, budget, now, failure, provider }) {
  if (!hasKey) return failure ?? 'Fonte da collegare';
  if (!online) return 'Offline · dati dalla cache';
  if (pending) return 'Richiesta in corso';
  if (provider === 'Twelve Data' && budget.blockedUntil > now) return (budget.providerLimit === 'provider-day' ? 'Quota giornaliera di Twelve Data' : 'Limite richieste di Twelve Data') +
    ' · ripresa alle ' + date(budget.blockedUntil);
  const entry = monitor?.series[selected];
  if (failure || entry?.error && !entry.lastResponse) return failure ?? entry.error.message;
  return entry?.lastResponse ? 'Risposta ' + provider + ' ricevuta alle ' + date(entry.lastResponse.at) : 'In attesa di risposta';
}

function aggregation(entry, info) {
  const source = info?.source === 'local' ? 'Ultima barra aggregata da ' + info.sourceFrame :
    info?.source === 'native' ? 'Ultima barra nativa' : 'Nessuna barra confermata';
  const proofs = Object.entries(entry?.verified ?? {}).map(([frame, proof]) => frame + ' · ' +
    (proof.conflictAt != null ? 'divergenza, ' + proof.count + '/3 riscontri' :
      proof.verifiedAt != null ? 'corrispondenza verificata' : proof.count + '/3 riscontri'));
  return source + (proofs.length ? ' · ' + proofs.join(' / ') : ' · nessuna verifica locale');
}

export function renderDiagnostics(panel, { monitor, selected, operational, apiBudget, hasKey, online, pending, failure, isolated, calendar, brokerBudget, provider = 'Twelve Data' }) {
  if (!panel.open) return;
  const now = Math.max(Date.now(), monitor?.asOf ?? 0);
  const budget = budgetStatus(apiBudget ?? createBudget(), now);
  const entry = monitor?.series[selected];
  const lastReceived = entry?.lastResponse ? entry.lastResponse.bar : operational?.provisional ?? entry?.native.at(-1);
  const lastConfirmed = entry?.intelligence?.history.at(-1) ?? operational?.history.at(-1);
  const content = panel.querySelector('#diagnostics-content');
  const items = [];
  const add = (name, value) => {
    const row = text('div', '');
    row.append(text('b', name + ' · '), value);
    items.push(row);
  };
  add('Versione', 'Trading Brain ' + APP_VERSION + (isolated ? ' · anteprima isolata' : ''));
  add('Connessione ' + provider, connection({ monitor, selected, hasKey, online, pending, budget, now, failure, provider }));
  if (calendar) add('Calendario', calendar);
  add('Ultima candela ricevuta ' + selected, range(lastReceived) + (lastReceived?.displayOnly ? ' · solo grafico' : ''));
  add('Ultima candela confermata ' + selected, range(lastConfirmed));
  if (provider === 'Twelve Data') {
  add('Richieste conteggiate', budget.usedMinute + '/' + budget.perMinute + ' nell’ultimo minuto · ' +
    budget.usedDay + '/' + budget.perDay + ' nelle ultime 24 ore');
  add('Budget residuo', Math.max(0, budget.perMinute - budget.usedMinute) + ' al minuto · ' +
    Math.max(0, budget.perDay - budget.usedDay) + ' in 24 ore, di cui ' +
    Math.max(0, budget.perDay - budget.reserve - budget.usedDay) + ' per l’analisi');
  if (budget.minuteRenewAt || budget.dayRenewAt) add('Rinnovo budget app', 'Minuto ' + date(budget.minuteRenewAt) +
    ' · 24 ore ' + date(budget.dayRenewAt));
  } else add('Richieste cTrader', brokerBudgetSummary(brokerBudget, now));
  const list = text('ul', '');
  for (const frame of brokerBudget ? [...FRAME_ORDER, 'M1'] : FRAME_ORDER) {
    const info = monitor && dataStatus(monitor, frame, now);
    const series = monitor?.series[frame];
    const row = text('li', '');
    row.append(text('b', frame), text('div', (info?.message ?? 'In attesa di dati') + ' · chiusura ' +
      date(info?.lastCloseAt) + (brokerBudget && info?.expectedCloseAt ? ' · prossima attesa ' + date(info.expectedCloseAt) : '') + (info ? ' · ' + info.availableBars + '/' + info.requiredBars + ' barre per il warm-up' : '') + (info?.ageMs == null ? '' : ' · ' + Math.floor(info.ageMs / MINUTE) + ' min fa')),
      text('div', 'Fonte · ' + (info?.provider ?? provider) + ' · ' + aggregation(series, info)));
    if (series?.error) row.append(text('div', 'Errore feed · ' + series.error.message));
    const validation = series?.validation;
    if (validation?.displayOnly || validation?.rejected) row.append(text('div', 'Validazione locale · ' +
      validation.displayOnly + ' solo grafico · ' + validation.rejected + ' scartate. ' +
      Object.entries(validation.reasons).map(([reason, count]) => reason + ' (' + count + ')').join(' / ')));
    list.append(row);
  }
  content.replaceChildren(...items, list);
}
