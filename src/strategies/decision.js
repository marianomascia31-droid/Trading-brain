import { isPriceStudy, studyDecision } from '../price-action/modules.js';
import { riskSettings, assessStructuralRisk } from './risk.js';
import { strategies } from './registry.js';

export const DECISION_VERSION = 'strategy-decision/3.4.0';
const priority = ['compression-breakout', 'reversal', 'pullback', 'breakout', 'trend', 'range'];
const sign = value => value === 'up' ? 1 : value === 'down' ? -1 : 0;

export function evaluateDecision(snapshot, { at, settings: config, position, previous, enabledStrategies } = {}) {
  const settings = riskSettings(config);
  const trace = [];
  const report = (strategy, status, reason, score = null, compatible = false, details = {}) =>
    trace.push({ id: strategy.id, name: strategy.name, status, reason, score, compatible, ...details });
  const result = decision => ({ ...decision, threshold: settings.minimumScore, strategies: trace, version: DECISION_VERSION });
  const noTrade = (reason, block = 'data') => {
    if (!trace.length) for (const strategy of strategies) report(strategy, 'excluded',
      enabledStrategies && !enabledStrategies.includes(strategy.id) ? 'Disattivata nelle impostazioni' : reason, null, false,
      { block: enabledStrategies && !enabledStrategies.includes(strategy.id) ? 'disabled' : block });
    return result({ state: 'noTrade', reason });
  };
  if (position) return { ...noTrade('Una posizione virtuale per strumento'), state: position.entry ? 'open' : 'pending',
    setup: position.setup ?? null };
  if (enabledStrategies?.length && enabledStrategies.every(isPriceStudy)) return noTrade(studyDecision(enabledStrategies[0]).reason);
  if (!snapshot || !Number.isFinite(at) || !Number.isFinite(snapshot.observedAt) || snapshot.observedAt > at) {
    return noTrade('Snapshot multi-timeframe non disponibile all’ora della decisione');
  }
  if (snapshot.confluence.missing.length) return noTrade('Dati confermati insufficienti: ' +
    snapshot.confluence.missing.map(frame => {
      const row = snapshot.frames[frame]?.data;
      return frame + (row ? ' (' + row.availableBars + '/' + row.requiredBars + ', ' + row.message + ')' : '');
    }).join(', '));
  const frame = snapshot.roles.trigger ?? snapshot.roles.setup;
  const { context: trigger, data } = snapshot.frames[frame] ?? {};
  const guide = snapshot.frames[snapshot.roles.structure]?.context;
  const available = Object.values(snapshot.roles).filter(Boolean).every(role => {
    const row = snapshot.frames[role];
    return row?.data.status === 'ready' && row.context && row.context.asOf <= at &&
      Number.isFinite(row.data.lastCloseAt) && row.data.lastCloseAt <= at &&
      (row.data.lastObservationAt == null || row.data.lastObservationAt <= at);
  });
  if (!available || !trigger || !guide) return noTrade('Trigger o struttura non disponibili all’ora della decisione');
  if (snapshot.confluence.majorConflict) return noTrade('Conflitto tra i timeframe strutturali', 'conflict');
  const reference = data.lastPrice, atr = trigger.volatility.atr;
  if (!(reference > 0 && Number.isFinite(reference) && atr > 0 && Number.isFinite(atr))) return noTrade('Prezzo confermato o ATR non utilizzabile');

  const { setup: past } = previous ?? {};
  if (previous?.state === 'forming' && past?.frame === frame && past.candleCloseAt < data.lastCloseAt &&
      Number.isFinite(past.anchor) && past.direction * (reference - past.anchor) < 0) {
    return { ...noTrade('Setup invalidato dal close oltre il livello di difesa', 'invalidated'), state: 'invalidated', setup: past };
  }
  const visible = event => Number.isFinite(event.confirmedAt) && event.confirmedAt <= data.lastCloseAt &&
    (event.observedAt == null || event.observedAt <= at);
  const latestBreak = (type, direction) => trigger.structure.internal.breaks.some(event =>
    visible(event) && event.confirmedAt === data.lastCloseAt && event.type === type && sign(event.direction) === direction);
  const patterns = (type, direction, current = true) => (current ? trigger.patterns : trigger.patternHistory).find(event =>
    visible(event) && event.type === type && (!direction || sign(event.direction) === direction) &&
    (current ? event.confirmedAt === data.lastCloseAt : event.confirmedAt < data.lastCloseAt &&
      (data.lastConfirmedBars ?? []).includes(event.confirmedAt)));
  const targetLevels = [...snapshot.levels.map(level => level.price), trigger.structure.external.high?.price,
    trigger.structure.external.low?.price, ...trigger.levels.supports.map(level => level.price),
    ...trigger.levels.resistances.map(level => level.price)];
  const regimes = [guide.regime, trigger.regime];
  const input = { snapshot, side: sign(snapshot.direction), trigger, guide, reference, atr, latestBreak, patterns };
  const forming = [], confirmed = [];
  for (const strategy of strategies) {
    if (enabledStrategies && !enabledStrategies.includes(strategy.id)) {
      report(strategy, 'excluded', 'Disattivata nelle impostazioni', null, false, { block: 'disabled' });
      continue;
    }
    const idea = strategy.assess(input);
    const evidence = idea.satisfied ?? [idea.reason];
    const patternsSeen = idea.trigger ? strategy.trigger : undefined;
    if (!strategy.regimes.some(regime => regimes.includes(regime))) {
      report(strategy, 'excluded', 'Regime guida/trigger incompatibile: ' + regimes.join(' / '), null, false,
        { block: 'regime', satisfied: evidence, pattern: patternsSeen, trigger: Boolean(idea.trigger) });
      continue;
    }
    if (idea.excluded) {
      report(strategy, 'excluded', idea.excluded, null, true, { block: 'conditions', satisfied: ['Dati confermati e regime compatibile', ...evidence], missing: [idea.excluded] });
      continue;
    }
    const pivot = trigger.structure.internal[idea.direction > 0 ? 'high' : 'low'];
    const boundary = idea.direction > 0 ? trigger.levels.previousHigh : trigger.levels.previousLow;
    const level = ['breakout', 'compression-breakout'].includes(strategy.id) ? boundary :
      strategy.id === 'range' ? idea.anchor : pivot?.broken ? null : pivot?.price;
    const setup = { strategyId: strategy.id, name: strategy.name, strategyVersion: strategy.version,
      decisionVersion: DECISION_VERSION, frame, direction: idea.direction, reference, anchor: idea.anchor ?? null,
      candleCloseAt: data.lastCloseAt, observedAt: at, profile: snapshot.profile, roles: { ...snapshot.roles },
      reason: idea.reason, trigger: strategy.trigger, invalidation: strategy.invalidation,
      evidence: { satisfied: ['Dati confermati e regime compatibile', idea.reason],
        missing: Number.isFinite(idea.anchor) ? [] : ['Livello di difesa da definire'], level: Number.isFinite(level) ? level : null } };
    if (!idea.trigger) {
      report(strategy, 'forming', strategy.trigger, null, true, { block: 'trigger', satisfied: setup.evidence.satisfied, missing: [strategy.trigger] });
      setup.evidence.missing.push(strategy.trigger);
      forming.push({ ...setup, waiting: strategy.trigger });
      continue;
    }
    setup.evidence.satisfied.push('Trigger osservato sulla candela confermata');
    const { risk, reason: riskReason } = assessStructuralRisk({ ...idea, reference, atr, targets: idea.targets ?? targetLevels, settings });
    // Mandatory information earns the base once. Optional families contribute only on the trigger frame.
    const momentum = sign(trigger.momentum.direction) === idea.direction && !trigger.momentum.weakening;
    const volatility = strategy.id !== 'compression-breakout' && !trigger.volatility.abnormal &&
      (strategy.id === 'range' ? !trigger.volatility.expansion : Boolean(trigger.volatility.expansion));
    const contributions = [{ label: 'Condizioni obbligatorie e trigger', points: 70, weight: 70 },
      { label: 'Momentum', points: momentum ? 15 : 0, weight: 15 },
      { label: 'Volatilità', points: volatility ? 15 : 0, weight: 15 }];
    const score = contributions.reduce((sum, item) => sum + item.points, 0);
    if (!risk || score < settings.minimumScore) {
      const waiting = risk ? 'Score tecnico sotto la soglia sperimentale (' + settings.minimumScore + ')' :
        riskReason;
      report(strategy, 'excluded', waiting, score, true, { block: !risk ? 'rr' : 'score', pattern: patternsSeen, trigger: true,
        satisfied: setup.evidence.satisfied, missing: [waiting], contributions, scoreBelow: score < settings.minimumScore });
      setup.evidence.missing.push(waiting);
      forming.push({ ...setup, waiting, score });
      continue;
    }
    setup.regime = guide.regime;
    report(strategy, 'confirmed', setup.reason, score, true, { pattern: patternsSeen, trigger: true, eligible: true,
      satisfied: setup.evidence.satisfied, contributions });
    confirmed.push({ ...setup, risk, score, contributions, atr });
  }
  if (new Set(confirmed.map(item => item.direction)).size > 1) {
    for (const row of trace.filter(row => row.status === 'confirmed')) {
      Object.assign(row, { status: 'excluded', block: 'conflict', reason: 'Conflitto tra direzioni confermate' });
    }
    return noTrade('Strategie confermate in direzioni opposte');
  }
  const order = (a, b) => b.score - a.score || priority.indexOf(a.strategyId) - priority.indexOf(b.strategyId);
  const winner = confirmed.sort(order)[0];
  if (winner) {
    for (const row of trace.filter(row => row.status === 'confirmed')) {
      if (row.id === winner.strategyId) row.status = 'selected';
      else Object.assign(row, { status: 'excluded', block: 'precedence', reason: 'Precedenza al setup ' + winner.name });
    }
    return result({ state: 'confirmed', setup: winner, reason: winner.reason, candidates: forming });
  }
  const emerging = forming.sort((a, b) => priority.indexOf(a.strategyId) - priority.indexOf(b.strategyId))[0];
  return emerging ? result({ state: 'forming', setup: emerging, reason: emerging.waiting, candidates: forming }) :
    noTrade('Nessuna strategia compatibile ha un setup sufficiente');
}
