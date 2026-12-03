import { studyRuleConfiguration } from './rule-config.js';
import { hasGap } from '../market.js';
import { dataStatus } from '../multi-timeframe/data.js';
import { rewardRisk } from '../strategies/risk.js';
import { createStructureTrack, ingestStructure, structureContext } from './structure-flow.js';
import { createOpeningBook, openingContext } from './opening-pulse.js';

export const STUDY_IDS = Object.freeze(['structure-flow', 'opening-pulse']);
export const isPriceStudy = id => STUDY_IDS.includes(id);
export const STUDY_GATE = 'Analisi soltanto · regole operative da definire e validare';
export const studyDecision = id => ({ state: 'noTrade', reason: STUDY_GATE, module: id, executable: false });

export function createPriceStudy() {
  return { structure: {}, opening: createOpeningBook() };
}

export function observeStructureStudy(store, archive, operating, guide, now) {
  for (const interval of new Set([operating, guide])) {
    if (!interval || !archive.series[interval]?.intelligence) continue;
    const source = dataStatus(archive, interval, now);
    if (!['ready', 'warming'].includes(source.status)) continue;
    const history = archive.series[interval].intelligence.history;
    const track = store.structure[interval] ??= createStructureTrack();
    if (history.at(-1)?.t <= (track.cursor?.t ?? -Infinity)) continue;
    ingestStructure(track, history, now, { gap: (left, right) => hasGap(archive.instrument, left, right) });
  }
}

export function priceStudyContext(store, mode, instrument, at, { operating, guide, opening } = {}) {
  const context = mode === 'opening-pulse' ? openingContext(store?.opening, instrument, at, opening) :
    mode === 'structure-flow' ? structureContext(store?.structure[operating], store?.structure[guide], { operating, guide }) : null;
  return context ? { ...context, ruleConfiguration: studyRuleConfiguration(mode) } : null;
}

// A future approved rule adapter must supply the actual anchor, choice of target and reward/risk guard.
export function planStructuralRisk({ direction, entry, stopAnchor, margin = 0, target, type, minimumRR, trailingATR = 0 }) {
  if (![1, -1].includes(direction) || ![entry, stopAnchor, margin, target, minimumRR, trailingATR].every(Number.isFinite) ||
      entry <= 0 || stopAnchor <= 0 || direction * (entry - stopAnchor) < 0 || margin < 0 ||
      target <= 0 || minimumRR <= 0 || trailingATR < 0 || !['level', 'rr'].includes(type)) return null;
  const stop = stopAnchor - direction * margin;
  const takeProfit = type === 'rr' ? entry + direction * Math.abs(entry - stop) * target : target;
  const rr = rewardRisk(direction, entry, stop, takeProfit);
  return rr !== null && rr >= minimumRR ? { anchor: stopAnchor, stop, target: takeProfit, rr, minimumRR, trailingATR } : null;
}

export function studyLines(context) {
  if (context?.id === 'opening-pulse') {
    const { range, expires } = context.window ?? {};
    if (!range) return [];
    return [{ price: range.high, title: 'AP max', from: range.observedAt, until: expires },
      { price: range.low, title: 'AP min', from: range.observedAt, until: expires }];
  }
  if (context?.id === 'structure-flow') {
    const rows = [[context.levels.operating.high, 'Op max'], [context.levels.operating.low, 'Op min'],
      [context.levels.macro.high, 'Macro max'], [context.levels.macro.low, 'Macro min']];
    return rows.filter(([pivot]) => pivot).map(([pivot, title]) => ({ price: pivot.price,
      title: title + (pivot.classification ? ' ' + pivot.classification : ''), from: Math.max(pivot.confirmedAt, pivot.observedAt ?? pivot.confirmedAt) }));
  }
  return [];
}
