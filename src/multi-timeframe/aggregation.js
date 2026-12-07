import { frames, tradingSession } from '../market.js';

export const SOURCES = {
  M5: [], M15: ['M5'], H1: ['M15', 'M5'],
  H4: ['H1', 'M15', 'M5'], D1: ['H1', 'M15', 'M5']
};

function bucket(bar, instrument, target, hours) {
  if (!hours) return null;
  if (target === 'D1') return { t: hours.start, end: hours.end };
  const size = frames[target].ms;
  const anchor = instrument.market === 'etf' ? hours.start : 0;
  const t = anchor + Math.floor((bar.t - anchor) / size) * size;
  // A non-ETF UTC bucket crossing a session open is ambiguous.
  if (t < hours.start || instrument.market === 'metal' && target === 'H4' && t + size > hours.end) return null;
  return { t, end: Math.min(t + size, hours.end) };
}

export function aggregateBars(instrument, source, target, bars, asOf) {
  if (instrument.brokerSource || !SOURCES[target]?.includes(source)) return [];
  const step = frames[source].ms, groups = new Map();
  let hours;
  for (const bar of bars) {
    if (bar.provisional || bar.displayOnly || !Number.isFinite(bar.availableAt) || bar.availableAt > asOf || bar.end > asOf) continue;
    if (!hours || bar.t < hours.start || bar.t >= hours.end) {
      hours = tradingSession(instrument, bar.t);
    }
    const bounds = bucket(bar, instrument, target, hours);
    if (!bounds || bounds.end > asOf) continue;
    const group = groups.get(bounds.t) ?? { ...bounds, sessionEnd: hours.end, bars: [] };
    group.bars.push(bar);
    groups.set(bounds.t, group);
  }
  const result = [];
  for (const group of groups.values()) {
    let cursor = group.t;
    const valid = group.bars.every(bar => {
      if (bar.t !== cursor || bar.end > group.end || bar.end !== Math.min(cursor + step, group.sessionEnd)) return false;
      cursor = bar.end;
      return true;
    });
    if (!valid || cursor !== group.end) continue;
    result.push({ t: group.t, end: group.end, o: group.bars[0].o, c: group.bars.at(-1).c,
      h: Math.max(...group.bars.map(bar => bar.h)), l: Math.min(...group.bars.map(bar => bar.l)),
      ...(group.bars.every(bar => Number.isFinite(bar.volume)) ?
        { volume: group.bars.reduce((sum, bar) => sum + bar.volume, 0) } : {}),
      availableAt: Math.max(...group.bars.map(bar => bar.availableAt)), source: 'local', sourceFrame: source });
  }
  return result;
}

const equalPrices = (left, right) => ['o', 'h', 'l', 'c'].every(key => {
  const tolerance = Number.EPSILON * 8 * Math.max(Math.abs(left[key]), Math.abs(right[key]));
  return Math.abs(left[key] - right[key]) <= tolerance;
});

export function compareBuckets(derived, native) {
  if (derived.t === native.t && derived.end === native.end && equalPrices(derived, native)) return 'match';
  return derived.t < native.end && native.t < derived.end ? 'conflict' : 'different';
}
