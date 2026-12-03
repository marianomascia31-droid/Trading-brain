import { atr } from '../indicators.js';

export function percentileRank(sample, value) {
  if (!sample.length || !Number.isFinite(value)) return null;
  const less = sample.filter(item => item < value).length;
  const equal = sample.filter(item => item === value).length;
  return 100 * (less + equal / 2) / sample.length;
}

export function measureVolatility(bars) {
  const ranges = atr(bars);
  const normalized = ranges.map((value, i) => value === null ? null : 100 * (value / bars[i].c));
  const natr = normalized.at(-1) ?? null, previous = normalized.at(-6) ?? null;
  const sample = normalized.slice(-101, -1).filter(Number.isFinite);
  const percentile = sample.length < 30 ? null : percentileRank(sample, natr);
  const ratio = previous > 0 && natr !== null ? natr / previous : null;
  const ordered = [...sample].sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  const median = ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
  const compression = percentile !== null && natr > 0 && percentile <= 20 && natr <= 0.85 * median;
  const expansion = percentile !== null && percentile >= 80 &&
    (ratio >= 1.15 || (previous === 0 && natr > 0));
  const abnormal = percentile !== null && percentile >= 95 &&
    (ratio >= 1.5 || (previous === 0 && natr > 0));
  return { atr: ranges.at(-1) ?? null, natr, percentile, sampleSize: sample.length,
    changeRatio: ratio, compression, expansion, abnormal };
}
