import { GRACE, hasGap, inspectBars } from '../market.js';

const confirmedAt = bar => Math.max(bar.end + GRACE, bar.availableAt ?? 0);

// Intersect continuous confirmed coverage across all required frames. Keep the
// longest elapsed-time interval; ties prefer the earlier interval.
export function commonWindow(instrument, series, required, { start, end }) {
  let common = [{ start, end }];
  for (const frame of new Set(required)) {
    const runs = [];
    let left = null, last = null;
    const finish = (right) => {
      if (left != null && Math.min(right, end) > Math.max(left, start)) {
        runs.push({ start: Math.max(left, start), end: Math.min(right, end) });
      }
    };
    for (const bar of series[frame] ?? []) {
      if (bar.provisional || bar.displayOnly || confirmedAt(bar) > end) continue;
      if (last && hasGap(instrument, last.end, bar.t)) {
        finish(confirmedAt(last));
        left = bar.t;
      }
      left ??= bar.t > start && !hasGap(instrument, start, bar.t) ? start : bar.t;
      last = bar;
    }
    if (!last) return null;
    finish(inspectBars(instrument, frame, [last], end).stale ? confirmedAt(last) : end);
    const intersection = [];
    for (let i = 0, j = 0; i < common.length && j < runs.length;) {
      const first = Math.max(common[i].start, runs[j].start), last = Math.min(common[i].end, runs[j].end);
      if (first < last) intersection.push({ start: first, end: last });
      if (common[i].end <= runs[j].end) i++;
      else j++;
    }
    common = intersection;
    if (!common.length) return null;
  }
  return common.reduce((best, row) => !best || row.end - row.start > best.end - best.start ? row : best, null);
}
