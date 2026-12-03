import { seriesKey } from '../market.js';
import { VERSION, createMarketIntelligence, updateMarketIntelligence } from './context.js';

export function intelligenceSeries(state, instrument, frame) {
  const key = seriesKey(instrument.id, frame);
  const archive = state.marketIntelligence ??= {};
  if (archive[key]?.version !== VERSION) {
    const engine = createMarketIntelligence(instrument, frame);
    // Legacy V3.1 restores candle chronology. Its per-candle reception time was not archived.
    updateMarketIntelligence(engine, state.series[key]?.history ?? []);
    archive[key] = engine;
  }
  return archive[key];
}
