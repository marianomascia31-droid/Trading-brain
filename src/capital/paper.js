import { allocateCapital, capitalSettings, createCapitalBook, markCapital, settleCapital } from './engine.js';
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
        position.capitalPlan = { lots, margin, entryPrice, initialRisk };
      } else position.capitalReason = result.reason;
      // The technical position still follows the original signal lifecycle.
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
