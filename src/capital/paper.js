import { MANAGEMENT, managementPlan } from '../simulation/management.js';
import { isMomentum, momentumFillIssue, momentumProfitPlan } from '../momentum/variants.js';
import { prepareProfit, profitBar } from '../institutional/profit.js';
import { atr } from '../indicators.js';
import { allocateCapital, capitalSettings, createCapitalBook, markCapital, settleCapital, settleCapitalPartial } from './engine.js';
import { observeDay } from './daily.js';
import { recordEntry, signalDiagnostics, trackExcursion, tradeDiagnostics } from './diagnostics.js';
import { seriesKey } from '../market.js';
import { assessAllocation, paperAllocationSettings } from '../live/risk-guard.js';

export function configurePaperCapital(root, enabled, settings) {
  const prior = root.paperCapital;
  const book = prior?.book;
  if (!enabled) {
    if (prior) prior.enabled = false;
    return;
  }
  const validated = capitalSettings(settings);
  const started = Boolean(book && (Object.keys(book.open).length || book.trades.length));
  if (started && book.initial !== validated.initial) throw new RangeError('Capitale iniziale già utilizzato');
  root.paperCapital = { enabled: true, settings: validated,
    book: book?.initial === validated.initial ? book : createCapitalBook(validated.initial) };
}

export function paperCapitalHooks(root, instrument, frame, context, reliable) {
  const paper = root.paperCapital;
  if (!paper) return {};
  return {
    onSignal(signal, position) {
      if (paper.enabled) position.capitalDiagnostic = signalDiagnostics(signal, position, context?.()?.regime);
    },
    onFill(position, bar, observedAt) {
      if (!paper.enabled) return;
      const settings = paperAllocationSettings(paper.settings, root.riskGuard);
      const spec = settings.brokers[position.instrument];
      const issue = momentumFillIssue(position, bar.spreadTicks ?? spec?.spreadTicks, spec, bar.quoteToEur);
      if (issue) { position.cancelReason = issue; return false; }
      const result = allocateCapital(paper.book, position, observedAt, settings, bar,
        trade => assessAllocation(paper.book, trade, root.riskGuard, observedAt, reliable));
      position.capitalStatus = result.trade ? 'allocated' : 'denied';
      if (result.trade) {
        const signal = root.signals.findLast(mark => mark.positionId === position.id && mark.type !== 'CLOSE');
        if (signal && instrument) {
          const snapshot = position.capitalDiagnostic ??= signalDiagnostics(signal, position);
          recordEntry(snapshot, bar, instrument, frame, root.series[seriesKey(instrument.id, frame)]?.history ?? []);
        }
        const { lots, margin, entryPrice, initialRisk } = result.trade;
        const strategy = position.setup?.strategyId;
        const preset = position.managementPreset;
        const custom = position.setup?.custom?.definition.risk;
        const plan = custom ? { enabled: Boolean(custom.targets || custom.breakEvenR || custom.trailingATR),
          partialsEnabled: Boolean(custom.targets), targets: custom.targets, fractions: custom.fractions,
          breakEven: Boolean(custom.targets), breakEvenR: custom.breakEvenR, trailingATR: custom.trailingATR } : Object.hasOwn(MANAGEMENT, preset) ? managementPlan(preset) :
          preset ? undefined : isMomentum(strategy) ? momentumProfitPlan(position.setup) : root.fusionOptions?.profit;
        const profit = prepareProfit(position, result.trade, plan);
        if (profit) position.profit = profit;
        position.capitalPlan = { lots, margin, entryPrice, initialRisk };
      } else position.capitalReason = result.reason;
      // The technical position still follows the original signal lifecycle.
    },
    manageProfit(position, bar, observedAt, { evaluateExit, decisionDelay, reliable: healthy }) {
      const trade = paper.book.open[position.id];
      if (!trade) return evaluateExit();
      const last = context?.();
      const pivot = position.direction > 0 ? last?.structure?.internal.low : last?.structure?.internal.high;
      const swing = (position.setup?.strategyId === 'momentum-pro' || position.managementPreset === 'structure') && pivot?.broken ? null : pivot?.price;
      const bars = root.series[seriesKey(position.instrument, position.frame)]?.history.slice(-300) ?? [];
      const result = profitBar(position, trade, bar, observedAt, { delay: decisionDelay, confirmedATR: bar.quoteExit != null ? position.quoteATR : atr(bars).at(-1),
        swing: last?.lastBar?.end <= bar.end ? swing : null, abnormal: last?.lastBar?.end === bar.end && last.volatility.abnormal, reliable: healthy, exit: evaluateExit });
      for (const fill of result.fills) settleCapitalPartial(paper.book, position.id, fill, bar);
      return result.exit;
    },
    onPositionMark(position, bar, observedAt) {
      if (position.capitalDiagnostic) trackExcursion(position.capitalDiagnostic, position, bar);
      markCapital(paper.book, position.id, bar.c, bar.end, bar, observedAt);
    },
    onPositionClosed(position, bar, observedAt) {
      const closed = settleCapital(paper.book, position, bar, observedAt);
      if (!closed) return;
      const snapshot = position.capitalDiagnostic;
      if (snapshot) {
        trackExcursion(snapshot, position, bar, true);
        Object.assign(closed, tradeDiagnostics(snapshot, closed));
      }
      position.capitalResult = { net: closed.net, r: closed.r, exitPrice: closed.exitPrice, mfeR: closed.mfeR, maeR: closed.maeR };
      delete position.capitalDiagnostic;
    }
  };
}

export function observePaperDay(root, at) {
  if (root.paperCapital?.enabled) observeDay(root.paperCapital.book, at);
}
