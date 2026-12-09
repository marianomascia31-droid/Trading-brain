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

// The account archive is retained. Only the derived H1/H4/D1 caches use new timing.
export function migrateBrokerTiming(root) {
  if (root.brokerTimingVersion === 2) return;
  for (const archive of Object.values(root.multiTimeframe ?? {})) {
    if (!archive.instrument.brokerSource) continue;
    const fresh = createMultiData(archive.instrument);
    for (const frame of ['H1', 'H4', 'D1']) {
      const previous = archive.series[frame];
      archive.series[frame] = { ...fresh.series[frame],
        display: previous.display?.map(bar => ({ ...bar, displayOnly: true })) ?? [] };
    }
  }
  root.brokerTimingVersion = 2;
}
