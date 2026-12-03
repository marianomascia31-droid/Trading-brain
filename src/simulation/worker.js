import { runComparison } from './replay.js';

self.addEventListener('message', ({ data }) => {
  try {
    const results = runComparison(data.dataset, data.options, (variant, count) => {
      self.postMessage({ progress: { variant, count } });
    });
    self.postMessage({ results });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
});
