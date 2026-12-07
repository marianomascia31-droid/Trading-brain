import { baseline, strongest } from '../strategy.js';
import { frames } from '../market.js';
import { rewardRisk } from '../strategies/risk.js';
import { profitSettings } from '../institutional/profit.js';

export const MOMENTUM = Object.freeze({
  'momentum-plus': 'Core Momentum Plus',
  'momentum-precision': 'Core Momentum Precision',
  'momentum-adaptive': 'Core Momentum Adaptive',
  'momentum-scalping': 'Core Momentum Scalping',
  'momentum-pro': 'Core Momentum Pro'
});
export const isMomentum = id => Object.hasOwn(MOMENTUM, id);
export const requiresMomentumGuide = id => id === 'momentum-precision';
const partialTargets = [1 / 3, 2 / 3, 1], partialFractions = [.30, .30, .40];
const momentumPartials = profitSettings({ enabled: true, targets: partialTargets, fractions: partialFractions, breakEven: false });
export const momentumProfit = profitSettings({ enabled: true, targets: partialTargets,
  fractions: partialFractions, breakEvenR: 1, trailingATR: 2, trailingStructure: true,
  lockLadder: [{ after: 1.5, lock: .25 }, { after: 2, lock: .5 }, { after: 2.5, lock: 1 }] });

export const momentumProfitPlan = setup => setup?.profitMode === 'pro' ? momentumProfit :
  setup?.profitMode === 'partials' ? momentumPartials : undefined;

function precision(context, snapshot, direction, bar, at, atr) {
  const guide = snapshot?.frames?.[snapshot?.roles?.structure];
  const operating = snapshot?.frames?.[snapshot?.roles?.operating];
  const macro = snapshot?.roles?.general ? snapshot.frames?.[snapshot.roles.general] : null;
  const ready = item => item?.data?.status === 'ready' && item.context?.asOf <= at;
  if (!(snapshot?.observedAt <= at && ready(guide)) || (snapshot?.roles?.operating && !ready(operating)) ||
      (snapshot?.roles?.general && !ready(macro))) return { block: 'data', reason: 'Guida, contesto operativo o macro non disponibili' };
  const aligned = [guide, operating, macro].filter(Boolean).map(item => item.context);
  if (guide.context.direction !== direction || guide.context.structure.external.direction !== direction ||
      context.structure.internal.direction !== direction ||
      aligned.some(item => item.direction !== direction && item.direction !== 'neutral' ||
        ['up', 'down'].includes(item.structure.external.direction) && item.structure.external.direction !== direction)) {
    return { block: 'structure', reason: 'Direzione e strutture interna, guida e macro non allineate' };
  }
  const long = direction === 'up';
  const pivot = long ? context.structure.internal.low : context.structure.internal.high;
  if (!pivot || pivot.broken || !(pivot.observedAt <= at) || (long ? pivot.price >= bar.c : pivot.price <= bar.c)) return { block: 'structure', reason: 'Swing di difesa confermato assente' };
  const boundary = (long ? context.levels.resistances : context.levels.supports)
    .find(level => level.distance > 0 && level.strength >= 35 && level.firstConfirmedAt <= at);
  return { anchor: pivot.price, distance: Math.abs(bar.c - pivot.price) + .25 * atr,
    target: boundary?.price, explanation: 'Struttura interna ed esterna allineate e livello di difesa confermato' };
}

export function momentumSpread(spec, bar, costs) {
  if (spec?.tickSize > 0 && (bar?.spreadTicks ?? spec.spreadTicks) >= 0) {
    return (bar?.spreadTicks ?? spec.spreadTicks) * spec.tickSize;
  }
  return costs && Number.isFinite(costs.spreadBps) ? bar.c * costs.spreadBps / 10_000 : null;
}

function scalpingNetRR(distance, reward, spread, spec, quoteToEur) {
  const conversion = quoteToEur ?? spec.quoteToEur;
  const pointEur = (spec.tickValue > 0 ? spec.tickValue / spec.tickSize : spec.contractSize) * conversion;
  const cost = spread + 2 * spec.slippageTicks * spec.tickSize + 2 * spec.commissionPerLot / pointEur;
  return Number.isFinite(cost) && distance > 0 ? (reward - cost) / (distance + cost) : null;
}

