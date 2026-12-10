import { ADAPTIVE_SELECTOR, MOMENTUM_FILTERS } from '../strategies/optimization.js';
import { MOMENTUM } from '../momentum/variants.js';
import { PROFILES } from '../capital/engine.js';
import { MANAGEMENT, RESEARCH_MANAGEMENT } from './management.js';
import { ALL_VARIANTS, FUSION_VARIANTS } from './data.js';
import { isPriceStudy } from '../price-action/modules.js';
import { FUSION } from '../institutional/decision.js';
const COST_FIELDS = ['spreadBps', 'slippageBps', 'commissionBps', 'commissionFixed', 'overnightBps'];
const BROKER_COSTS = ['spreadTicks', 'slippageTicks', 'commissionPerLot', 'commissionQuotePerLot', 'overnightBps'];

function scale(config, fields, factor) {
  return { ...config, ...Object.fromEntries(fields.filter(key => config?.[key] != null).map(key => [key, config[key] * factor])) };
}

export const GLOBAL_AUDIT_LAB = 'global-audit';
export const globalAuditVariants = ALL_VARIANTS.map(([id]) => id).filter(id => !isPriceStudy(id) && !Object.hasOwn(MOMENTUM_FILTERS, id) && id !== ADAPTIVE_SELECTOR);
export const OPTIMIZATION_LAB = 'strategy-optimization';
export const optimizationVariants = ['baseline', 'baseline-no-range', ...Object.keys(MOMENTUM_FILTERS), ADAPTIVE_SELECTOR];
export const ORIGINAL_RISK_LAB = 'original-risk';
export const auditLabs = ['management', 'margin', 'fusion-thresholds'];
export const momentumLabs = ['momentum', 'momentum-thresholds', 'momentum-risk', 'momentum-costs', 'momentum-parameters'];
export const momentumVariants = ['baseline', ...Object.keys(MOMENTUM)];
const riskProfiles = ['conservative', 'moderate', 'dynamic', 'aggressive', 'scalping', 'stress'];

function momentumScenarios(options) {
  const { lab, capital } = options;
  if (!capital) throw new RangeError('Il confronto Momentum richiede capitale avanzato EUR');
  const axes = lab === 'momentum' ? ['base', 'thresholds', 'risk', 'costs', 'parameters'] : ['base', lab.slice('momentum-'.length)];
  return momentumVariants.flatMap(variant => {
    const threshold = options.threshold ?? 80;
    const plan = { variant, threshold, scenarioKey: variant, ...(variant === 'baseline' ? { management: 'original' } : {}) };
    return [plan, ...axes.flatMap(axis => {
      if (axis === 'thresholds') return [70, 80, 90].filter(value => value !== threshold).map(value => ({
        ...plan, threshold: value, scenarioKey: variant + '@threshold-' + value, labLabel: 'Soglia ' + value
      }));
      if (axis === 'risk') return riskProfiles.map(profile => {
        const { percent } = PROFILES[profile];
        return { ...plan, scenarioKey: variant + '@risk-' + percent, labLabel: 'Rischio ' + percent + '%',
          capital: { ...capital, mode: 'percent', profile, profiles: { ...capital.profiles, [profile]: percent } } };
      });
      if (axis === 'parameters' && variant !== 'baseline') return [1.75, 2].map(value => ({
        ...plan, momentumMinimumRR: value, scenarioKey: variant + '@rr-' + value, labLabel: 'R/R minimo ' + value
      }));
      if (axis === 'costs') return [.5, 1.5, 2].map(factor => ({
        ...plan, scenarioKey: variant + '@costs-' + factor, labLabel: 'Attriti ×' + factor, costMultiplier: factor,
        capital: { ...capital, brokers: Object.fromEntries(Object.entries(capital.brokers).map(([id, spec]) =>
          [id, scale(spec, ['spreadTicks', 'commissionPerLot', 'commissionQuotePerLot', 'slippageTicks'], factor)])) }
      }));
      return [];
    })];
  });
}

