import { strategyLabel, strategyReason } from './strategies/names.js';
import { frames, GRACE, nyDate, session } from './market.js';
import { strategies } from './strategies/registry.js';

const DAY = frames.D1.ms;
export function expectedTrigger(instrument, frame, lastEnd, now) {
  const size = frames[frame].ms, day = nyDate(now);
  for (let offset = 0; offset < 8; offset++) {
    const hours = session(instrument.market, day + offset * DAY);
    if (!hours || hours.end + GRACE <= now) continue;
    if (frame === 'D1') return hours.end + GRACE;
    const anchor = lastEnd >= hours.start && lastEnd < hours.end ? lastEnd : hours.start;
    const steps = Math.max(1, Math.floor((now - GRACE - anchor) / size) + 1);
    return Math.min(anchor + steps * size, hours.end) + GRACE;
  }
  return null;
}

export function renderDecisionDiagnostics(container, { frame, threshold, cycle, decision, next, error, active, selected, study }) {
  const date = value => value == null ? '—' : new Date(value).toLocaleString('it-IT');
  const label = (tag, value) => {
    const item = document.createElement(tag);
    item.textContent = value;
    return item;
  };
  const outcomes = document.createElement('ul');
  const rows = decision?.strategies ?? (active ? strategies.map(strategy => ({
    name: strategy.name, id: strategy.id, score: null, reason: 'In attesa di valutazione: ' +
      (error ?? decision?.reason ?? cycle?.reason ?? 'nessuna candela confermata')
  })) : []);
  for (const strategy of rows) {
    const item = label('li', strategyLabel(strategy.id, strategy.name) + ' · ' + (strategy.score == null ? 'score non calcolabile' : strategy.score + '/100') +
      ' · ' + strategyReason(strategy.reason) + (strategy.status === 'selected' ? ' · selezionata' : ''));
    outcomes.append(item);
  }
  container.replaceChildren(
    label('div', (study ? strategyLabel(study) + ' · solo analisi' : active ? 'Multi-strategia sperimentale' : strategyLabel('baseline')) + ' · trigger ' + frame +
      (selected !== frame ? ' · grafico ' + selected : '') + ' · soglia ' + threshold),
    label('div', 'Ultimo ciclo ' + date(cycle?.at) + ' · ' + (error ?? cycle?.reason ?? 'In attesa del feed')),
    label('div', 'Ultima valutazione ' + date(decision?.observedAt) + ' · candela ' + date(decision?.candleCloseAt)),
    label('div', 'Prossimo trigger atteso ' + date(next)),
    ...(outcomes.childElementCount ? [outcomes] : [label('div', study ? 'Emissione sospesa in attesa di regole operative validate' : 'Nessuna valutazione multi-strategia disponibile')]));
}
