import { ENTRY_AGE } from '../engine.js';
import { strategyLabel } from '../strategies/names.js';

const positive = value => Number.isFinite(value) && value > 0;
export const SIGNAL_LABELS = Object.freeze({
  open: 'Posizione paper aperta', closed: 'Posizione paper chiusa', cancelled: 'Ingresso paper annullato',
  invalid: 'Segnale invalidato', outside: 'Prezzo fuori dall’intervallo', expired: 'Segnale scaduto',
  unavailable: 'In attesa di un prezzo verificabile', available: 'Ingresso valutabile'
});

export function manualSignal(mark, position, quote, now) {
  const match = position?.id === mark.positionId ? position : null;
  const plan = mark.manual ?? {};
  const brokerPrice = positive(quote?.bid) && positive(quote?.ask) && quote.bid <= quote.ask &&
    Number.isFinite(quote.at) && quote.at <= now && now - quote.at <= 15_000 ?
    (mark.direction > 0 ? quote.ask : quote.bid) : null;
  const expiry = Math.min(mark.observedAt + ENTRY_AGE, match?.setup?.expiresAt ?? plan.expiresAt ?? Infinity);
  const stop = plan.stop ?? mark.risk?.stop;
  const target = plan.target ?? mark.risk?.target;
  const range = plan.entryRange;
  const bounded = Array.isArray(range) && range.length === 2 && range.every(positive) && range[0] <= range[1];
  let status;
  if (match?.status === 'closed') status = 'closed';
  else if (match?.status === 'open') status = 'open';
  else if (match?.status === 'cancelled') status = 'cancelled';
  else if (Number.isFinite(plan.invalidatedAt) && plan.invalidatedAt <= now) status = 'invalid';
  else if (!Number.isFinite(mark.observedAt) || mark.observedAt > now || now >= expiry) status = 'expired';
  else if (!brokerPrice || !positive(stop) || !positive(target)) status = 'unavailable';
  else if (mark.direction * (brokerPrice - stop) <= 0 || mark.direction * (target - brokerPrice) <= 0) status = 'invalid';
  else if (bounded && (brokerPrice < range[0] || brokerPrice > range[1])) status = 'outside';
  else status = 'available';
  return { status, expiry, brokerPrice, stop, target, range: bounded ? range : null,
    name: strategyLabel(match?.setup?.strategyId ?? mark.strategyName ?? 'baseline', match?.setup?.name ?? mark.strategyName) };
}

export function searchInstruments(rows, { query = '', category, favorites = [], recent = [] } = {}) {
  const norm = value => String(value ?? '').toLocaleLowerCase('it-IT').replace(/[^\p{L}\p{N}]/gu, '');
  const key = norm(query);
  const matches = rows.filter(row =>
    (category === 'favorites' ? favorites.includes(row.id) :
      category === 'recent' ? recent.includes(row.id) : !category || category === row.market) &&
    [row.id, row.name, row.label, row.brokerName].some(value => norm(value).includes(key)));
  return category === 'recent' ? matches.sort((a, b) => recent.indexOf(a.id) - recent.indexOf(b.id)) : matches;
}

export function sparkline(bars) {
  const prices = bars.slice(-24).map(bar => bar.c).filter(positive);
  if (prices.length < 2) return null;
  const high = Math.max(...prices), low = Math.min(...prices);
  return prices.map((price, i) => (i * 50 / (prices.length - 1)).toFixed(1) + ',' +
    (high === low ? 12 : 22 - (price - low) / (high - low) * 20).toFixed(1)).join(' ');
}
