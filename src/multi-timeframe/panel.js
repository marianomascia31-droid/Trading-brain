import { FRAME_ORDER } from './data.js';
import { ROLE_LABELS } from './analysis.js';

const directions = { up: 'Rialzista', down: 'Ribassista', neutral: 'Neutrale', range: 'Laterale', unknown: 'Indeterminata' };
const regimes = { ...directions, compression: 'Compressione', expansion: 'Espansione' };
const scenarios = {
  bullishContinuation: 'Continuazione rialzista', bearishContinuation: 'Continuazione ribassista',
  bullishPullback: 'Pullback rialzista', bearishPullback: 'Pullback ribassista', possibleReversal: 'Possibile inversione',
  breakout: 'Breakout', compression: 'Compressione', range: 'Mercato laterale', conflict: 'Conflitto tra timeframe',
  insufficient: 'Dati insufficienti'
};
const descriptions = { aligned: 'Allineata', mixed: 'Mista', conflict: 'In conflitto', neutral: 'Neutrale',
  usable: 'Utilizzabile', incomplete: 'Incompleta', supported: 'Supportata', weak: 'Debole', unavailable: 'Non disponibile' };
const number = value => value == null ? '—' : value.toFixed(1);
const time = value => value == null ? '—' : new Date(value).toLocaleString('it-IT', {
  day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
});
function node(tag, text) {
  const result = document.createElement(tag);
  result.textContent = text;
  return result;
}

export function createRoleInputs(container) {
  return Object.fromEntries(Object.entries(ROLE_LABELS).map(([role, label]) => {
    const field = node('label', label);
    const select = node('select', '');
    select.name = role;
    for (const frame of ['', ...FRAME_ORDER]) {
      const option = node('option', frame || 'Nessuno');
      option.value = frame;
      select.append(option);
    }
    field.append(select);
    container.append(field);
    return [role, select];
  }));
}

export function brokerBudgetSummary(budget, now = Date.now()) {
  const count = Number.isFinite(budget?.usedMinute) ? budget.usedMinute + ' richieste storiche nell’ultimo minuto' :
    'Conteggio gateway in attesa';
  return count + (Number.isFinite(budget?.pending) ? ' · ' + budget.pending + ' in corso o in coda' : '') +
    (budget?.spacingMs ? ' · intervallo gateway ' + budget.spacingMs + ' ms' : '') +
    (budget?.retryAt > now ? ' · pausa Open API fino alle ' + time(budget.retryAt) : '');
}

export function renderMultiPanel(panel, context, budget, profile, format, connection, minute) {
  if (!panel.open) return;
  const content = panel.querySelector('#mtf-content');
  panel.querySelector('#mtf-profile').value = profile;
  const quota = panel.querySelector('#mtf-quota');
  const broker = budget.provider === 'cTrader demo';
  quota.textContent = broker ? 'cTrader demo · ' + brokerBudgetSummary(budget) :
    'Twelve Data · ' + budget.usedMinute + '/' + budget.perMinute + ' nell’ultimo minuto · ' +
    budget.usedDay + '/' + budget.perDay + ' nelle ultime 24 ore · riserva ' + budget.reserve +
    (budget.blockedUntil > Date.now() ? ' · pausa fino alle ' + time(budget.blockedUntil) : '');
  const list = node('ul', '');
  const details = node('div', '');
  if (context) {
    details.append(node('b', scenarios[context.scenario.type]),
      node('div', 'Direzione guida ' + directions[context.direction].toLowerCase()),
      node('div', 'Confluenza ' + descriptions[context.confluence.directional].toLowerCase() +
        ' · contesto ' + descriptions[context.confluence.contextQuality].toLowerCase() +
        ' · setup ' + descriptions[context.confluence.setupQuality].toLowerCase()));
    for (const [label, items] of [['Motivi', context.reasons], ['Conflitti', context.conflicts],
      ['Conferma da osservare', context.scenario.confirmation.map(item => item.text + (item.level !== null ? ' · ' + format(item.level) : ''))],
      ['Invalidazione', context.invalidation.map(item => item.text + (item.level !== null ? ' · ' + format(item.level) : ''))]]) {
      if (items.length) details.append(node('div', label + ' · ' + items.join('. ')));
    }
  } else details.append(node('b', 'Dati insufficienti'));
  if (connection) details.append(node('div', connection));
  for (const frame of broker ? [...FRAME_ORDER, 'M1'] : FRAME_ORDER) {
    const { context: analysis, data } = frame === 'M1' ? { data: minute } : context?.frames[frame] ?? {};
    const role = Object.keys(context?.roles ?? {}).find(role => context.roles[role] === frame);
    const li = node('li', '');
    li.append(node('b', frame + (role ? ' · ' + ROLE_LABELS[role] : '')),
      node('div', data ? data.message + (data.source === 'local' ? ' · aggregato da ' + data.sourceFrame :
        data.source === 'native' ? ' · ' + data.provider + ' nativo' : '') + ' · chiusura ' + time(data.lastCloseAt) +
        (broker && data.expectedCloseAt ? ' · prossima attesa ' + time(data.expectedCloseAt) : '') +
        ' · osservata ' + time(data.lastObservationAt) + ' · ' + data.availableBars + '/' + data.requiredBars + (frame === 'M1' ? ' barre · sincronizzazione ausiliaria' : ' barre per il warm-up') : 'In attesa di dati'));
    if (analysis) {
      li.append(node('div', 'Direzione ' + directions[analysis.direction].toLowerCase() +
        ' · struttura ' + directions[analysis.structure.external.direction].toLowerCase() +
        ' · regime ' + regimes[analysis.regime].toLowerCase()),
      node('div', 'ADX ' + number(analysis.momentum.adx) + ' · RSI ' + number(analysis.momentum.rsi) +
        ' · ROC ' + number(analysis.momentum.roc) + '%' + (analysis.momentum.weakening ? ' · in indebolimento' : '')));
    }
    list.append(li);
  }
  content.replaceChildren(details, list);
}
