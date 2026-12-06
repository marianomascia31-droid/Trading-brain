import { atr } from '../indicators.js';
import { advanceStructure, createStructure } from '../intelligence/structure.js';

export const VERSION = 'institutional-price-action/1.0';
export const DEFAULTS = Object.freeze({ internal: 2, external: 5, equalATR: .15, gapATR: .1,
  displacementATR: 1.15, compressionRatio: .65, expansionRatio: 1.4, zoneLifetime: 30 });
export function institutionalSettings(options = {}) {
  const values = { ...DEFAULTS, ...options };
  createStructure(values);
  for (const field of ['equalATR', 'gapATR', 'displacementATR', 'compressionRatio', 'expansionRatio']) {
    if (!Number.isFinite(values[field]) || values[field] <= 0) throw new RangeError('Parametro istituzionale non valido: ' + field);
  }
  if (values.compressionRatio >= 1 || values.expansionRatio <= 1 || !Number.isInteger(values.zoneLifetime) ||
      values.zoneLifetime < 2 || values.zoneLifetime > 200) throw new RangeError('Compressione, espansione o durata non valida');
  return values;
}

export function createInstitutionalContext(options) {
  const settings = institutionalSettings(options);
  return { version: VERSION, settings, structure: createStructure(settings), bars: [], zones: [], events: [],
    liquidity: [], sweptSessions: {}, cursor: null, observedAt: null, sequence: 0, latest: null };
}

const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.ceil((sorted.length - 1) / 2)]) / 2;
};
const valid = bar => bar && [bar.t, bar.end, bar.o, bar.h, bar.l, bar.c].every(Number.isFinite) &&
  bar.t < bar.end && bar.l > 0 && bar.l <= Math.min(bar.o, bar.c) && bar.h >= Math.max(bar.o, bar.c);
const direction = (bar, side) => (bar.c - bar.o) * side > 0;

