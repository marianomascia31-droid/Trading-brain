import { createHistoricalQueue } from './request-queue.js';
import { collectHistoryFrame } from './history-cache.js';
import { MINUTE } from '../market.js';
import { fetchHistory, simulationFrames } from './data.js';
import { historicalWarmup, localHistoryPossible, prepareHistoricalContext } from './historical-context.js';

function waitForQuota(delay, signal) {
  return new Promise((resolve, reject) => {
    function close(error) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    }
    const abort = () => close(new Error('Acquisizione annullata'));
    const timer = setTimeout(close, delay);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });
}

export async function acquireSimulationHistory(adapter, instrument, options, { cached, cache, reuse = true, signal, now = Date.now, onProgress, queueOptions } = {}) {
  const { frame, start, end } = options;
  const required = simulationFrames(options);
  const localTargets = required.filter(target => localHistoryPossible(frame, target, instrument));
  const warmup = Object.fromEntries(required.map(target => [target, historicalWarmup(instrument, target, start)]));
  const baseFrom = Math.min(warmup[frame], ...localTargets.map(target => warmup[target]));
  const source = (adapter.sourceName ?? 'Twelve Data') + ' storico · disponibilità modellata';
  const dataset = { instrument, source, series: {}, warnings: [], exclusions: [], acquisition: {} };
  const concurrency = instrument.brokerSource === 'ctrader' ? 2 : 1;
  const queue = cache ? createHistoricalQueue(adapter, { now, concurrency, ...queueOptions }) : null;
  let waited = false;
  const completed = new Set();
  const report = (target, item) => onProgress?.(target, item.page, item.detail, {
    ...item, completed: completed.size, total: required.length
  });
  async function onQuota(error, target) {
    const delay = error.retryAt - now();
    if (waited || error.message !== 'Budget al minuto raggiunto' || !(delay > 0 && delay <= MINUTE)) return false;
    waited = true;
    onProgress?.(target, null, 'Attesa del budget al minuto');
    await waitForQuota(delay, signal);
    return true;
  }

  async function obtain(target, from) {
    if (queue) {
      const result = await collectHistoryFrame(queue, cache, instrument, target, { from, end, now, signal, reuse,
        notify: event => report(target, event) });
      dataset.series[target] = result.bars;
      dataset.acquisition[target] = result.acquisition;
      dataset.exclusions.push(...result.exclusions);
      if (result.acquisition.issue) dataset.warnings.push(target + ': ' + result.acquisition.issue);
      completed.add(target);
      report(target, { phase: 'frame-complete', bars: result.bars.length,
        warmup: result.bars.filter(bar => bar.availableAt < start).length, issue: result.acquisition.issue });
      return;
    }
    const prior = cached?.acquisition?.[target];
    let fragment;
    if (prior?.from <= from && !prior.issue && cached.series[target]?.length) {
      fragment = cached;
    } else {
      fragment = await fetchHistory(adapter, instrument, [target], { start, end, signal, now, onProgress, onQuota,
        warmupFrom: { [target]: from } });
    }
    dataset.series[target] = fragment.series[target] ?? [];
    dataset.acquisition[target] = fragment.acquisition[target];
    dataset.warnings.push(...fragment.warnings.filter(item => item.startsWith(target + ':')));
    dataset.exclusions.push(...fragment.exclusions.filter(item => item.frame === target));
  }

  await obtain(frame, baseFrom);
  if (queue && !dataset.series[frame].length) return dataset;
  const plan = localTargets.length ? prepareHistoricalContext(dataset, options) : null;
  const native = required.filter(target => target !== frame && !localTargets.includes(target));
  for (let index = 0; index < native.length; index += concurrency) {
    await Promise.all(native.slice(index, index + concurrency).map(target => obtain(target, warmup[target])));
  }
  for (const target of localTargets) {
    const info = plan.stats[target];
    if (info.concurrentReady > 0) {
      if (queue) {
        completed.add(target);
        report(target, { phase: 'aggregate', bars: info.aggregate });
      }
      continue;
    }
    await obtain(target, warmup[target]);
  }
  // Stable export order when independent frames finish in a different order.
  dataset.series = Object.fromEntries(required.map(target => [target, dataset.series[target]]).filter(([, bars]) => bars));
  dataset.acquisition = Object.fromEntries(required.map(target => [target, dataset.acquisition[target]]).filter(([, rows]) => rows));
  dataset.exclusions.sort((a, b) => required.indexOf(a.frame) - required.indexOf(b.frame));
  dataset.warnings.sort((a, b) => required.indexOf(a.split(':')[0]) - required.indexOf(b.split(':')[0]));
  return dataset;
}
