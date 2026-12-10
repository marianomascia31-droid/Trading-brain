import { ADAPTIVE_SELECTOR, MOMENTUM_FILTERS } from './optimization.js';
import { MOMENTUM } from '../momentum/variants.js';

const names = {
  ...Object.fromEntries(Object.entries(MOMENTUM_FILTERS).map(([id, name]) => [id, [name]])),
  [ADAPTIVE_SELECTOR]: ['Selettore di regime'],
  ...Object.fromEntries(Object.entries(MOMENTUM).map(([id, name]) => [id, [name]])),
  baseline: ['Core Momentum', 'Baseline V2'],
  'baseline-no-range': ['Momentum No Range'],
  trend: ['Trend Flow', 'Trend Following'],
  pullback: ['Trend Recovery', 'Pullback'],
  breakout: ['Level Break', 'Breakout'],
  reversal: ['Structure Shift', 'Reversal'],
  range: ['Range Edge', 'Range Trading'],
  'compression-breakout': ['Volatility Release', 'Compression Breakout'],
  'structure-flow': ['Structure Flow'],
  'opening-pulse': ['Opening Pulse'],
  'institutional-fusion': ['Institutional Fusion']
};
const labels = new Map(Object.entries(names).flatMap(([id, [label, old]]) =>
  [[id, label], ...(old ? [[old, label]] : [])]));

export const strategyLabel = (id, fallback = id) => labels.get(id) ?? labels.get(fallback) ?? fallback;
export function strategyReason(reason) {
  const prefix = 'Precedenza al setup ';
  return reason?.startsWith(prefix) ? prefix + strategyLabel(reason.slice(prefix.length)) : reason;
}

export function variantLabel(id, previous) {
  if (id === 'baseline-no-range') return strategyLabel(id);
  if (id.startsWith('baseline-')) return previous.replace(/^Baseline\b/, strategyLabel('baseline'));
  return strategyLabel(id, previous);
}
