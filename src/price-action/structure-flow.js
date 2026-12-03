import { advanceStructure, createStructure, profiles } from '../intelligence/structure.js';

export const FLOW_VERSION = 'structure-flow/context-1';
export const FLOW_STATES = Object.freeze({
  search: 'Ricerca della struttura', broken: 'Rottura rilevata', awaitingRetracement: 'Attesa del ritracciamento',
  retraced: 'Ritracciamento confermato', awaitingTrigger: 'Attesa del trigger', confirmed: 'Setup confermato',
  virtual: 'Posizione virtuale', closed: 'Chiusura o invalidazione'
});
const next = {
  track: ['broken', 'awaitingRetracement'],
  retracementConfirmed: ['awaitingRetracement', 'retraced'],
  armTrigger: ['retraced', 'awaitingTrigger'],
  triggerConfirmed: ['awaitingTrigger', 'confirmed'],
  positionOpened: ['confirmed', 'virtual'],
  positionClosed: ['virtual', 'closed']
};

export function createStructureFlow() {
  return { version: FLOW_VERSION, phase: 'search', lastAt: null, broken: null, touch: null, resumption: null,
    invalidation: null, history: [] };
}

const finitePrice = value => Number.isFinite(value) && value > 0;
const record = (state, phase, event) => {
  const entry = { phase, type: event.type, confirmedAt: event.confirmedAt, observedAt: event.observedAt, reason: event.reason ?? null, ruleVersion: event.ruleVersion ?? null };
  return { ...state, phase, lastAt: event.observedAt, history: [...state.history, entry].slice(-64) };
};

// The reducer is the lifecycle contract. Operational events need an explicit, externally validated rule decision.
export function transitionStructure(state, event) {
  const lastStage = state.history.at(-1)?.confirmedAt;
  if (!Number.isFinite(event.observedAt) || !Number.isFinite(event.confirmedAt) ||
      event.confirmedAt > event.observedAt || event.confirmedAt < lastStage || (state.lastAt !== null && event.observedAt < state.lastAt)) return state;
  if (event.type === 'break') {
    if (!finitePrice(event.price) || ![1, -1].includes(event.direction) || state.phase === 'virtual' ||
        event.confirmedAt <= (state.broken?.confirmedAt ?? -Infinity)) return state;
    return record({ ...state, broken: { id: event.id, price: event.price, direction: event.direction,
      confirmedAt: event.confirmedAt, observedAt: event.observedAt }, touch: null, resumption: null, invalidation: null }, 'broken', event);
  }
  if (event.type === 'reset' && state.phase !== 'virtual') return record({ ...state, broken: null, touch: null,
    resumption: null, invalidation: null }, 'search', event);
  if (!state.broken || event.confirmedAt <= state.broken.confirmedAt) return state;
  if (event.type === 'invalidate' && state.phase !== 'closed' && state.phase !== 'virtual' && event.reason) {
    return record({ ...state, invalidation: event.reason }, 'closed', event);
  }
  if (state.phase === 'awaitingRetracement') {
    if (event.type === 'touch' && state.touch === null) return { ...state, lastAt: event.observedAt,
      touch: { confirmedAt: event.confirmedAt, observedAt: event.observedAt } };
    if (event.type === 'reaction' && state.touch && state.resumption === null && event.confirmedAt > state.touch.confirmedAt) {
      return { ...state, lastAt: event.observedAt, resumption: { confirmedAt: event.confirmedAt, observedAt: event.observedAt } };
    }
  }
  const step = next[event.type];
  if (!step || state.phase !== step[0] || (event.type !== 'track' && (event.validated !== true || typeof event.ruleVersion !== 'string' || !event.ruleVersion.trim()))) return state;
  return record(state, step[1], event);
}

