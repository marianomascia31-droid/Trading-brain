import { quantitativeAuditCsv } from './quantitative-audit.js';
import { momentumAuditCsv } from '../momentum/audit.js';
import { resultsCsv } from './performance.js';
import { funnelCsv } from './lab.js';
import { historyCsv } from './history.js';
import { createZip } from './zip.js';

const quote = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';

const reportJson = value => value ? JSON.stringify(value) : '';
const utc = value => Number.isFinite(value) ? new Date(value).toISOString() : '';

export function segmentReports(reports, validation) {
  return [...reports, ...(validation?.runs.flatMap(run => run.windows) ?? [])];
}


export function summaryCsv(results) {
  const cols = ['initial', 'final', 'profit', 'returnPercent', 'winRate', 'profitFactor', 'maxDrawdown',
    'maxDrawdownPercent', 'expectancy', 'count', 'maxWins', 'maxLosses', 'meanR', 'openPositions', 'insufficient'];
  return ['variant,analysisOnly,capitalProfile,labScenario,currency,instrument,frame,processed,decisionChecks,gaps,capitalModel,threshold,fusionSetups,signals,entries,cancelled,unfilled,peakMargin,denied,targetRate,lossRate,ruinObserved,ruinReduced,ruinZero,withoutBest,topFiveShare,coverageByFrame,contextsEvaluated,contextsDirectional,contextsNeutral,contextsConflict,contextsMissing,contextsWarming,contextsDegraded,scoreDistribution,setupExclusions,scenarioKey,segment,fromUtc,toUtc,management,marginLimitPercent,peakMarginPercent,regimePairs,triggerDispositions,entryCancellations,executionAssumptions,coverageComplete,unavailableReason,realizedNet,equityMarkedAt,firstFrozenGap,stoppedAtGap,unprocessedBars,requestedFromUtc,requestedToUtc,processedFromUtc,processedToUtc,availableBars,excludedBars,winLossRatio,' + cols.join(','),
    ...results.map(result => [result.variant, Boolean(result.analysisOnly), result.capitalProfile, result.labLabel, result.currency ?? 'USD', result.instrument, result.frame,
      result.processed, result.decisionChecks, result.gaps, result.capitalModel, result.threshold, result.fusion?.enabled?.join('|'),
      result.executions?.signals, result.executions?.entries, result.executions?.cancelled, result.executions?.unfilled, result.peakMargin, result.denied, result.daily?.targetRate,
      result.daily?.lossRate, result.research?.probability, result.research?.scenarios?.reduced.probability,
      result.research?.scenarios?.zero.probability, result.analysis?.withoutBest, result.analysis?.topFiveShare,
      reportJson(result.timeframes), result.contexts?.evaluated, result.contexts?.valid, result.contexts?.neutral,
      result.contexts?.conflict, result.contexts?.missing, result.contexts?.warming, result.contexts?.degraded,
      reportJson(Object.fromEntries((result.funnel ?? []).map(row => [row.id, row.scores]))),
      reportJson(Object.fromEntries((result.funnel ?? []).map(row => [row.id, { blocks: row.blocks, missing: row.missing }]))),
      result.scenarioKey, result.segment, Number.isFinite(result.start) ? new Date(result.start).toISOString() : '',
      Number.isFinite(result.end) ? new Date(result.end).toISOString() : '',
      result.management, result.marginLimitPercent, result.peakMarginPercent, reportJson(result.regimePairs),
      reportJson(Object.fromEntries((result.funnel ?? []).map(row => [row.id, row.triggerDispositions]))),
      reportJson(result.entryCancellations), reportJson(result.executionAssumptions), result.coverageComplete, result.unavailable, result.realizedNet, utc(result.equityMarkedAt), reportJson(result.firstFrozenGap), result.stoppedAtGap, result.unprocessedBars,
      utc(result.coverage?.requestedStart), utc(result.coverage?.requestedEnd), utc(result.coverage?.firstOpen), utc(result.coverage?.lastObserved),
      result.coverage?.available, result.coverage?.excluded,
      result.stats.wins && result.stats.losses ? (result.stats.grossWin / result.stats.wins) / (result.stats.grossLoss / result.stats.losses) : null,
      ...cols.map(key => result.analysisOnly || result.unavailable ? null : result.stats[key])].map(quote).join(','))].join('\r\n') + '\r\n';
}
export function dailyCsv(items) {
  const rows = items.flatMap(item => {
    const daily = new Map(item.daily?.days.map(day => [day.day, day]) ?? []);
    const equity = new Map(item.analysis?.equityDays?.map(day => [day.day, day]) ?? []);
    const realized = new Map(item.analysis?.days?.map(day => [day.day, day.net]) ?? []);
    const days = [...new Set([...daily.keys(), ...equity.keys(), ...realized.keys()])].sort();
    return days.map(day => {
      const curve = equity.get(day), limits = daily.get(day);
      return [item.variant, item.capitalProfile, item.currency ?? 'USD', day, realized.get(day) ?? 0,
        limits?.targetHit, limits?.lossHit, item.scenarioKey, item.labLabel, item.segment,
        utc(item.start), utc(item.end), curve?.openingEquity, curve?.closingEquity, curve?.net,
        limits?.entries, limits?.exits, utc(curve?.closingAt)].map(quote).join(',');
    });
  });
  return ['variant,profile,currency,day,net,targetHit,lossHit,scenarioKey,labScenario,segment,fromUtc,toUtc,openingEquity,closingEquity,equityDelta,entries,exits,closingAtUtc', ...rows].join('\r\n') + '\r\n';
}

