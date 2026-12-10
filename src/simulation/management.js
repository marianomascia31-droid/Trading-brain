import { assessStructuralRisk, rewardRisk } from '../strategies/risk.js';
import { profitSettings } from '../institutional/profit.js';

export const MANAGEMENT = Object.freeze({
  original: 'Gestione originale',
  partials: 'TP1 / TP2 / TP3',
  breakeven: 'Breakeven a 1R',
  atr: 'Trailing ATR ×2',
  structure: 'Trailing strutturale',
  progressive: 'Protezione progressiva'
});

export const RESEARCH_MANAGEMENT = Object.freeze({
  'atr-stop': 'Stop ATR e target fisso',
  'structural-target': 'Stop strutturale e target aggiornabile',
  'momentum-exit': 'Uscita per deterioramento momentum',
  'regime-exit': 'Uscita per cambio di regime'
});

export function managementPlan(id) {
  if (!Object.hasOwn(MANAGEMENT, id)) throw new RangeError('Gestione sperimentale non valida');
  const plans = {
    original: {},
    partials: { targets: [1/3, 2/3, 1], fractions: [1/3, 1/3, 1/3] },
    breakeven: { breakEvenR: 1 },
    atr: { trailingATR: 2 },
    structure: { trailingStructure: true },
    progressive: { lockLadder: [{ after: 1, lock: 0 }, { after: 2, lock: .5 }, { after: 3, lock: 1 }] }
  };
  return profitSettings({ enabled: id !== 'original', partialsEnabled: id === 'partials', breakEven: false, ...plans[id] });
}

export function researchRisk(mode, { bar, result, choice, context, settings }) {
  const { direction } = choice, reference = bar.c, atr = result.atr;
  if (!(atr > 0) || ![1, -1].includes(direction)) return null;
  if (mode === 'atr-stop') {
    const stop = reference - direction * 2 * atr, target = reference + direction * 4 * atr;
    const rr = rewardRisk(direction, reference, stop, target);
    return rr == null || rr < settings.minimumRR ? null : { stop, target, rr, anchor: stop, minimumRR: settings.minimumRR, trailingATR: 0 };
  }
  if (mode !== 'structural-target' || context?.dataQuality.status !== 'good') return null;
  const scale = context.structure.internal;
  const pivot = direction > 0 ? scale.low : scale.high;
  if (!pivot || pivot.broken || !Number.isFinite(pivot.confirmedAt) || pivot.confirmedAt > bar.end ||
      (pivot.observedAt != null && pivot.observedAt > context.asOf)) return null;
  const targets = (direction > 0 ? context.levels.resistances : context.levels.supports).map(row => row.price);
  return assessStructuralRisk({ direction, reference, anchor: pivot.price, targets, atr, settings }).risk ?? null;
}

export function observeResearchExit(position, bar, at, context, mode) {
  if (!['momentum-exit', 'regime-exit', 'structural-target'].includes(mode) || position.exitIntent) return;
  if (context?.dataQuality.status !== 'good' || !Number.isFinite(context.asOf) || context.asOf > at ||
      context.lastBar?.end !== bar.end) {
    position.researchAdverse = 0;
    return;
  }
  if (mode === 'structural-target') {
    const { direction, risk, target } = position;
    if (!risk || !position.entry) return;
    const distance = Math.abs(position.entry.price - risk.stop);
    const candidates = (direction > 0 ? context.levels.resistances : context.levels.supports).map(row => row.price)
      .filter(price => Number.isFinite(price) && direction * (price - bar.c) > 0 &&
        direction * (price - position.entry.price) >= risk.minimumRR * distance &&
        direction * ((risk.pendingTarget?.price ?? target) - price) > 0);
    if (candidates.length) risk.pendingTarget = { price: direction > 0 ? Math.min(...candidates) : Math.max(...candidates), observedAt: at };
    return;
  }
  const opposite = position.direction > 0 ? 'down' : 'up';
  const adverse = mode === 'momentum-exit' ?
    context.momentum.direction === opposite && Number.isFinite(context.momentum.roc) && position.direction * context.momentum.roc < 0 :
    context.trend === opposite;
  position.researchAdverse = adverse ? (position.researchAdverse ?? 0) + 1 : 0;
  if (position.researchAdverse >= 2) position.exitIntent = { reason: mode === 'momentum-exit' ?
    'DETERIORAMENTO_MOMENTUM' : 'CAMBIO_REGIME', reference: bar.c, observedAt: at };
}
