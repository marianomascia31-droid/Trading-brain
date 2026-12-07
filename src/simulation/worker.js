import { runComparison, runValidation } from './replay.js';

self.addEventListener('message', ({ data }) => {
  try {
    const progress = (variant, count, scenario, totalScenarios) => self.postMessage({ progress: { variant, count, scenario, totalScenarios } });
    if (data.options.validation) {
      const validation = runValidation(data.dataset, data.options, progress);
      self.postMessage({ results: validation.training, validation });
    } else self.postMessage({ results: runComparison(data.dataset, data.options, progress) });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
});