export function validationCsv(result) {
  const date = time => new Date(time).toISOString().slice(0, 10);
  const checks = new Map(result.comparison.rows.map(item => [item.variant, item]));
  const rows = result.runs.flatMap(run => run.windows.map((item, i) => {
    const estimate = checks.get(run.variant), window = result.windows[i];
    return [run.variant, run.strategy, run.label, Boolean(item.analysisOnly), date(window.start), date(window.end - 1),
      item.analysisOnly || item.unavailable ? null : item.stats.returnPercent, item.analysisOnly || item.unavailable ? null : item.stats.maxDrawdownPercent,
      item.analysisOnly || item.unavailable ? null : item.stats.count, item.coverageComplete, item.gaps, item.gapLocked,
      result.selection?.[i].variant === run.variant, estimate?.days, estimate?.estimate?.mean,
      ...(estimate?.estimate?.interval ?? [null, null]), estimate?.holmP, estimate?.reference ?? result.comparison.reference, Boolean(result.comparison.descriptiveOnly)].map(quote).join(',');
  }));
  return ['variant,strategy,scenario,analysisOnly,from,to,returnPercent,maxDrawdownPercent,trades,complete,gaps,gapLocked,walkSelected,pairedDays,meanDailyDifference,ciLow,ciHigh,holmP,pairedReference,descriptiveOnly',
    ...rows].join('\r\n') + '\r\n';
}

export function createBacktestZip(reports, { dataset, bounds }, extraAudit = [], validation = null) {
  const all = validation ? segmentReports(reports, validation) : [...reports, ...extraAudit];
  return createZip([
    ['trading-brain-operazioni.csv', '\uFEFF' + resultsCsv(all)],
    ['trading-brain-riepilogo.csv', '\uFEFF' + summaryCsv(all)],
    ['trading-brain-giornaliero.csv', '\uFEFF' + dailyCsv(all)],
    ['trading-brain-storico-ohlc.csv', '\uFEFF' + historyCsv(dataset, bounds, all)],
    ['trading-brain-funnel.csv', '\uFEFF' + funnelCsv(all)],
    ...(dataset.instrument.brokerCalendar ?
      [['trading-brain-calendario-ctrader.json', JSON.stringify(dataset.instrument.brokerCalendar, null, 2)]] : []),
    ...(all.some(report => report.momentumAudit) ?
      [['trading-brain-audit-momentum.csv', '\uFEFF' + momentumAuditCsv(all)]] : []),
    ...(all.some(report => report.quantitativeAudit) ?
      [['trading-brain-audit-quantitativo.csv', '\uFEFF' + quantitativeAuditCsv(all)]] : []),
    ...(validation ? [['trading-brain-fuori-campione.csv', '\uFEFF' + validationCsv(validation)]] : [])
  ]);
}
