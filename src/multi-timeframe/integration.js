import { FRAME_ORDER, createMultiData, ingestNative } from './data.js';
import { seriesKey } from '../market.js';

export function multiDataFor(root, instrument, now) {
  const archive = root.multiTimeframe ??= {};
  if (archive[instrument.id]) return archive[instrument.id];
  const state = archive[instrument.id] = createMultiData(instrument);
  // A migrated cache becomes observable now. Its historic receipt times are unknown.
  for (const frame of [...FRAME_ORDER].reverse()) {
    const bars = root.series[seriesKey(instrument.id, frame)]?.history;
    if (bars?.length) ingestNative(state, frame, { bars, requestedAt: now, observedAt: now });
  }
  return state;
}
