import { MANAGEMENT, managementPlan } from '../simulation/management.js';
import { momentumProfitPlan } from '../momentum/variants.js';
import { partialLots } from '../institutional/profit.js';
import { capitalStatus, sizeCapitalPosition, valueCapitalTrade } from '../capital/engine.js';
import { rewardRisk } from '../strategies/risk.js';
import { strategyLabel } from '../strategies/names.js';

const price = value => Number.isFinite(value) && value > 0 ? value : null;

export function estimatePaperTrade(paper, position) {
  if (!paper?.enabled) return { reason: 'Configurare il capitale paper per stimare il rischio in euro' };
  const { risk, reference, direction, atr } = position;
  const { free, balance } = capitalStatus(paper.book, paper.settings.brokers[position.instrument], undefined, undefined, paper.settings.marginLimitPercent);
  const proposed = { ...position, entry: { price: reference, at: position.signalAt }, stop: risk?.stop ?? reference - direction * 1.5 * atr };
  const result = sizeCapitalPosition(proposed, paper.settings, free, balance);
  return result.trade ?? result;
}

function projectTrade(trade, target, idea) {
  const quote = { quoteToEur: trade.spec.quoteToEur, spreadTicks: trade.spec.spreadTicks };
  const existing = idea.profit;
  const realized = (trade.partials ?? []).reduce((sum, fill) => sum + fill.net, 0);
  const preset = idea.managementPreset;
  const plan = existing?.plan ?? (Object.hasOwn(MANAGEMENT, preset) ? managementPlan(preset) : momentumProfitPlan(idea.setup ?? idea));
  if (!plan?.partialsEnabled) return realized + valueCapitalTrade(trade, target, trade.entryAt, quote).net;
  const prices = existing?.targets ?? idea.setup?.targets ?? idea.targets ??
    plan.targets.map(fraction => trade.entryRaw + (target - trade.entryRaw) * fraction);
  if (!prices?.length || prices.some(price => !Number.isFinite(price))) return realized + valueCapitalTrade(trade, target, trade.entryAt, quote).net;
  const initialLots = existing?.baseLots ?? trade.lots;
  let lots = trade.lots;
  let net = realized;
  for (let i = existing?.next ?? 0; i < prices.length - 1; i++) {
    const size = partialLots({ ...trade, lots }, initialLots * plan.fractions[i]);
    if (size > 0) net += valueCapitalTrade({ ...trade, lots: size }, prices[i], trade.entryAt, quote).net;
    lots = Number((lots - size).toFixed(12));
  }
  return net + valueCapitalTrade({ ...trade, lots }, target, trade.entryAt, quote).net;
}

export function tradeTicket({ instrument, position, mark, setup, best, paper, fallbackName }) {
  const idea = position ?? (setup?.risk && setup.score != null ? { ...setup, instrument, signalAt: setup.observedAt } : null);
  const direction = idea?.direction ?? null;
  const reference = price(idea?.reference ?? mark?.reference);
  const stop = price(idea?.stop ?? idea?.risk?.stop ??
    (reference != null && idea?.atr > 0 ? reference - direction * 1.5 * idea.atr : null));
  const target = price(idea?.target ?? idea?.risk?.target ??
    (reference != null && idea?.atr > 0 ? reference + direction * 3 * idea.atr : null));
  const allocated = position && paper?.book.open[position.id];
  const estimate = !allocated && idea && !position?.entry && reference && stop && target ? estimatePaperTrade(paper, idea) : null;
  const trade = allocated ?? (estimate?.lots ? estimate : null);
  const entry = price(trade?.entryPrice ?? position?.capitalPlan?.entryPrice ?? position?.entry?.price);
  const projected = trade && target ? projectTrade(trade, target, idea) : null;
  const originalRisk = momentumProfitPlan(idea?.setup ?? idea) ? trade?.original?.initialRisk : null;
  const initialRisk = originalRisk ?? trade?.initialRisk;
  const ratio = trade && initialRisk > 0 && projected != null ?
    (projected > 0 ? projected / initialRisk : null) : rewardRisk(direction, entry ?? reference, stop, target);
  return { name: strategyLabel(idea?.setup?.strategyId ?? setup?.strategyId ?? idea?.strategyId ?? fallbackName, idea?.setup?.name ?? fallbackName),
    type: position && mark ? mark.type : null, score: mark?.score ?? setup?.score ?? best?.score ?? null,
    reference, entry, stop, target, ratio, lots: trade?.lots ?? position?.capitalPlan?.lots ?? null,
    risk: initialRisk ?? position?.capitalPlan?.initialRisk ?? null, projected,
    estimated: Boolean(trade && !allocated), issue: position?.capitalReason ?? estimate?.reason ?? null };
}
