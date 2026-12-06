import { strategyLabel } from '../strategies/names.js';
import { STUDY_GATE } from './modules.js';
import { FLOW_STATES } from './structure-flow.js';

const locale = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit' });
const time = value => value == null ? '—' : locale.format(value);
const statuses = { observing: 'Osservazione', forming: 'In formazione · solo analisi', invalidated: 'Osservazione invalidata',
  waiting: 'Attesa candele M1 confermate', insufficient: 'Dati M1 insufficienti', expired: 'Finestra scaduta',
  closed: 'Nessuna seduta applicabile', limit: 'Limite giornaliero raggiunto' };
const text = (tag, content) => Object.assign(document.createElement(tag), { textContent: content });

export function describeStudy(context, format) {
  if (!context) return [];
  const rows = [statuses[context.status] ?? context.status];
  if (context.ruleConfiguration) rows.push('Configurazione regole · revisione ' + context.ruleConfiguration.revision + ' · in definizione');
  if (context.id === 'structure-flow') {
    const { levels, flow, frames } = context;
    const show = scale => [scale.high, scale.low].map(pivot =>
      pivot ? pivot.classification + ' ' + format(pivot.price) : '—').join(' / ');
    rows.push(FLOW_STATES[flow.phase] + ' · operativo ' + (frames.operating ?? '—') + ' · macro ' + (frames.guide ?? '—'));
    rows.push('Struttura operativa · ' + show(levels.operating), 'Macrostruttura · ' + show(levels.macro));
    for (const [interval, data] of Object.entries(context.data ?? {})) {
      if (data.status !== 'ready') rows.push(interval + ' · ' + data.message);
    }
    if (flow.broken) rows.push('Livello rotto · ' + format(flow.broken.price));
    if (flow.invalidation) rows.push('Invalidazione · ' + flow.invalidation);
  } else {
    for (const window of context.windows) {
      rows.push(window.name + ' · ' + time(window.open) + '–' + time(window.expires) + ' (Italia) · ' +
        (window.range ? 'min ' + format(window.range.low) + ' · max ' + format(window.range.high) : window.covered + '/3 minuti') +
        (window.reason ? ' · ' + window.reason : ''));
    }
    rows.push('Operazioni del modulo · ' + context.used + '/' + context.dailyLimit);
    if (context.error) rows.push('Feed M1 · ' + context.error.message);
  }
  if (context.satisfied.length) rows.push('Osservato · ' + context.satisfied.join(' · '));
  rows.push('Mancante · ' + context.missing.join(' · '));
  rows.push('Score tecnico, stop e target · in attesa di regole');
  return rows;
}

export function renderPriceStudy(container, context, format) {
  container.replaceChildren(...(context ? [text('strong', strategyLabel(context.id)),
    text('p', STUDY_GATE), ...describeStudy(context, format).map(row => text('div', row))] : []));
}