export function observeInstitutional(state, bar, observedAt, { gap = false, sessionLevels = [] } = {}) {
  if (!valid(bar) || bar.provisional || bar.displayOnly || !Number.isFinite(observedAt) ||
      bar.end > observedAt || (bar.availableAt ?? bar.end) > observedAt ||
      (state.cursor !== null && bar.t <= state.cursor) || observedAt < (state.observedAt ?? -Infinity)) return null;
  if (gap) {
    state.structure = createStructure(state.settings);
    state.bars = [];
    state.zones = [];
    state.liquidity = [];
    state.events = [];
    state.sweptSessions = {};
  }
  state.sweptSessions ??= {};
  const { settings } = state, index = ++state.sequence, prior = state.bars.at(-1);
  const knownATR = atr(state.bars).at(-1) ?? null;
  const priorRanges = state.bars.slice(-20).map(row => row.h - row.l);
  const recent = state.bars.slice(-5).map(row => row.h - row.l);
  const normal = priorRanges.length === 20 ? median(priorRanges) : null;
  const compression = normal > 0 && recent.length === 5 && recent.reduce((a, b) => a + b, 0) / 5 <= normal * settings.compressionRatio;
  const expansion = normal > 0 && bar.h - bar.l >= normal * settings.expansionRatio;
  const side = Math.sign(bar.c - bar.o);
  const displacement = knownATR > 0 && Math.abs(bar.c - bar.o) >= knownATR * settings.displacementATR;
  const emitted = [];
  const emit = (type, suffix, fields) => {
    const value = { id: [type, suffix, bar.t].join('|'), type, barAt: bar.t, confirmedAt: bar.end, observedAt, index, ...fields };
    emitted.push(value);
    return value;
  };

  for (const zone of state.zones.filter(item => item.status !== 'invalidated' && item.status !== 'expired')) {
    if (index - zone.index > settings.zoneLifetime) { zone.status = 'expired'; zone.expiredAt = observedAt; continue; }
    if (zone.side > 0 ? bar.c < zone.low : bar.c > zone.high) {
      zone.status = 'invalidated';
      zone.invalidatedAt = observedAt;
      emit('zone-invalidated', zone.id, { zoneId: zone.id });
    } else if (zone.status === 'active' && bar.l <= zone.high && bar.h >= zone.low) {
      zone.status = 'mitigated';
      zone.mitigatedAt = observedAt;
      emit('mitigation', zone.id, { zone: { ...zone } });
    }
  }
  const existingLevels = [...state.liquidity.filter(level => !level.sweptAt && index - level.index <= settings.zoneLifetime),
    ...sessionLevels.filter(level => Number.isFinite(level.price) && level.observedAt <= observedAt && level.side && !state.sweptSessions[level.id])];
  for (const level of existingLevels) {
    const swept = level.side > 0 ? bar.h > level.price && bar.c < level.price : bar.l < level.price && bar.c > level.price;
    if (swept) {
      emit('liquidity-sweep', level.id, { side: -level.side, level: level.price, extreme: level.side > 0 ? bar.h : bar.l });
      if (state.liquidity.includes(level)) level.sweptAt = observedAt;
      else state.sweptSessions[level.id] = index;
    }
  }

  state.bars.push({ ...bar });
  state.bars = state.bars.slice(-Math.max(100, 2 * settings.external + 1));
  advanceStructure(state.structure, state.bars, observedAt);
  const breaks = [];
  for (const [scope, scale] of Object.entries(state.structure)) {
    const crossed = scale.breaks.at(-1);
    if (crossed?.confirmedAt === bar.end) {
      const breakSide = crossed.direction === 'up' ? 1 : -1;
      breaks.push(emit(crossed.type, scope, { ...crossed, side: breakSide }));
      if (crossed.type === 'CHoCH' && displacement && side === breakSide) emit('MSS', scope, { side, price: crossed.price });
    }
    if (knownATR === null) continue;
    for (const [pivotIndex, pivot] of scale.swings.entries()) {
      if (pivot.confirmedAt !== bar.end) continue;
      const previous = scale.swings.slice(0, pivotIndex).findLast(item => item.side === pivot.side);
      const levelSide = pivot.side === 'high' ? 1 : -1;
      if (previous && Math.abs(previous.price - pivot.price) <= settings.equalATR * knownATR) {
        const value = emit(levelSide > 0 ? 'EQH' : 'EQL', scope, {
          side: levelSide, price: (pivot.price + previous.price) / 2, pivots: [previous.id, pivot.id]
        });
        state.liquidity.push(value);
      }
      state.liquidity.push({ ...pivot, side: levelSide, index });
    }
  }

  const addZone = (type, zoneSide, low, high) => {
    if (high <= low) return;
    state.zones.push({ ...emit(type, zoneSide, { side: zoneSide, low, high }), status: 'active' });
  };
  const first = state.bars.at(-3);
  if (first && knownATR > 0) {
    if (bar.l - first.h >= settings.gapATR * knownATR) addZone('FVG', 1, first.h, bar.l);
    if (first.l - bar.h >= settings.gapATR * knownATR) addZone('FVG', -1, bar.h, first.l);
  }
  if (displacement && breaks.some(event => event.side === side)) {
    const candidate = state.bars.slice(-6, -1).findLast(row => direction(row, -side));
    if (candidate) addZone('OB', side, candidate.l, candidate.h);
  }
  const { high, low } = state.structure.external;
  const equilibrium = high && low && high.price > low.price ? (high.price + low.price) / 2 : null;
  state.zones = state.zones.slice(-100);
  for (const [key, seen] of Object.entries(state.sweptSessions)) if (index - seen > 500) delete state.sweptSessions[key];
  state.liquidity = state.liquidity.slice(-100);
  state.events = [...state.events, ...emitted.map(value => structuredClone(value))].slice(-150);
  state.cursor = bar.t;
  state.observedAt = observedAt;
  state.latest = { bar: { ...bar }, previous: prior, observedAt, index, atr: knownATR, emitted, displacement,
    side, compression, expansion, equilibrium, premium: equilibrium === null ? null : bar.c > equilibrium,
    dealingRange: equilibrium === null ? null : { high: high.price, low: low.price }, sessionLevels };
  return state.latest;
}