export function evaluateMomentum({ variant, history, bar, at, frame, threshold, context, snapshot, spread, spec, capitalAvailable, partials = false, minimumRR = 1.5 }) {
  const result = history.at(-1)?.t === bar.t ? baseline.evaluate(history) : null;
  const choice = result && strongest(result);
  const direction = choice?.direction, bias = direction > 0 ? 'up' : 'down';
  const score = choice?.score ?? null, contributions = choice?.contributions ?? [];
  let technical;
  const regime = () => technical?.regime ?? 'unknown';
  const version = variant + '/1';
  const assessment = (reason, block, setup) => ({ state: setup ? 'confirmed' : 'noTrade', reason,
    observedAt: at, candleCloseAt: bar.end, setup,
    strategies: [{ id: variant, status: setup ? 'candidate' : 'excluded', reason, block, eligible: Boolean(setup),
      score, contributions, regime: regime(), compatible: Boolean(setup) }] });
  if (!result || bar.end > at || (bar.availableAt ?? bar.end) > at) return assessment('Candela o storico confermato insufficiente', 'data');
  if (score < threshold) return assessment('Score tecnico Core Momentum sotto soglia ' + threshold, 'score');

  technical = typeof context === 'function' ? context() : context;
  if (technical?.dataQuality?.status !== 'good' || technical.lastBar?.end !== bar.end ||
      technical.lastBar.c !== bar.c || !(technical.asOf <= at)) {
    return assessment('Candela o contesto confermato insufficiente', 'data');
  }
  context = technical;
  if (![1.5, 1.75, 2].includes(minimumRR)) throw new RangeError('Sensibilità R/R Momentum non valida');
  if (partials && !capitalAvailable) return assessment('I target parziali richiedono capitale avanzato', 'capital');
  const { atr } = result;
  const tech = context.momentum;
  const barPosition = bar.h > bar.l ? direction * (2 * bar.c - bar.h - bar.l) / (bar.h - bar.l) : 0;
  let plan = { distance: 1.5 * atr, ratio: 2, minimumRR, explanation: 'Score Core Momentum e livelli ATR' };
  switch (variant) {
    case 'momentum-plus':
      if (context.volatility.abnormal || context.volatility.compression || !(direction * tech.roc > 0) || tech.weakening) {
        return assessment('Momentum debole, compressione o volatilità anomala', 'momentum-volatility');
      }
      if (barPosition < .25 || context.patterns.some(item => item.direction === bias && ['falseBreakout', 'sweep'].includes(item.type))) {
        return assessment('Chiusura debole o rottura respinta osservata', 'false-breakout');
      }
      plan.explanation = 'Momentum direzionale e chiusura nella parte estrema della candela';
      break;
    case 'momentum-precision': {
      const structure = precision(context, snapshot, bias, bar, at, atr);
      if (structure.block) return assessment(structure.reason, structure.block);
      plan = { ...plan, ...structure, ratio: 2.5 };
      break;
    }
    case 'momentum-adaptive':
      if (context.trend === 'unknown') return assessment('Regime unknown esplicitamente escluso', 'unknown');
      if (context.volatility.abnormal) return assessment('Volatilità anomala', 'volatility');
      if (context.trend === 'range') {
        const { previousHigh, previousLow } = context.levels;
        const width = previousHigh - previousLow;
        const edge = direction > 0 ? previousLow : previousHigh;
        if (!(width > 0 && direction * (bar.c - edge) >= 0 && direction * (bar.c - edge) <= width * .35) ||
            !context.patterns.some(item => item.type === 'rejection' && item.direction === bias)) {
          return assessment('Lateralità: serve un rifiuto sul bordo del range osservato', 'range');
        }
        plan = { ...plan, anchor: edge, distance: Math.abs(bar.c - edge) + .35 * atr, target: direction > 0 ? previousHigh : previousLow,
          explanation: 'Rifiuto sul bordo del range, target sul bordo opposto' };
      } else {
        if (context.trend !== bias) return assessment('Trend contrario allo score', 'regime');
        plan = { ...plan, distance: 1.75 * atr, ratio: 2.25, explanation: 'Trend coerente, stop e target adattati al regime' };
      }
      break;
    case 'momentum-scalping': {
      if (frame !== 'M5') return assessment('Scalping richiede un trigger M5', 'timeframe');
      if (!capitalAvailable || !spec || !Number.isFinite(spread) || !(spread >= 0)) {
        return assessment('Scalping richiede costi espliciti e capitale avanzato', 'costs');
      }
      const distance = 1.1 * atr;
      if (spread > .15 * distance || !(scalpingNetRR(distance, 2 * distance, spread, spec, bar.quoteToEur) >= 1.35)) {
        return assessment('Spread o rapporto rendimento/rischio al netto dei costi non idoneo', 'costs');
      }
      plan = { ...plan, distance, duration: 30 * 60_000, maxSpreadTicks: .15 * distance / spec.tickSize,
        explanation: 'Spread ≤ 15% dello stop, R/R netto ≥ 1,35 e durata massima teorica 30 minuti' };
      break;
    }
    case 'momentum-pro':
      if (!capitalAvailable) return assessment('Pro richiede capitale avanzato per eseguire le uscite parziali', 'capital');
      plan = { ...plan, ratio: 3, explanation: 'TP1/TP2/TP3 e protezione progressiva del profitto' };
      break;
    default: throw new RangeError('Variante Momentum non valida');
  }

  const stop = bar.c - direction * plan.distance;
  const target = plan.target ?? bar.c + direction * plan.distance * plan.ratio;
  const rr = rewardRisk(direction, bar.c, stop, target);
  const rrTolerance = 1e-9;
  if (rr === null || rr + rrTolerance < plan.minimumRR) return assessment('Primo target incompatibile con il rapporto minimo', 'reward-risk');
  const expiresAt = at + 2 * frames[frame].ms;
  const risk = { stop, target, rr, anchor: plan.anchor ?? stop, minimumRR: plan.minimumRR, rrTolerance, trailingATR: 0 };
  const profitMode = variant === 'momentum-pro' ? 'pro' : partials ? 'partials' : null;
  const targets = profitMode ? partialTargets.map(fraction => bar.c + (target - bar.c) * fraction) : [target];
  const setup = { strategyId: variant, strategyVersion: version, decisionVersion: version, name: MOMENTUM[variant],
    frame, atr, regime: regime(), direction, score, contributions, reason: plan.explanation, reference: bar.c,
    risk, ...(requiresMomentumGuide(variant) ? { profile: snapshot.profile, roles: { ...snapshot.roles } } : {}), observedAt: at, candleCloseAt: bar.end, expiresAt, targets, profitMode, maximumDuration: plan.duration,
    maxSpreadTicks: plan.maxSpreadTicks, invalidation: 'Gap o R/R insufficiente all’ingresso, superamento del livello di difesa o scadenza del segnale' };
  return assessment(plan.explanation, null, setup);
}

export function momentumScheduledExit(position, bar) {
  const duration = position.setup?.maximumDuration;
  return duration > 0 && bar.t >= position.entry.at + duration ? 'DURATA_MOMENTUM' : null;
}

export function momentumFillIssue(position, spread, spec, quoteToEur) {
  const maximum = position.setup?.maxSpreadTicks;
  if (!(maximum > 0)) return null;
  if (!(Number.isFinite(spread) && spread >= 0 && spread <= maximum)) return 'Spread al fill oltre il limite Momentum';
  const entry = position.entry?.price;
  if (spec && Number.isFinite(entry)) {
    const distance = position.direction * (entry - position.stop), reward = position.direction * (position.target - entry);
    if (!(scalpingNetRR(distance, reward, spread * spec.tickSize, spec, quoteToEur) >= 1.35)) {
      return 'Rapporto R/R netto al fill sotto il limite Momentum';
    }
  }
  return null;
}