export const CHART_INPUTS = Object.freeze({
  time: 'confirmed', range: 'adapter-required', tick: 'adapter-required', renko: 'adapter-required'
});
export function createStructureTrack() {
  return { levels: createStructure(profiles.standard), candles: [], cursor: null, observedAt: null, flow: createStructureFlow() };
}

export function ingestStructure(track, bars, observedAt, { gap } = {}) {
  if (!Number.isFinite(observedAt) || observedAt < (track.observedAt ?? -Infinity)) return track;
  for (const bar of bars) {
    const availableAt = bar.availableAt ?? bar.end;
    if (bar.provisional || bar.displayOnly || ![bar.t, bar.end, bar.o, bar.h, bar.l, bar.c, availableAt].every(Number.isFinite) ||
        bar.t >= bar.end || bar.l <= 0 || bar.l > Math.min(bar.o, bar.c) || bar.h < Math.max(bar.o, bar.c) ||
        bar.end > availableAt || availableAt > observedAt || bar.t <= (track.cursor?.t ?? -Infinity)) continue;
    const timing = { confirmedAt: bar.end, observedAt };
    if (track.cursor && gap?.(track.cursor.end, bar.t)) {
      track.levels = createStructure(profiles.standard);
      track.candles = [];
      track.flow = transitionStructure(track.flow, { ...timing, type: 'invalidate', reason: 'Sequenza strutturale interrotta da una lacuna' });
    }
    const before = track.flow;
    track.candles.push({ ...bar });
    track.candles = track.candles.slice(-2 * profiles.standard.external - 1);
    advanceStructure(track.levels, track.candles, observedAt);
    track.cursor = { t: bar.t, end: bar.end };
    track.observedAt = observedAt;
    const crossed = track.levels.internal.breaks.at(-1);
    if (crossed?.confirmedAt === bar.end) {
      track.flow = transitionStructure(before, { ...timing, type: 'break', id: crossed.id,
        direction: crossed.direction === 'up' ? 1 : -1, price: crossed.price });
      continue;
    }
    if (before.phase === 'broken') {
      track.flow = transitionStructure(before, { ...timing, type: 'track' });
    }
    const { broken, touch } = track.flow;
    if (broken && bar.l <= broken.price && broken.price <= bar.h && !touch) {
      track.flow = transitionStructure(track.flow, { ...timing, type: 'touch' });
    } else if (touch && broken.direction * (bar.c - broken.price) > 0) {
      track.flow = transitionStructure(track.flow, { ...timing, type: 'reaction' });
    }
  }
  return track;
}

export function structureContext(operating, macro, frames) {
  const summarize = (track, scope) => {
    const scale = track?.levels[scope];
    return { high: scale?.high ?? null, low: scale?.low ?? null, direction: scale?.direction ?? 'unknown',
      lastBreak: scale?.breaks.at(-1) ?? null, lastCloseAt: track?.cursor?.end ?? null };
  };
  const flow = operating?.flow ?? createStructureFlow();
  const levels = { operating: summarize(operating, 'internal'), macro: summarize(macro, 'external') };
  const satisfied = [
    ...(levels.operating.lastCloseAt ? ['Candele operative confermate'] : []),
    ...(levels.macro.lastCloseAt ? ['Serie guida confermata'] : []),
    ...(flow.broken ? ['Rottura strutturale osservata'] : []),
    ...(flow.touch ? ['Contatto col livello rotto'] : []),
    ...(flow.resumption ? ['Chiusura successiva dalla parte della rottura'] : [])
  ];
  return { id: 'structure-flow', version: FLOW_VERSION, status: flow.invalidation ? 'invalidated' :
    flow.broken ? 'forming' : 'observing', phase: flow.phase, frames, levels, flow, satisfied,
    missing: ['Criteri validati di ritracciamento, trigger, stop e target'],
    execution: { score: null, stop: null, target: null, enabled: false },
    extensions: { chart: CHART_INPUTS, volume: 'richiede fonte qualificata', vwap: null, deviationBands: null } };
}
