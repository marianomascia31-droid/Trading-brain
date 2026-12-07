import { profitSettings } from '../institutional/profit.js';

export const MANAGEMENT = Object.freeze({
  original: 'Gestione originale',
  partials: 'TP1 / TP2 / TP3',
  breakeven: 'Breakeven a 1R',
  atr: 'Trailing ATR ×2',
  structure: 'Trailing strutturale',
  progressive: 'Protezione progressiva'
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