function originalRiskScenarios({ capital, threshold = 80 }) {
  if (!capital) throw new RangeError('Il confronto Original richiede capitale avanzato EUR');
  const base = { variant: 'baseline', threshold, management: 'original' };
  const scenarios = [{ ...base, scenarioKey: 'baseline', labLabel: 'Configurazione scelta' }];
  const currentRisk = capital.mode === 'percent' ? capital.profiles[capital.profile] : null;
  for (const profile of ['moderate', 'dynamic', 'aggressive']) {
    const { percent } = PROFILES[profile];
    for (const marginLimitPercent of [30, 50, 70]) {
      if (currentRisk === percent && capital.marginLimitPercent === marginLimitPercent) continue;
      scenarios.push({ ...base, scenarioKey: 'baseline@risk-' + percent + '-margin-' + marginLimitPercent,
        labLabel: 'Rischio ' + percent + '% · margine ≤ ' + marginLimitPercent + '%',
        capital: { ...capital, mode: 'percent', profile, marginLimitPercent,
          profiles: { ...capital.profiles, [profile]: percent } } });
    }
  }
  return scenarios;
}

export function labScenarios(options) {
  const { lab, variant = options.variants?.[0] } = options;
  if (lab === GLOBAL_AUDIT_LAB) {
    if (!options.capital) throw new RangeError('Il confronto globale richiede capitale avanzato EUR');
    return globalAuditVariants.map(id => ({ variant: id, scenarioKey: id,
      ...(id === 'baseline' ? { management: 'original' } : {}) }));
  }
  if (lab === OPTIMIZATION_LAB) {
    if (!options.capital) throw new RangeError('L’ottimizzazione richiede capitale avanzato EUR');
    const base = optimizationVariants.map(variant => ({ variant, scenarioKey: variant }));
    const management = Object.entries(MANAGEMENT).filter(([id]) => id !== 'original').map(([id, labLabel]) =>
      ({ variant: 'baseline-no-range', management: id, scenarioKey: 'baseline-no-range@' + id, labLabel }));
    const research = Object.entries(RESEARCH_MANAGEMENT)
      .map(([id, labLabel]) => ({ variant: 'baseline-no-range', researchManagement: id,
        scenarioKey: 'baseline-no-range@' + id, labLabel }));
    const stresses = base.filter(row => ['baseline', 'baseline-no-range', ADAPTIVE_SELECTOR].includes(row.variant)).flatMap(row =>
      [1.5, 2].map(factor => ({ ...row, scenarioKey: row.variant + '@costs-' + factor, costMultiplier: factor,
        labLabel: 'Costi ×' + factor, capital: { ...options.capital,
          brokers: Object.fromEntries(Object.entries(options.capital.brokers).map(([id, spec]) => [id, scale(spec, BROKER_COSTS, factor)])) } })));
    return [...base, ...management, ...research, ...stresses];
  }
  if (lab === ORIGINAL_RISK_LAB) return originalRiskScenarios(options);
  if (momentumLabs.includes(lab)) return momentumScenarios(options);
  if (lab === 'management') return [{ variant: 'baseline', scenarioKey: 'baseline', management: 'original' },
    ...Object.entries(MANAGEMENT).map(([management, labLabel]) =>
      ({ variant: FUSION, management, labLabel, scenarioKey: FUSION + '@' + management }))];
  if (lab === 'margin') return [0, 30, 50, 70].map(marginLimitPercent => ({
    variant: FUSION, scenarioKey: FUSION + '@margin-' + marginLimitPercent, management: 'original',
    capital: { ...options.capital, marginLimitPercent },
    labLabel: marginLimitPercent ? 'Margine ≤ ' + marginLimitPercent + '%' : 'Margine senza limite aggiuntivo'
  }));
  if (lab === 'fusion-thresholds') return ['baseline', FUSION].flatMap(id => [70, 80, 90].map(threshold => ({
    variant: id, threshold, management: 'original', scenarioKey: id + '@' + threshold, labLabel: 'Soglia ' + threshold
  })));
  if (lab === 'thresholds') return [70, 80, 90].map(threshold => ({ variant, threshold, labLabel: 'Soglia ' + threshold }));
  if (lab === 'fusion') return [FUSION, ...FUSION_VARIANTS.map(([id]) => id)].map(id =>
    ({ variant: id, labLabel: id === FUSION ? 'Selezione configurata' : 'Setup isolato' }));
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
  intelligence: 'Esclusione macro, intermarket o modello di ricerca', threshold: 'Score sotto soglia', filter: 'Vincoli della variante', forming: 'Setup in formazione',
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

export const FUNNEL_TOTALS = ['evaluations', 'patterns', 'triggers', 'eligible', 'signals', 'entries', 'closed', 'cancelled', 'unfilled'];
const FUNNEL_BREAKDOWN = ['satisfied', 'missing', 'patternTypes', 'blocks', 'scores', 'contributions', 'cancellationReasons', 'lifecycle', 'constraints', 'triggerDispositions', 'triggerRegimes', 'triggerReasons'];
const sum = (object, key, quantity = 1) => { object[key] = (object[key] ?? 0) + quantity; };

export function createFunnel() {
  const rows = new Map();
  function get(id) {
    if (!rows.has(id)) rows.set(id, { id, ...Object.fromEntries(FUNNEL_TOTALS.map(key => [key, 0])),
      ...Object.fromEntries(FUNNEL_BREAKDOWN.map(key => [key, Object.create(null)])) });
    return rows.get(id);
  }
  return {
    add: get,
    constraint(id, reason) { sum(get(id).constraints, reason); },
    decision(detail, { observedSeparately = false } = {}) {
      if (detail.block === 'disabled') return;
      const row = get(detail.id);
      row.evaluations++;
      if (detail.eligible) row.eligible++;
      if (detail.pattern && !observedSeparately) { row.patterns++; sum(row.patternTypes, detail.pattern); }
      if (detail.trigger && !observedSeparately) row.triggers++;
      if (detail.block) sum(row.blocks, detail.block);
      if (detail.scoreBelow && detail.block !== 'score') sum(row.blocks, 'score');
      if (Number.isFinite(detail.score)) sum(row.scores, detail.score);
      for (const item of detail.contributions ?? []) {
        sum(row.contributions, item.label + ' ' + item.points + '/' + item.weight);
      }
      for (const value of new Set(detail.satisfied ?? [])) sum(row.satisfied, value);
      const reason = detail.reason?.startsWith('Dati confermati insufficienti:') ? 'Dati confermati insufficienti (warm-up, lacune o freschezza)' : detail.reason;
      for (const value of new Set(detail.missing ?? (detail.block && reason ? [reason] : []))) sum(row.missing, value);
    },
    pattern(id, name) { const row = get(id); row.patterns++; sum(row.patternTypes, name); },
    transition(id, state, reason) {
      const row = get(id);
      if (state === 'confirmed') row.triggers++;
      else sum(row.lifecycle, reason);
    },
    disposition(id, outcome, regimes, reason) {
      const row = get(id);
      sum(row.triggerDispositions, outcome);
      if (regimes) sum(row.triggerRegimes, regimes);
      if (reason) sum(row.triggerReasons, outcome + ' · ' + reason);
    },
    execution(id, stage, reason) {
      const row = get(id);
      row[stage]++;
      if (reason) sum(row.cancellationReasons, reason);
    },
    report(pendingId) {
      return [...rows.values()].map(row => ({ ...structuredClone(row), unfilled: Number(row.id === pendingId) }));
    }
  };
}

export function funnelCsv(reports) {
  const cols = ['variant', 'scenario', 'configuration', 'threshold', 'capitalModel', 'instrument', 'timeframe', 'strategy_or_setup', 'metric', 'detail', 'count'];
  const quote = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';
  const lines = [cols.join(',')];
  for (const report of reports) {
    for (const row of report.funnel ?? []) {
      const prefix = [report.variant, report.labLabel, report.fusion?.enabled?.join('|'), report.threshold,
        report.capitalModel, report.instrument, report.frame, row.id];
      for (const key of FUNNEL_TOTALS) lines.push([...prefix, key, '', row[key]].map(quote).join(','));
      for (const key of FUNNEL_BREAKDOWN) {
        for (const [detail, count] of Object.entries(row[key])) lines.push([...prefix, key, detail, count].map(quote).join(','));
      }
    }
  }
  return lines.join('\r\n') + '\r\n';
}
