import { frames, inspectBars, instrumentFor, MINUTE, seriesKey, tradingSession } from '../market.js';
import { FRAME_ORDER, refreshDue } from '../multi-timeframe/data.js';

export function scannerSettings(options = {}) {
  const watch = [...new Set(options.watch ?? [])];
  if (watch.some(id => !instrumentFor(id))) throw new RangeError('Strumento scanner non valido');
  const priority = [...new Set(options.priority ?? [])].filter(id => watch.includes(id));
  const frame = options.frame ?? 'M15';
  if (!Object.hasOwn(frames, frame)) throw new RangeError('Timeframe dello scanner non valido');
  return { watch, priority, frame, entries: Boolean(options.entries),
    enabledAt: Number.isFinite(options.enabledAt) ? options.enabledAt : 0 };
}

export function operationalTrigger(root, instrument, selected, frame, trigger, visible) {
  if (!visible) return null;
  if (instrument === selected) return trigger ?? frame;
  const scanner = scannerSettings(root.scanner);
  return scanner.entries && scanner.watch.includes(instrument) ? trigger ?? scanner.frame : null;
}

// Tasks are unique per instrument and frame. Candidate slots use the analysis budget, including scanner entries.
export function planLiveRequests({ root, selected, frame, trigger, roles, visible, historical, cursor = 0 }) {
  const rows = new Map(), put = (instrument, interval, priority, process) => {
    const key = seriesKey(instrument, interval), prior = rows.get(key);
    if (!interval || !Object.hasOwn(frames, interval)) return;
    if (prior) {
      prior.process ||= process;
      if (priority === 'operational') prior.priority = priority;
    } else rows.set(key, { instrument, frame: interval, priority, process });
  };
  for (const [id, position] of Object.entries(root.positions)) put(id, position.frame, 'operational', true);
  const required = new Set(Object.values(roles ?? {}).filter(Boolean));
  const setup = roles?.trigger ?? roles?.setup;
  const support = (symbol, needed = required, activeTrigger = setup) => {
    const available = root.multiTimeframe?.[symbol]?.series;
    const intervals = FRAME_ORDER.filter(interval => needed.has(interval) && interval !== activeTrigger);
    intervals.sort((a, b) => Number(Boolean(available?.[a]?.receivedAt)) - Number(Boolean(available?.[b]?.receivedAt)));
    for (const interval of intervals) put(symbol, interval, 'analysis', false);
  };
  if (visible) for (const position of Object.values(root.positions)) {
    if (position.risk) support(position.instrument, new Set(Object.values(position.setup?.roles ?? {}).filter(Boolean)), position.frame);
  }
  if (!visible || historical) return { rows: [...rows.values()], next: cursor };

  // Preserve the immediate chart price and then warm the guides before the experimental trigger.
  if (frame !== trigger) put(selected, frame, 'analysis', !trigger);
  support(selected);
  put(selected, trigger ?? frame, 'analysis', true);
  for (const [id, cooldown] of Object.entries(root.cooldown)) put(id, cooldown.frame, 'analysis', true);

  const scanner = scannerSettings(root.scanner);
  const symbols = root.monitoring?.paused ? [] : scanner.watch.filter(id => id !== selected);
  const preferred = scanner.priority.filter(id => symbols.includes(id));
  const rotation = [...symbols, ...preferred];
  const symbol = rotation.length ? rotation[cursor % rotation.length] : null;
  if (symbol) {
    support(symbol);
    // Radar always needs its own confirmed trigger. In Baseline mode the chosen scanner interval is the chart interval.
    put(symbol, setup, 'analysis', setup === (trigger ?? scanner.frame) && scanner.entries);
    if (!trigger) put(symbol, scanner.frame, 'analysis', scanner.entries);
  }
  for (const interval of FRAME_ORDER) put(selected, interval, 'analysis', false);
  return { rows: [...rows.values()], next: rotation.length ? (cursor + 1) % rotation.length : 0 };
}

export function monitoringStatus({ online, key, storage, hidden, now, lastCycle, previous }) {
  const status = !storage ? 'storage' : !key ? 'key' : !online ? 'offline' : hidden ? 'hidden' : 'active';
  const elapsed = lastCycle == null ? null : Math.max(0, now - lastCycle);
  return { status, elapsed, interrupted: status !== 'active' || elapsed > 360_000,
    lastCycle, resumedAt: previous?.resumedAt ?? null };
}

export function monitorRecovery(previous, now, pauseAt) {
  const from = pauseAt ?? previous;
  if (from != null && now > from) return { from, resumedAt: now, durationMs: now - from };
  return null;
}

export function requestIsDue(root, task, now, visibleChart) {
  const { instrument, frame, process } = task;
  const archive = root.multiTimeframe?.[instrument];
  if (!archive || refreshDue(archive, frame, now)) return true;
  const symbol = archive.instrument ?? instrumentFor(instrument);
  const last = root.series[seriesKey(instrument, frame)]?.history.at(-1);
  if (process && (!last || inspectBars(symbol, frame, [last], now).stale)) return true;
  return Boolean(visibleChart && tradingSession(symbol, now) && now - archive.series[frame].requestedAt >= 3 * MINUTE);
}
