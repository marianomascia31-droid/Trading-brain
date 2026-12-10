import { brokerExecutionBar } from './broker/calendar.js';
import { GRACE, MINUTE, hasGap, inspectBars, sameBar, seriesKey } from './market.js';
import { baseline, strongest, WINDOW } from './strategy.js';
import { fillEntry, protectiveExit } from './positions.js';
import { updateRiskAtClose } from './strategies/risk.js';

export const ENTRY_AGE = 5 * MINUTE;
const HISTORY_LIMIT = 5000;
export const initialState = () => ({
  config: { enabled: false, threshold: 80, effectiveAt: 0 },
  series: {}, positions: {}, cooldown: {}, operations: [], signals: []
});

export function configure(state, patch, at) {
  const enabled = patch.enabled ?? state.config.enabled;
  const threshold = patch.threshold ?? state.config.threshold;
  if (![70, 80, 90].includes(threshold)) throw new Error('Soglia non valida');
  if (enabled === state.config.enabled && threshold === state.config.threshold) return;
  state.config = { enabled, threshold, effectiveAt: at };
  if (!enabled) {
    for (const [id, position] of Object.entries(state.positions)) {
      if (position.status !== 'pending') continue;
      position.status = 'cancelled';
      position.cancelReason = 'Ingresso sospeso con OFF';
      state.operations.push(position);
      delete state.positions[id];
    }
  }
}

function event(position, bar, observedAt, type, details) {
  return {
    id: position.id + ':' + type, positionId: position.id, type, instrument: position.instrument,
    frame: position.frame, direction: position.direction, candleAt: bar.t, candleCloseAt: bar.end,
    observedAt, strategyVersion: position.strategyVersion, ...details
  };
}

function openIntent(state, instrument, frame, bar, now, result, choice, strategy, setup) {
  const id = [instrument.id, frame, strategy.version, bar.t].join('|');
  const position = {
    id, instrument: instrument.id, frame, direction: choice.direction, status: 'pending',
    strategyVersion: strategy.version, signalAt: now, reference: bar.c, atr: result.atr,
    ...(strategy.id ? { strategyId: strategy.id } : {}),
    ...(strategy.managementPreset ? { managementPreset: strategy.managementPreset } : {}),
    ...(setup ? { setup: structuredClone(setup), risk: { ...setup.risk } } : {})
  };
  state.positions[instrument.id] = position;
  state.signals.push(event(position, bar, now, choice.direction > 0 ? 'BUY' : 'SELL', {
    reference: bar.c, score: choice.score, contributions: choice.contributions,
    reason: setup?.reason ?? 'Soglia tecnica raggiunta',
    ...(setup ? { strategyName: setup.name, risk: { ...setup.risk }, decisionVersion: setup.decisionVersion } :
      { threshold: state.config.threshold, ...(strategy.id ? { strategyName: strategy.id } : {}) })
  }));
}

export function closePosition(state, position, bar, now, exit) {
  const result = ['SCORE_OPPOSTO', 'INVALIDAZIONE_STRUTTURALE', 'CAMBIO_SCENARIO', 'STOP_OUT',
    'DETERIORAMENTO_MOMENTUM', 'CAMBIO_REGIME'].includes(exit.reason) ?
    position.exitIntent : null;
  position.status = 'closed';
  position.exit = { ...exit, candleAt: bar.t, observedAt: now };
  state.operations.push(position);
  delete state.positions[position.instrument];
  state.cooldown[position.instrument] = { frame: position.frame, remaining: 5 };
  state.signals.push(event(position, bar, now, 'CLOSE', {
    score: result?.score ?? null, contributions: result?.contributions ?? [],
    reference: result?.reference ?? (exit.reason.startsWith('STOP') ? position.stop : position.target),
    execution: exit.price, reason: exit.reason, decisionVersion: result?.strategyVersion ?? null
  }));
}

