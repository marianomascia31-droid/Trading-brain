import { evaluateDecision } from './decision.js';
import { contextAvailability } from '../multi-timeframe/availability.js';

export const ADAPTIVE_SELECTOR = 'adaptive-selector';
export const OPTIMIZATION_VERSION = 'strategy-optimization/3.14.0';
export const MOMENTUM_FILTERS = Object.freeze({
  'momentum-directional-filter': 'Momentum · conferme direzionali',
  'momentum-breakout-filter': 'Momentum · qualità del breakout',
  'momentum-combined-filter': 'Momentum · filtri combinati'
});

const sign = direction => direction === 'up' ? 1 : direction === 'down' ? -1 : 0;
const closeOf = context => context.dataQuality?.lastCloseAt ?? context.lastBar?.end;

function observed(context, at) {
  return context?.dataQuality?.status === 'good' && Number.isFinite(at) && Number.isFinite(context.asOf) &&
    context.asOf <= at && Number.isFinite(closeOf(context)) && closeOf(context) <= at;
}

function visibleEvent(event, context, at) {
  return event.confirmedAt === closeOf(context) && (event.observedAt == null || event.observedAt <= at);
}

export function classifyMarket(trigger, guide, at) {
  const unknown = { regime: 'unknown', strength: 'unknown', direction: 0, compatible: [] };
  if (!observed(trigger, at) || guide && !observed(guide, at)) return { ...unknown, reason: 'Contesto causale insufficiente' };
  const { momentum, volatility, structure } = trigger;
  const direction = sign(momentum.direction);
  const local = sign(structure.internal.direction), higher = sign(guide?.structure.external.direction ?? structure.external.direction);
  const aligned = direction !== 0 && direction === local && (!higher || higher === direction);
  const strong = aligned && momentum.adx >= 25 && momentum.efficiency >= .35 && momentum.weakening !== true;
  const reversal = structure.internal.breaks.some(event => event.type === 'CHoCH' && visibleEvent(event, trigger, at));
  if (reversal) return { regime: 'reversal', strength: 'unknown', direction: 0,
    compatible: ['reversal'], reason: 'Cambio di carattere strutturale sulla candela confermata' };
  if (volatility.expansion) return { regime: 'expansion', strength: strong ? 'strong' : 'weak', direction,
    compatible: ['compression-breakout', 'breakout'], reason: 'Espansione dell’ATR relativo' };
  if (volatility.compression) return { regime: 'compression', strength: 'weak', direction: 0,
    compatible: ['compression-breakout'], reason: 'Compressione dell’ATR relativo' };
  if (trigger.trend === 'range') return { regime: 'range', strength: 'weak', direction: 0,
    compatible: ['range'], reason: 'Bassa forza direzionale e percorso laterale' };
  if (aligned && momentum.adx >= 20) return { regime: direction > 0 ? 'up' : 'down', strength: strong ? 'strong' : 'weak',
    direction, compatible: strong ? ['trend', 'pullback', 'breakout'] : ['pullback'],
    reason: strong ? 'DMI, ADX e struttura concordi' : 'Direzione coerente con forza limitata' };
  return { ...unknown, reason: 'Struttura e momentum senza allineamento sufficiente' };
}

export function evaluateAdaptiveSelector(snapshot, options) {
  const { at } = options;
  const availability = contextAvailability(snapshot, at);
  const noTrade = reason => ({ state: 'noTrade', reason, version: OPTIMIZATION_VERSION, strategies: [] });
  if (!['valid', 'neutral'].includes(availability.kind)) return noTrade(availability.reason);
  const { roles, frames } = snapshot;
  const market = classifyMarket(frames[roles.trigger ?? roles.setup]?.context, frames[roles.structure]?.context, at);
  const enabled = market.compatible.filter(id => !options.enabledStrategies || options.enabledStrategies.includes(id));
  if (!enabled.length) return { ...noTrade(market.reason), market };
  const previous = enabled.includes(options.previous?.setup?.strategyId) ? options.previous : null;
  const result = evaluateDecision(snapshot, { ...options, previous, enabledStrategies: enabled });
  const conflicts = result.state === 'confirmed' && market.direction && result.setup.direction !== market.direction &&
    ['up', 'down'].includes(market.regime);
  if (conflicts) {
    const reason = 'Trigger contrario al regime direzionale';
    return { ...noTrade(reason), market, strategies: result.strategies.map(row => row.id === result.setup.strategyId ?
      { ...row, status: 'excluded', eligible: false, block: 'regime', reason } : row) };
  }
  return { ...result, market, ...(result.setup ? { setup: { ...result.setup, researchMode: ADAPTIVE_SELECTOR,
    classifiedRegime: market.regime, trendStrength: market.strength } } : {}) };
}

export function momentumFilterIssue(variant, context, direction, at) {
  if (!observed(context, at)) return 'Contesto tecnico confermato insufficiente';
  if (variant === 'baseline-no-range') return context.trend === 'range' ? 'Mercato laterale escluso' : null;
  const { momentum, volatility, structure, levels, patterns, lastBar } = context;
  const directional = () => momentum.adx >= 20 && sign(momentum.direction) === direction &&
    Number.isFinite(momentum.roc) && direction * momentum.roc > 0 &&
    Number.isFinite(momentum.rsi) && (direction > 0 ? momentum.rsi >= 50 : momentum.rsi <= 50) &&
    sign(structure.internal.direction) === direction && momentum.weakening !== true;
  const breakout = () => {
    const obstacle = direction > 0 ? levels.resistances[0] : levels.supports[0];
    const against = event => visibleEvent(event, context, at) &&
      (event.type === 'falseBreakout' && sign(event.direction) === direction ||
       event.type === 'sweep' && sign(event.direction) === direction);
    return volatility.atr > 0 && !volatility.abnormal && !volatility.compression && !patterns.some(against) &&
      lastBar && (obstacle?.distanceATR == null || obstacle.distanceATR >= .5);
  };
  const combined = variant === 'momentum-combined-filter';
  if (combined && context.trend === 'range') return 'Mercato laterale escluso';
  if ((combined || variant === 'momentum-directional-filter') && !directional()) return 'Momentum o struttura senza conferma direzionale';
  if ((combined || variant === 'momentum-breakout-filter') && !breakout()) return 'Volatilità, livello vicino o falso breakout';
  return null;
}

export const momentumFilter = (variant, context, direction, at) => momentumFilterIssue(variant, context, direction, at) === null;
