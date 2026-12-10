const eligible = report => !report.analysisOnly && !report.unavailable && report.coverageComplete &&
  !report.gapLocked && !report.stats.insufficient && report.decisionChecks > 0;
const period = report => JSON.stringify([report.instrument, report.frame, report.source, report.start, report.end,
  report.processed, report.currency, report.analysis.equityDays.map(day => day.day)]);
const keyFor = report => report.scenarioKey ?? report.variant;

function dimensions(report, reports, validation) {
  const { profit, maxDrawdownPercent, expectancy, profitFactor, count } = report.stats;
  const days = report.analysis.equityDays;
  const stress = reports.find(row => keyFor(row) === keyFor(report) + '@costs-2' && eligible(row) && period(row) === period(report));
  const tests = validation?.comparison.descriptiveOnly ? [] :
    validation?.runs.find(run => run.variant === keyFor(report))?.windows ?? [];
  const paired = validation?.comparison.rows.find(row => row.variant === keyFor(report));
  const holdout = (paired || keyFor(report) === validation?.comparison.reference) &&
    tests.length && tests.every(eligible) ? tests.reduce((sum, item) => sum + item.stats.returnPercent, 0) / tests.length : null;
  return { profit, maxDrawdownPercent: -maxDrawdownPercent, expectancy, profitFactor, count,
    stability: days.length ? days.filter(day => day.net > 0).length / days.length : null,
    costSensitivity: stress ? stress.stats.profit - profit : null,
    holdout: typeof holdout === 'number' ? holdout : null };
}

export function quantitativeRank(reports, validation) {
  const groups = new Map();
  for (const report of reports) {
    if (!eligible(report) || keyFor(report).includes('@')) continue;
    const key = period(report) + JSON.stringify([report.threshold, report.executionAssumptions]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ report, metrics: dimensions(report, reports, validation) });
  }
  return [...groups.values()].filter(group => group.length > 1).map(group => {
    const comparables = Object.keys(group[0].metrics).filter(name => group.every(row => Number.isFinite(row.metrics[name])));
    function score(row) {
      const ranks = comparables.map(name => group.reduce((sum, other) =>
        sum + Number(row.metrics[name] > other.metrics[name]) + (row.metrics[name] === other.metrics[name] ? .5 : 0), 0) / group.length);
      return ranks.reduce((sum, rank) => sum + rank, 0) / ranks.length;
    }
    return { comparables, rows: group.map(row => ({ ...row, score: score(row) })).sort((a, b) => b.score - a.score) };
  });
}
