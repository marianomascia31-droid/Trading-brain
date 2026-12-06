const COST_FIELDS = ['spreadBps', 'slippageBps', 'commissionBps', 'commissionFixed', 'overnightBps'];
const BROKER_COSTS = ['spreadTicks', 'slippageTicks', 'commissionPerLot', 'overnightBps'];

function scale(config, fields, factor) {
  return { ...config, ...Object.fromEntries(fields.filter(key => config?.[key] != null).map(key => [key, config[key] * factor])) };
}

export function labScenarios(options) {
  const { lab, variant = options.variants?.[0] } = options;
  if (lab === 'thresholds') return [70, 80, 90].map(threshold => ({ variant, threshold, labLabel: 'Soglia ' + threshold }));
  if (lab !== 'costs') return null;
  return [1, 0.5, 1.5].map(factor => ({
    variant, labLabel: 'Costi ×' + factor.toLocaleString('it-IT'), costMultiplier: factor,
    costs: scale(options.costs, COST_FIELDS, factor),
    capital: options.capital && {
      ...options.capital, brokers: Object.fromEntries(Object.entries(options.capital.brokers)
        .map(([symbol, spec]) => [symbol, scale(spec, BROKER_COSTS, factor)]))
    }
  }));
}

export const ENTRY_CHECKS = Object.freeze({
  position: 'Posizione già aperta o pendente', cooldown: 'Pausa tra operazioni', feed: 'Candela non utilizzabile',
  initial: 'Inizializzazione della serie', inactive: 'Ingressi sospesi', warmup: 'Storico insufficiente',
  threshold: 'Score sotto soglia', filter: 'Vincoli della variante', forming: 'Setup in formazione',
  invalidated: 'Setup invalidato', noTrade: 'Decisione NO TRADE', entered: 'Segnale emesso', conflict: 'Setup non allineato al trigger'
});

export function countEntryCheck(counts, code) {
  counts[code] = (counts[code] ?? 0) + 1;
}

export function strategyExclusion(counts, { id, status, reason }) {
  if (status !== 'excluded' && status !== 'forming') return;
  const rows = counts[id] ??= {};
  const safeReason = reason?.startsWith('Dati confermati insufficienti:') ? 'Dati confermati insufficienti' :
    (reason || 'Condizioni insufficienti');
  const label = Object.hasOwn(rows, safeReason) || Object.keys(rows).length < 25 ? safeReason : 'Altri motivi';
  countEntryCheck(rows, label);
}
