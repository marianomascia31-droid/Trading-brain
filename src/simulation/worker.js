import { runComparison, runValidation } from './replay.js';
import { createBacktestZip } from './exports.js';

self.addEventListener('message', ({ data }) => {
  const beginning = performance.now();
  const telemetry = { prepareMs: 0, indicatorsMs: 0, heapSample: null };
  let lastProgress = 0;
  try {
    const stage = phase => self.postMessage({ progress: { phase } });
    const sample = () => {
      const current = performance.memory?.usedJSHeapSize;
      if (Number.isFinite(current)) telemetry.heapSample = Math.max(telemetry.heapSample ?? 0, current);
    };
    const progress = (variant, count, scenario, totalScenarios) => {
      const now = performance.now();
      if (now - lastProgress < 100) return;
      lastProgress = now;
      sample();
      self.postMessage({ progress: { variant, count, scenario, totalScenarios } });
    };
    stage('Validazione causale e preparazione delle serie');
    const options = { ...data.options, telemetry };
    const validation = options.validation ? runValidation(data.dataset, options, progress) : null;
    const results = validation?.training ?? runComparison(data.dataset, options, progress);
    telemetry.backtestMs = performance.now() - beginning;
    stage('Preparazione dello ZIP');
    const zipStart = performance.now();
    let zip, zipError;
    try {
      if (data.bounds) zip = createBacktestZip(results, { dataset: data.dataset, bounds: data.bounds }, [], validation);
    } catch (error) {
      zipError = error.message;
    }
    telemetry.zipMs = performance.now() - zipStart;
    sample();
    self.postMessage({ results, validation, zip, zipError, telemetry });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
});
