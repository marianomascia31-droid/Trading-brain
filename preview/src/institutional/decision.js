import { contextAvailability } from '../multi-timeframe/availability.js';
import { capitalStatus, sizeCapitalPosition } from '../capital/engine.js';
import { dailyBlock, dayKey } from '../capital/daily.js';
import { assessAllocation, paperAllocationSettings } from '../live/risk-guard.js';
import { hasGap } from '../market.js';
import { assessStructuralRisk, riskSettings } from '../strategies/risk.js';
import { createInstitutionalContext, observeInstitutional } from './price-action.js';
import { createSetupBook, advanceSetups, enabledFusionSetups, SETUPS, SETUP_VERSION } from './setups.js';
import { adaptiveSettings, riskAdjustment } from './adaptive-risk.js';
import { macroAssessment } from './inputs.js';

export const FUSION = 'institutional-fusion';
export const FUSION_VERSION = 'institutional-fusion/1.0-experimental';
export const FUSION_MODES = Object.freeze({ structure: 'Structure', macro: 'Macro', adaptive: 'Adaptive' });
export function createFusion() {
  return { analysis: createInstitutionalContext(), setups: createSetupBook(), confirmed: [] };
}
export function observeFusion(state, instrument, known, at, seriesContext, setupSettings, onObservation) {
  const names = seriesContext?.session?.named ?? [];
  const levels = names.flatMap(({ id, latestCompleted }) => latestCompleted ? [
    { id: id + '|high|' + latestCompleted.end, side: 1, price: latestCompleted.high, observedAt: latestCompleted.end },
    { id: id + '|low|' + latestCompleted.end, side: -1, price: latestCompleted.low, observedAt: latestCompleted.end }
  ] : []);
  for (const row of known) {
    const old = state.analysis.bars.at(-1);
    if (old && row.t <= old.t || row.end > at || (row.availableAt ?? row.end) > at) continue;
    const gap = Boolean(old && hasGap(instrument, old.end, row.t));
    if (gap) {
      onObservation?.(row, [], Object.values(state.setups.pending).map(item => ({ ...item, state: 'invalidated', reason: 'Lacuna nel feed' })));
      state.setups.pending = {};
    }
    // Current session extrema must not be retroactively injected into old bars.
    const eligible = levels.filter(level => level.observedAt < row.t);
    const observation = observeInstitutional(state.analysis, row, at, { gap, sessionLevels: eligible });
    if (observation) {
      const patterns = [];
      state.confirmed = advanceSetups(state.setups, observation, state.analysis.bars, setupSettings,
        onObservation ? (key, name) => patterns.push({ key, name }) : undefined);
      onObservation?.(row, patterns, state.confirmed);
    }
  }
  return state;
}
export function evaluateFusion(state, snapshot, { mode = 'structure', at, settings, adaptive, macro, macroRules,
  spreadTicks, tickSize, account, guard, requireAccount = false, enabledSetups, quoteToEur, diagnostics = false } = {}) {
  const enabled = enabledFusionSetups(enabledSetups);
  const trace = diagnostics ? [...enabled].map(key => ({ key, id: FUSION + '/' + key, name: SETUPS[key].name })) : [];
  const note = (key, details) => {
    const row = trace.find(item => item.key === key);
    if (row) Object.assign(row, details);
  };
  const stages = [], pass = (level, reason) => stages.push({ level, status: 'passed', reason });
  const result = (type, reason, setup) => ({ state: type, reason, setup, stages, mode, version: FUSION_VERSION,
    ...(diagnostics ? { setupDiagnostics: trace } : {}),
    ...(type === 'forming' && setup ? { candidates: [setup] } : {}),
    strategies: [{ id: FUSION, name: 'Institutional Fusion', status: type === 'confirmed' ? 'selected' :
      type === 'forming' ? 'forming' : 'excluded', reason, score: setup?.score ?? null, compatible: stages[0]?.status === 'passed' }] });
  const deny = (level, reason, state = 'noTrade', setup, block = level === 1 ? 'data' : level === 4 ? 'capital' : 'conditions') => {
    for (const row of trace) if (!row.block) Object.assign(row, { block, reason, missing: [reason] });
    stages.push({ level, status: 'blocked', reason });
    return result(state, reason, setup);
  };
  if (!Object.hasOwn(FUSION_MODES, mode)) throw new RangeError('Modalità Institutional Fusion non valida');
  const calendar = macroAssessment(macro, at, macroRules);
  if (mode === 'macro') return deny(1, calendar.available ? calendar.reason + ' · modalità osservativa' : calendar.reason, 'noTrade', undefined, 'mode');
  const frame = snapshot?.roles.trigger ?? snapshot?.roles.setup, trigger = snapshot?.frames[frame];
  const guide = snapshot?.frames[snapshot?.roles.structure]?.context;
  const availability = contextAvailability(snapshot, at);
  if (!['valid', 'neutral'].includes(availability.kind)) {
    return deny(1, availability.reason, 'noTrade', undefined, availability.kind === 'conflict' ? 'conflict' : 'data');
  }
  if (!trigger?.context || !guide || trigger.data.status !== 'ready') return deny(1, 'Guida o trigger confermato assente');
  if (calendar.blocked) return deny(1, calendar.reason, 'noTrade', undefined, 'calendar');
  pass(1, 'Guida e trigger confermati · ' + guide.regime);
  if (!enabled.size) return deny(2, 'Tutti i setup Fusion sono disattivati');
  const fx = state?.analysis.latest;
  if (!fx || fx.observedAt > at || fx.bar.end !== trigger.data.lastCloseAt || !(fx.atr > 0)) return deny(2, 'Struttura osservabile insufficiente', 'noTrade', undefined, 'data');
  const regimes = [guide.regime, trigger.context.regime];
  const confirmed = state.confirmed.filter(item => enabled.has(item.key) && item.state === 'confirmed' && item.confirmedAt === fx.bar.end &&
    SETUPS[item.key].regimes.some(regime => regimes.includes(regime)));
  for (const key of enabled) {
    const rule = SETUPS[key], terminal = state.confirmed.find(item => item.key === key);
    const triggered = terminal?.state === 'confirmed' && terminal.confirmedAt === fx.bar.end;
    const pending = state.setups.pending[key];
    const satisfied = pending || terminal ? [rule.required] : [];
    if (!rule.regimes.some(regime => regimes.includes(regime))) {
      note(key, { block: 'regime', reason: 'Regime guida/trigger incompatibile: ' + regimes.join(' / '), satisfied, trigger: triggered });
    } else if (triggered) {
      note(key, { trigger: true, satisfied: [...satisfied, rule.trigger] });
    } else if (terminal && terminal.state !== 'confirmed') {
      note(key, { block: terminal.state, reason: terminal.reason, satisfied });
    } else {
      note(key, { block: pending ? 'trigger' : 'conditions', reason: pending ? rule.trigger : rule.required, satisfied });
    }
  }
  const makeSetup = item => ({
    strategyId: FUSION, name: 'Institutional Fusion', strategyVersion: FUSION_VERSION, decisionVersion: SETUP_VERSION,
    setupId: item.key, setupName: SETUPS[item.key].name, frame, direction: item.side, reference: fx.bar.c,
    anchor: item.anchor, atr: fx.atr, observedAt: at, candleCloseAt: fx.bar.end, profile: snapshot.profile,
    roles: { ...snapshot.roles }, regime: guide.regime, trigger: SETUPS[item.key].trigger, invalidation: 'Close oltre l’ancora, scadenza o invalidazione della zona',
    evidence: { satisfied: [SETUPS[item.key].required], missing: [SETUPS[item.key].trigger], level: item.side > 0 ? item.high : item.low }
  });
  if (!confirmed.length) {
    const waiting = Object.values(state.setups.pending).find(item => enabled.has(item.key));
    const invalidated = state.confirmed.find(item => enabled.has(item.key) && item.state === 'invalidated');
    return invalidated ? deny(2, invalidated.reason, 'invalidated', makeSetup(invalidated)) :
      waiting ? deny(2, SETUPS[waiting.key].trigger, 'forming', makeSetup(waiting)) : deny(2, 'Nessun setup compatibile confermato');
  }
  if (new Set(confirmed.map(item => item.side)).size > 1) return deny(2, 'Setup confermati in conflitto', 'noTrade', undefined, 'conflict');
  pass(2, confirmed.map(item => SETUPS[item.key].name).join(', '));
  const options = riskSettings(settings);
  const usable = [], ratings = [];
  for (const item of confirmed) {
    const setup = makeSetup(item);
    const { risk, reason: riskReason } = assessStructuralRisk({ direction: item.side, reference: setup.reference, anchor: setup.anchor, atr: fx.atr,
      targets: [...snapshot.levels.map(row => row.price), ...fx.sessionLevels.map(row => row.price)],
      settings: options });
    if (!risk) { note(item.key, { block: 'rr', reason: riskReason }); ratings.push({ setup: setup.setupName, missing: riskReason }); continue; }
    const momentum = trigger.context.momentum.direction === (item.side > 0 ? 'up' : 'down') && !trigger.context.momentum.weakening;
    const cost = Number.isFinite(spreadTicks) && tickSize > 0 && spreadTicks * tickSize / Math.abs(setup.reference - risk.stop) <= .1;
    const contributions = [{ label: 'Setup e regime confermati', points: 70, weight: 70 },
      { label: 'Momentum coerente', points: momentum ? 15 : 0, weight: 15 },
      { label: 'Spread entro il 10% dello stop', points: cost ? 15 : 0, weight: 15 }];
    const score = contributions.reduce((sum, row) => sum + row.points, 0);
    note(item.key, { score, contributions, ...(score < options.minimumScore ? { block: 'score', reason: 'Soglia tecnica non raggiunta' } : { eligible: true }) });
    ratings.push({ setup: setup.setupName, score, contributions,
      missing: score < options.minimumScore ? 'Soglia tecnica non raggiunta' : null });
    if (score >= options.minimumScore) usable.push({ ...setup, risk, score, contributions, cost, momentum });
  }
  const chosen = usable.sort((a, b) => b.score - a.score || a.setupId.localeCompare(b.setupId))[0];
  if (!chosen) return { ...deny(3, 'Stop, target, rapporto R/R o score tecnico insufficienti'), ratings };
  pass(3, 'Score tecnico ' + chosen.score + '/100');
  for (const item of usable) if (item !== chosen) note(item.setupId, { block: 'precedence', reason: 'Precedenza a ' + chosen.setupName });
  if (requireAccount && !account?.enabled) return deny(4, 'Attivare il capitale paper con specifiche broker');
  if (account && !account.settings?.brokers?.[snapshot.instrument]) return deny(4, 'Specifiche broker assenti');
  const peak = account?.book ? Math.max(account.book.initial, account.book.peakBalance ?? 0, account.book.balance) : null;
  const adjustment = riskAdjustment(adaptive, { abnormal: trigger.context.volatility.abnormal,
    countertrend: ['up','down'].includes(snapshot.direction) && snapshot.direction !== (chosen.direction > 0 ? 'up' : 'down'),
    drawdown: peak > 0 ? (peak - account.book.balance) / peak : 0, spreadTicks });
  if (adjustment.denied) return deny(4, adjustment.denied);
  if (account?.enabled) {
    const paper = paperAllocationSettings(account.settings, guard), spec = paper.brokers[snapshot.instrument];
    const blocked = dailyBlock(account.book.days[dayKey(at)], paper.daily);
    if (blocked) return deny(4, blocked);
    const funds = capitalStatus(account.book, spec, undefined, undefined, paper.marginLimitPercent);
    const testPosition = { ...chosen, instrument: snapshot.instrument, entry: { at, price: chosen.reference },
      stop: chosen.risk.stop, setup: { ...chosen, riskFactor: adjustment.multiplier } };
    const plan = sizeCapitalPosition(testPosition, paper, funds.free, funds.balance,
      { ...(Number.isFinite(spreadTicks) ? { spreadTicks } : {}), ...(quoteToEur > 0 ? { quoteToEur } : {}) });
    const reason = plan.reason ?? assessAllocation(account.book, plan.trade, guard, at);
    if (reason) return deny(4, reason);
  }
  pass(4, adjustment.reasons.length ? 'Riduzione del rischio: ' + adjustment.reasons.join(', ') : 'Verifica effettiva di lotto e margine al fill');
  const guardRules = adaptiveSettings(adaptive);
  chosen.maxSpreadTicks = guardRules.enabled ? guardRules.maxSpreadTicks : 0;
  chosen.riskFactor = adjustment.multiplier;
  chosen.evidence.missing = [];
  chosen.reason = chosen.setupName + ' · ' + SETUPS[chosen.setupId].trigger;
  return result('confirmed', chosen.reason, chosen);
}

export function mergeFusion(decision, fusion) {
  if (!fusion || fusion.state !== 'confirmed') return fusion ?
    { ...decision, strategies: [...(decision.strategies ?? []), ...fusion.strategies], fusion } : decision;
  const pooled = [...(decision.strategies ?? []), ...fusion.strategies];
  if (decision.state === 'confirmed' && decision.setup.direction !== fusion.setup.direction) return {
    ...decision, state: 'noTrade', setup: undefined, reason: 'Conflitto tra Institutional Fusion e le strategie precedenti',
    fusion, strategies: pooled.map(row => row.status !== 'selected' ? row :
      { ...row, status: 'excluded', block: 'conflict', reason: 'Conflitto tra direzioni confermate' })
  };
  const winner = decision.state === 'confirmed' && decision.setup.score >= fusion.setup.score ? decision : fusion;
  return { ...winner, fusion, strategies: pooled.map(row => row.status !== 'selected' || row.id === winner.setup.strategyId ? row :
    { ...row, status: 'excluded', block: 'precedence', reason: 'Precedenza al setup ' + winner.setup.name }) };
}
