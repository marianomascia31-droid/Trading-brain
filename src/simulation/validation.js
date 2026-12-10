const DAY = 86_400_000;
const BLOCK = 5, REPS = 999, MIN_DAYS = 30;
const FIRST_AUDITED_DAY = Date.UTC(2026, 8, 21);
export const LAST_AUDITED_EXCLUSIVE = Date.UTC(2026, 11, 10);
const REVIEWED_START = Date.UTC(2026, 10, 19), REVIEWED_END = Date.UTC(2026, 11, 5);

export function overlapsAuditArchive(windows, reviewedEnd = REVIEWED_END) {
  return windows.some(({ start, end }) => start < reviewedEnd && end > FIRST_AUDITED_DAY);
}

export function withoutReviewedSample(dataset) {
  const clean = bar => bar.end <= REVIEWED_START || bar.t >= REVIEWED_END;
  return { ...dataset, series: Object.fromEntries(Object.entries(dataset.series)
    .map(([frame, bars]) => [frame, bars.filter(clean)])),
    exclusions: dataset.exclusions?.filter(item => !item.bar || clean(item.bar)) };
}

export function validationWindows({ start, end, evaluationStart, testDays = 30, outOfSampleOnly = false, excludeFusionSample = false, excludeEntireReviewedSample = false }) {
  // 19 November–2 December 2026 is the already inspected sample reported by the user.
  const reviewedUntil = excludeFusionSample ? 5 : 3;
  if (excludeEntireReviewedSample && start < REVIEWED_END && end > REVIEWED_START) {
    throw new RangeError('Sviluppo e fuori campione devono escludere integralmente il 19 novembre–4 dicembre 2026 UTC');
  }
  const overlapsReviewed = evaluationStart < Date.UTC(2026, 11, reviewedUntil) && end > Date.UTC(2026, 10, 19);
  if (!Number.isFinite(evaluationStart) || overlapsReviewed ||
      evaluationStart <= start || evaluationStart >= end ||
      !Number.isSafeInteger(testDays) || testDays < 5) throw new RangeError('Inserisci un periodo di riferimento e finestre fuori campione che escludano il 19 novembre–' + (reviewedUntil - 1) + ' dicembre 2026');
  const step = outOfSampleOnly ? end - evaluationStart : testDays * DAY;
  const windows = [];
  for (let from = evaluationStart; from < end; from += step) {
    if (windows.length >= 24) throw new RangeError('Massimo 24 finestre fuori campione');
    windows.push({ start: from, end: Math.min(end, from + step) });
  }
  return windows;
}

function bootstrap(values) {
  const n = values.length;
  if (n < MIN_DAYS || values.every(value => value === 0)) return null;
  const mean = values.reduce((sum, value) => sum + value, 0) / n;
  let seed = 0xc07e5871, extreme = 0;
  const means = [];
  for (let i = 0; i < REPS; i++) {
    let sum = 0, index = 0;
    for (let d = 0; d < n; d++) {
      if (d % BLOCK === 0) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        index = Math.floor(seed / 4294967296 * n);
      }
      sum += values[(index + d % BLOCK) % n];
    }
    const estimate = sum / n;
    means.push(estimate);
    if (Math.abs(estimate - mean) >= Math.abs(mean)) extreme++;
  }
  means.sort((a, b) => a - b);
  return { mean, interval: [means[Math.floor(REPS * 0.025)], means[Math.floor(REPS * 0.975)]],
    p: (extreme + 1) / (REPS + 1) };
}

export function compareOutOfSample(runs, reference = 'baseline', referenceFor, { descriptiveOnly = false } = {}) {
  const baseline = runs.find(row => row.variant === reference);
  if (!baseline) throw new RangeError('Baseline di riferimento assente');
  const rows = runs.filter(row => row !== baseline).map(run => {
    if (run.windows.length && run.windows.every(item => item.analysisOnly)) {
      return { variant: run.variant, days: 0, trades: 0, complete: false, estimate: null, holmP: null, analysisOnly: true };
    }
    const pairedReference = referenceFor ? runs.find(row => row.variant === referenceFor(run)) : baseline;
    if (!pairedReference) throw new RangeError('Scenario di riferimento per il confronto assente');
    const daily = [];
    let complete = true, count = 0, referenceCount = 0;
    for (const [i, report] of run.windows.entries()) {
      const other = pairedReference.windows[i];
      if (!other || other.start !== report.start || other.end !== report.end) throw new RangeError('Finestre fuori campione discordanti');
      complete &&= [report, other].every(item => !item.gaps && !item.gapLocked &&
        item.decisionChecks > 0 && item.coverageComplete !== false && !item.warnings.length);
      count += report.stats.count;
      referenceCount += other.stats.count;
      const base = new Map(other.analysis.equityDays.map(day => [day.day, day.net]));
      const paired = report.analysis.equityDays;
      complete &&= paired.length === base.size && paired.every(day => base.has(day.day));
      // Use normalized daily mark-to-market returns. Merge a calendar day split across adjacent windows.
      for (const { day, net } of paired) {
        const value = net / report.stats.initial - (base.get(day) ?? 0) / other.stats.initial;
        if (daily.at(-1)?.day === day) daily.at(-1).value += value;
        else daily.push({ day, value });
      }
    }
    const enough = !descriptiveOnly && complete && count >= 30 && referenceCount >= 30;
    return { variant: run.variant, ...(referenceFor ? { reference: pairedReference.variant } : {}), days: daily.length, trades: count, complete,
      estimate: enough ? bootstrap(daily.map(day => day.value)) : null, holmP: null };
  });
  const familySize = rows.filter(row => !row.analysisOnly).length;
  const ordered = rows.filter(row => row.estimate).sort((a, b) => a.estimate.p - b.estimate.p);
  let adjusted = 0;
  for (const [i, row] of ordered.entries()) {
    // All planned comparisons count in the family, including those with insufficient samples.
    adjusted = Math.max(adjusted, Math.min(1, row.estimate.p * (familySize - i)));
    row.holmP = adjusted;
  }
  return { reference, blockDays: BLOCK, replicates: REPS, rows, ...(descriptiveOnly ? { descriptiveOnly: true } : {}) };
}

export function expandingSelection(training, runs, windows) {
  const valid = item => !item.gaps && !item.gapLocked && !item.warnings.length && item.decisionChecks > 0 && item.coverageComplete !== false;
  return windows.map(({ start }, index) => {
    const candidates = runs.flatMap((run, i) => {
      const previous = [training[i], ...run.windows.slice(0, index)];
      if (!previous.every(valid) || previous.reduce((sum, item) => sum + item.stats.count, 0) < 30) return [];
      return [{ run, result: previous.reduce((sum, item) => sum + item.stats.returnPercent, 0) }];
    }).sort((a, b) => b.result - a.result || a.run.variant.localeCompare(b.run.variant));
    const selected = candidates[0]?.run;
    return { start, variant: selected?.variant ?? null, outOfSampleReturn: selected?.windows[index].stats.returnPercent ?? null };
  });
}
