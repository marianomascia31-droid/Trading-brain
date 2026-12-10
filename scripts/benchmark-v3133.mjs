import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [checkout, history, lab = 'global-audit'] = process.argv.slice(2);
if (!checkout || !history || !['global-audit', 'momentum'].includes(lab)) {
  throw new Error('Uso: node scripts/benchmark-v3133.mjs <checkout> <CSV OHLC XAU/USD> [global-audit|momentum]');
}
const load = name => import(pathToFileURL(resolve(checkout, 'src', 'simulation', name)));
const { runComparison } = await load('replay.js');
const { importCsv } = await load('data.js');
const { quickMomentumCapital } = await load('presets.js');
const { createBacktestZip } = await load('exports.js');

// Fixed analytical calendar for the comparison. The CSV prices come from the original export.
const instrument = { id: 'XAU/USD', market: 'metal', brokerSource: 'ctrader',
  brokerCalendar: { zone: 'UTC', schedule: [{ from: 0, to: 604800 }], holidays: [] } };
const preparationStart = performance.now();
const dataset = importCsv(await readFile(history, 'utf8'), instrument, 'M5', Date.parse('2026-12-09'));
const preparation = performance.now() - preparationStart;
const options = { start: Date.parse('2026-11-19'), end: Date.parse('2026-12-05'), frame: 'M5',
  profile: 'scalping', threshold: 80, variant: 'baseline', variants: ['baseline'], lab,
  historical: lab === 'global-audit', capitalModel: 'advanced', capital: quickMomentumCapital(),
  captureHistory: true, researchEnabled: false };
const started = performance.now(), cpuStart = process.cpuUsage();
const results = runComparison(dataset, options);
const time = performance.now() - started, cpu = process.cpuUsage(cpuStart);
const replayRss = process.resourceUsage().maxRSS;
const zipStart = performance.now();
const zip = createBacktestZip(results, { dataset, bounds: { start: options.start, end: options.end, frames: Object.keys(dataset.series) } });
console.log(JSON.stringify({ lab, scenarios: results.length, importMs: Math.round(preparation), simulationMs: Math.round(time),
  simulationCpuMs: Math.round((cpu.system + cpu.user) / 1000), zipMs: Math.round(performance.now() - zipStart), zipBytes: zip.size,
  peakRssKiB: replayRss, peakWithZipRssKiB: process.resourceUsage().maxRSS,
  hash: createHash('sha256').update(JSON.stringify(results)).digest('hex') }));
