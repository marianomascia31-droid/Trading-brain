import { momentumAuditCsv } from '../momentum/audit.js';
import { resultsCsv } from './performance.js';
import { funnelCsv } from './lab.js';
import { historyCsv } from './history.js';
import { createZip } from './zip.js';

const quote = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';

const reportJson = value => value ? JSON.stringify(value) : '';

export function summaryCsv(results) {
  const cols = ['initial', 'final', 'profit', 'returnPercent', 'winRate', 'profitFactor', 'maxDrawdown',
    'maxDrawdownPercent', 'expectancy', 'count', 'maxWins', 'maxLosses', 'meanR', 'openPositions', 'insufficient'];
  return ['variant,analysisOnly,capitalProfile,labScenario,currency,instrument,frame,processed,decisionChecks,gaps,capitalModel,threshold,fusionSetups,signals,entries,cancelled,unfilled,peakMargin,denied,targetRate,lossRate,ruinObserved,ruinReduced,ruinZero,withoutBest,topFiveShare,coverageByFrame,contextsEvaluated,contextsDirectional,contextsNeutral,contextsConflict,contextsMissing,contextsWarming,contextsDegraded,scoreDistribution,setupExclusions,scenarioKey,segment,fromUtc,toUtc,management,marginLimitPercent,peakMarginPercent,regimePairs,triggerDispositions,entryCancellations,' + cols.join(','),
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
      reportJson(result.entryCancellations),
      ...cols.map(key => result.analysisOnly ? null : result.stats[key])].map(quote).join(','))].join('\r\n') + '\r\n';
}
export function dailyCsv(items) {
  const rows = items.flatMap(item => {
    const daily = new Map(item.daily?.days.map(day => [day.day, day]) ?? []);
    return (item.analysis?.days ?? []).map(day => [item.variant, item.capitalProfile, item.currency ?? 'USD',
      day.day, day.net, daily.get(day.day)?.targetHit, daily.get(day.day)?.lossHit,
      item.scenarioKey, item.labLabel, item.segment].map(quote).join(','));
  });
  return ['variant,profile,currency,day,net,targetHit,lossHit,scenarioKey,labScenario,segment', ...rows].join('\r\n') + '\r\n';
}

export function validationCsv(result) {
  const date = time => new Date(time).toISOString().slice(0, 10);
  const checks = new Map(result.comparison.rows.map(item => [item.variant, item]));
  const rows = result.runs.flatMap(run => run.windows.map((item, i) => {
    const estimate = checks.get(run.variant), window = result.windows[i];
    return [run.variant, run.strategy, run.label, Boolean(item.analysisOnly), date(window.start), date(window.end - 1),
      item.analysisOnly ? null : item.stats.returnPercent, item.analysisOnly ? null : item.stats.maxDrawdownPercent,
      item.analysisOnly ? null : item.stats.count, item.coverageComplete, item.gaps, item.gapLocked,
      result.selection?.[i].variant === run.variant, estimate?.days, estimate?.estimate?.mean,
      ...(estimate?.estimate?.interval ?? [null, null]), estimate?.holmP, estimate?.reference ?? result.comparison.reference].map(quote).join(',');
  }));
  return ['variant,strategy,scenario,analysisOnly,from,to,returnPercent,maxDrawdownPercent,trades,complete,gaps,gapLocked,walkSelected,pairedDays,meanDailyDifference,ciLow,ciHigh,holmP,pairedReference',
    ...rows].join('\r\n') + '\r\n';
}

export function createBacktestZip(reports, { dataset, bounds }, extraAudit = [], validation = null) {
  return createZip([
    ['trading-brain-operazioni.csv', '\uFEFF' + resultsCsv(reports)],
    ['trading-brain-riepilogo.csv', '\uFEFF' + summaryCsv(reports)],
    ['trading-brain-giornaliero.csv', '\uFEFF' + dailyCsv(reports)],
    ['trading-brain-storico-ohlc.csv', '\uFEFF' + historyCsv(dataset, bounds, [...reports, ...extraAudit])],
    ['trading-brain-funnel.csv', '\uFEFF' + funnelCsv(reports)],
    ...([...reports, ...extraAudit].some(report => report.momentumAudit) ?
      [['trading-brain-audit-momentum.csv', '\uFEFF' + momentumAuditCsv([...reports, ...extraAudit])]] : []),
    ...(validation ? [['trading-brain-fuori-campione.csv', '\uFEFF' + validationCsv(validation)]] : [])
  ]);
}