// Shared live/replay entry point. Pass only bars observable by observedAt.
export function processBatch(state, {
  instrument, frame, bars, observedAt, requestedAt = observedAt, allowEntries = true, entryAfter = 0,
  strategy = baseline, onConfirmed, validation, entryDecision, onDecision, contextForExit, onFill, onPositionClosed, onPositionMark, decisionDelay = 0, entryFilter, onSignal, scheduledExit, onEntryCheck, onCancel, manageProfit, entryPlan, onHold, entryGate, signalOnly=false
}) {
  const id = instrument.id, key = seriesKey(id, frame);
  const series = state.series[key] ??= { history: [], cursor: null, requestAt: -1 };
  if (requestedAt <= series.requestAt) return series.info;
  const info = inspectBars(instrument, frame, bars, requestedAt);
  const accepted = new Map(series.history.map(bar => [bar.t, bar]));
  let revisions = 0;
  let gap = false;
  let previous = series.history.at(-1);
  const incoming = [];
  for (const bar of info.confirmed) {
    if (series.cursor !== null && bar.t <= series.cursor) {
      if (accepted.has(bar.t) && !sameBar(accepted.get(bar.t), bar)) revisions++;
      continue;
    }
    if (previous && hasGap(instrument, previous.end, bar.t)) {
      if (series.cursor !== null) {
        gap = true;
        break;
      }
      incoming.length = 0;
    }
    incoming.push(bar);
    previous = bar;
  }
  const last = info.confirmed.at(-1);
  const provisional = bars.at(-1);
  const blocked = validation?.blocked || provisional?.displayOnly;
  const provisionalGap = Boolean(last && provisional?.t > last.t && hasGap(instrument, last.end, provisional.t));
  const fresh = Boolean(last && !blocked && !info.stale && !gap && !provisionalGap && !revisions &&
    observedAt - last.end <= ENTRY_AGE);
  const hadCursor = series.cursor !== null;
  const warmup = strategy.warmup ?? 1;
  let evaluation = null;
  for (const bar of incoming) {
    series.history.push(bar);
    series.cursor = bar.t;
    const timely = fresh && bar.t === last.t && bar.end + GRACE <= observedAt;
    const window = series.history.slice(-WINDOW);
    const position = state.positions[id];
    const check = onEntryCheck && bar.t === last.t && bar.end > entryAfter ? code => onEntryCheck(code, bar) : null;
    if (position?.frame === frame) {
      check?.('position');
      if (position.setup?.executionMode === 'quote') {
        if (timely && position.status === 'open') onHold?.(position, bar, observedAt);
        continue;
      }
      const executionBar = brokerExecutionBar(instrument, frame, bar);
      if (position.status === 'pending' && Number.isFinite(position.setup?.expiresAt) && executionBar.t >= position.setup.expiresAt) {
        position.status = 'cancelled';
        position.cancelReason = 'Segnale Momentum scaduto';
        onCancel?.(position, bar, observedAt);
        state.operations.push(position);
        delete state.positions[id];
        continue;
      }
      if (position.status === 'pending' && executionBar.t >= position.signalAt + decisionDelay) {
        fillEntry(position, executionBar);
        if (position.status === 'open' && onFill?.(position, executionBar, observedAt) === false) {
          position.status = 'cancelled';
          position.cancelReason ??= 'Capitale o rischio disponibile insufficiente';
          position.entry = null;
        }
        if (position.status === 'cancelled') {
          onCancel?.(position, bar, observedAt);
          state.operations.push(position);
          delete state.positions[id];
          continue;
        }
      }
      if (position.status === 'open' && executionBar.t >= position.entry.at) {
        const evaluateExit = () => protectiveExit(position, executionBar, scheduledExit?.(position, executionBar), decisionDelay);
        const exit = position.profit && manageProfit ?
          manageProfit(position, executionBar, observedAt, { evaluateExit, decisionDelay, reliable: !blocked && !revisions }) : evaluateExit();
        if (exit) {
          closePosition(state, position, bar, observedAt, exit.at == null && executionBar.end < bar.end ?
            { ...exit, at: executionBar.end - 1 } : exit);
          onPositionClosed?.(position, bar, observedAt);
        } else if (position.risk) {
          updateRiskAtClose(position, bar, observedAt, timely ? contextForExit?.(position) : null,
            { timely, reliable: !blocked && !revisions });
        } else if (timely && !position.exitIntent && bar.end > state.config.effectiveAt) {
          const result = window.length >= warmup ? strategy.evaluate(window) : null;
          const opposite = position.direction > 0 ? result?.sell : result?.buy;
          if (opposite && opposite.score >= state.config.threshold) {
            position.exitIntent = { ...opposite, reference: bar.c, observedAt, strategyVersion: strategy.version };
          }
        }
        if (!exit) {
          if (!blocked && !revisions) onHold?.(position, bar, observedAt);
          onPositionMark?.(position, bar, observedAt);
        }
      }
      continue;
    }
    const cooldown = state.cooldown[id];
    if (cooldown) {
      check?.('cooldown');
      if (cooldown.frame === frame && --cooldown.remaining === 0) delete state.cooldown[id];
      continue;
    }
    if (position || !hadCursor || !timely || !allowEntries ||
        bar.end <= Math.max(state.config.effectiveAt, entryAfter)) {
      check?.(position ? 'position' : !hadCursor ? 'initial' : !timely ? 'feed' : 'inactive');
      continue;
    }
    if (entryDecision) {
      const decision = entryDecision(bar, observedAt);
      if (decision) {
        evaluation = { at: observedAt, candleCloseAt: bar.end, reason: decision.reason };
        onDecision?.(decision);
      }
      const setup = decision?.setup;
      if (state.config.enabled && decision?.state === 'confirmed' && setup?.frame === frame &&
          setup.candleCloseAt === bar.end && setup.reference === bar.c && setup.observedAt === observedAt) {
        const gate = entryGate?.(bar, observedAt, setup);
        if (gate?.blocked) { onDecision?.({ ...decision, state: 'noTrade', setup: undefined, reason: gate.reason }); check?.('intelligence'); continue; }
        openIntent(state, instrument, frame, bar, observedAt, setup, setup, { version: setup.strategyVersion }, setup);
        onSignal?.(state.signals.at(-1), state.positions[id], bar);
        if(signalOnly)delete state.positions[id];
        check?.('entered');
      } else check?.(!state.config.enabled ? 'inactive' : decision?.state === 'confirmed' ? 'conflict' : decision?.state ?? 'noTrade');
      continue;
    }
    if (!state.config.enabled) { check?.('inactive'); continue; }
    const result = window.length >= warmup ? strategy.evaluate(window) : null;
    if (!result) { check?.('warmup'); continue; }
    const choice = strongest(result);
    if (!(choice.score >= state.config.threshold)) { check?.('threshold'); continue; }
    if (entryFilter && !entryFilter(bar, result, choice)) { check?.('filter'); continue; }
    const plan = entryPlan?.(bar, result, choice);
    if (entryPlan && !plan) { check?.('filter'); continue; }
    const gate = entryGate?.(bar, observedAt, choice, result);
    if (gate?.blocked) { check?.('intelligence'); continue; }
    openIntent(state, instrument, frame, bar, observedAt, result, choice, strategy, plan);
    onSignal?.(state.signals.at(-1), state.positions[id], bar);
    if(signalOnly)delete state.positions[id];
    check?.('entered');
  }
  onConfirmed?.(incoming, observedAt);
  series.history = series.history.slice(-HISTORY_LIMIT);
  series.requestAt = requestedAt;
  series.provisional = !provisional?.displayOnly && !gap && !provisionalGap && provisional?.t > (series.cursor ?? -1) ? provisional : null;
  series.info = {
    updatedAt: observedAt, lastConfirmed: series.history.at(-1)?.end ?? null,
    ...(entryDecision ? { cycle: { at: observedAt, candleCloseAt: last?.end ?? null,
      receivedNew: incoming.length > 0, evaluation,
      reason: evaluation?.reason ?? (blocked ? 'Validazione locale del feed' : gap || provisionalGap ? 'Lacuna nel feed' :
        revisions ? 'Revisione del dato già confermato' : !last ? 'Nessuna candela confermata' :
        !incoming.length ? 'Nessuna nuova candela confermata' : !fresh ? 'Trigger troppo vecchio o feed obsoleto' :
        !hadCursor ? 'Inizializzazione dello storico' : state.positions[id] ? 'Posizione virtuale già presente' :
        state.cooldown[id] ? 'Pausa tra operazioni' : !allowEntries ? 'Trigger inattivo per questa vista o configurazione' :
        last.end <= Math.max(state.config.effectiveAt, entryAfter) ? 'Candela precedente all’attivazione' :
        'Attesa del prossimo trigger') } } : {}),
    healthy: Boolean(last && !blocked && !info.stale && !gap && !provisionalGap && !revisions && series.history.length >= warmup),
    message: blocked ? 'Validazione locale · segnali sospesi' : gap || provisionalGap ? 'Lacuna nel feed: recupero in attesa' : info.stale || !last ? info.message :
      revisions ? 'Revisioni storiche rilevate · ingressi sospesi' :
      series.history.length < warmup ? 'Storico insufficiente per lo score' : info.message
  };
  return series.info;
}
