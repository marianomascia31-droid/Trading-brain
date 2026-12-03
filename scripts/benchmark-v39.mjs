import { performance } from 'node:perf_hooks';
import { instrumentFor, frames, session, GRACE } from '../src/market.js';
import { runComparison } from '../src/simulation/replay.js';

const instrument = instrumentFor('XAU/USD');
const sessions = Number(process.argv[2] ?? 75);
if (!Number.isInteger(sessions) || sessions < 2 || sessions > 250) throw new RangeError('Specificare 2–250 sedute');
const initialDay = Date.UTC(2025, 0, 6);
const series = { M5: [], M15: [], H1: [] };
let accepted = 0, close = 2000, seed = 116;
for (let offset = 0; accepted < sessions; offset++) {
  const market = session(instrument.market, initialDay + offset * frames.D1.ms);
  if (!market) continue;
  accepted++;
  const candles = [];
  for (let t = market.start; t < market.end; t += frames.M5.ms) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const o = close;
    close += (seed / 2 ** 32 - 0.49) * 2;
    candles.push({ t, end: t + frames.M5.ms, o, h: Math.max(o, close) + .1, l: Math.min(o, close) - .1, c: close });
  }
  series.M5.push(...candles);
  for (const [frame, size] of [['M15', 3], ['H1', 12]]) {
    for (let i = 0; i + size <= candles.length; i += size) {
      const bucket = candles.slice(i, i + size), first = bucket[0], last = bucket.at(-1);
      series[frame].push({ t: first.t, end: last.end, o: first.o, h: Math.max(...bucket.map(row => row.h)),
        l: Math.min(...bucket.map(row => row.l)), c: last.c });
    }
  }
}

const options = { start: series.M5[0].t, end: series.M5.at(-1).end + GRACE, frame: 'M5',
  profile: 'scalping', researchEnabled: false };
const dataset = { instrument, source: 'Dataset sintetico per benchmark software', series };
for (const variant of ['baseline', 'multi']) {
  const start = performance.now(), cpu = process.cpuUsage();
  const [report] = runComparison(dataset, { ...options, variants: [variant] });
  const elapsed = performance.now() - start, resources = process.cpuUsage(cpu);
  console.log(JSON.stringify({ dataset: dataset.source, variant, candles: report.processed,
    sourceBars: Object.fromEntries(Object.entries(series).map(([frame, rows]) => [frame, rows.length])),
    coverage: report.coverageComplete, decisionChecks: report.decisionChecks,
    elapsedSeconds: +(elapsed / 1000).toFixed(2), cpuSeconds: +((resources.user + resources.system) / 1e6).toFixed(2),
    peakRssMiB: +(process.resourceUsage().maxRSS / 1024).toFixed(1), cases: Object.keys(report.entryChecks).length }));
}
