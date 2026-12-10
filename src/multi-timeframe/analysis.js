import { FRAME_ORDER, synchronizedFrames } from './data.js';

export const VERSION = 'multi-timeframe/3.3';
export const ROLE_LABELS = {
  general: 'Contesto generale', structure: 'Direzione strutturale', operating: 'Contesto operativo',
  setup: 'Setup', trigger: 'Trigger'
};
export const PROFILES = {
  intraday: { general: 'D1', structure: 'H4', operating: 'H1', setup: 'M15', trigger: 'M5' },
  scalping: { general: null, structure: 'H1', operating: 'M15', setup: 'M5', trigger: null }
};
const isDirection = value => value === 'up' || value === 'down';
const opposite = direction => direction === 'up' ? 'down' : direction === 'down' ? 'up' : null;
const side = direction => direction === 'up' ? 'rialzista' : 'ribassista';

export function resolveRoles(profile, overrides = {}) {
  if (!Object.hasOwn(PROFILES, profile) || Object.keys(overrides).some(key => !Object.hasOwn(ROLE_LABELS, key))) {
    throw new RangeError('Profilo o ruolo multi-timeframe non valido');
  }
  const roles = { ...PROFILES[profile], ...overrides };
  const order = Object.values(roles).filter(frame => frame !== null).map(frame => FRAME_ORDER.indexOf(frame));
  if (!roles.structure || !roles.setup || order.some((value, i) => value < 0 || (i > 0 && value <= order[i - 1]))) {
    throw new RangeError('Scegli timeframe distinti in ordine decrescente, con direzione e setup obbligatori.');
  }
  return roles;
}

export function structuralDirection(context) {
  if (!context) return 'unknown';
  const external = context.structure.external.direction;
  if (external !== 'unknown') return external;
  const internal = context.structure.internal.direction;
  if (internal !== 'unknown') return internal;
  return isDirection(context.direction) ? context.direction : 'unknown';
}

function latestBreak(context, scale, timeframe, data) {
  const event = context?.structure[scale].breaks.at(-1);
  // Use one recent break as evidence, with age measured in observed bars, not calendar hours.
  const ceiling = context?.dataQuality.lastCloseAt;
  const bars = data?.lastConfirmedBars ?? [];
  if (!event || !ceiling) return null;
  if (event.confirmedAt === ceiling || bars.slice(-3).some(time => time === event.confirmedAt)) {
    return { ...event, timeframe };
  }
  return null;
}

function levelSet(frames, roles) {
  const major = frames[roles.structure]?.context;
  const external = major?.structure.external;
  const pivotLevel = (pivot, kind) => pivot ? { price: pivot.price, frame: roles.structure, kind } : null;
  const support = pivotLevel(external?.low, 'swingLow');
  const resistance = pivotLevel(external?.high, 'swingHigh');
  const candidates = [support, resistance];
  const lowerFrame = roles.trigger ?? roles.setup;
  const lower = frames[lowerFrame]?.context;
  const setup = frames[roles.setup]?.context;
  for (const [frame, context] of [[roles.setup, setup], ...(lowerFrame === roles.setup ? [] : [[lowerFrame, lower]])]) {
    const nearSupport = context?.levels.supports[0], nearResistance = context?.levels.resistances[0];
    if (nearSupport) candidates.push({ price: nearSupport.price, frame, kind: 'support', distanceATR: nearSupport.distanceATR });
    if (nearResistance) candidates.push({ price: nearResistance.price, frame, kind: 'resistance', distanceATR: nearResistance.distanceATR });
  }
  return { support, resistance, candidates: candidates.filter(Boolean) };
}

export function evaluateConfluence(frames, roles) {
  const read = role => frames[roles[role]]?.context;
  const dir = role => structuralDirection(read(role));
  const major = dir('structure'), general = dir('general'), operational = dir('operating');
  const setup = dir('setup'), trigger = dir('trigger');
  const majorContext = read('structure'), setupContext = read('setup'), triggerContext = read('trigger');
  const levels = levelSet(frames, roles);
  const primary = frames[roles.structure], latestClose = primary?.data.lastPrice;
  const recent = (role, scale) => latestBreak(read(role), scale, roles[role], frames[roles[role]]?.data);
  const majorBreak = recent('structure', 'external');
  const minorBreak = recent('trigger', 'internal') ?? recent('setup', 'internal');
  const missing = [...new Set(Object.values(roles).filter(frame =>
    frame && (!frames[frame]?.context || frames[frame].data.status !== 'ready')))];
  const conflicts = [], evidence = [];
  if (isDirection(major) && general === opposite(major)) conflicts.push('Contesto generale opposto alla struttura guida');
  if (isDirection(major) && operational === opposite(major)) conflicts.push('Struttura operativa opposta alla struttura guida');
  const majorConflict = Boolean(conflicts.length);
  const lowerOpposed = [setup, trigger].includes(opposite(major));
  if (lowerOpposed) conflicts.push('Setup o trigger in controtrend rispetto alla struttura guida');
  const momentum = (triggerContext ?? setupContext)?.momentum;
  const momentumAligned = isDirection(major) && momentum?.direction === major && momentum.weakening !== true;
  if (momentumAligned) evidence.push('DMI inferiore concorde con la struttura guida');
  if (momentum?.weakening) conflicts.push('Momentum inferiore in indebolimento');
  if (isDirection(major)) evidence.push('Struttura guida ' + side(major) + ' su ' + roles.structure);
  if (majorBreak) evidence.push(majorBreak.type + ' esterno recente su ' + majorBreak.timeframe);
  if (minorBreak) evidence.push(minorBreak.type + ' interno recente su ' + minorBreak.timeframe);
  const obstacle = (triggerContext ?? setupContext)?.levels[major === 'up' ? 'resistances' : 'supports'][0];
  const obstructed = isDirection(major) && obstacle?.distanceATR != null && obstacle.distanceATR <= 0.35;
  if (obstructed) conflicts.push('Livello contrario entro 0,35 ATR sul timeframe inferiore');

  const defense = major === 'up' ? levels.support : major === 'down' ? levels.resistance : null;
  const intact = isDirection(major) && defense && latestClose != null &&
    (major === 'up' ? latestClose >= defense.price : latestClose <= defense.price) && !majorContext?.structure.external[major === 'up' ? 'low' : 'high']?.broken;
  const pullback = Boolean(lowerOpposed && intact && !majorConflict);
  const reversal = majorBreak?.type === 'CHoCH' ||
    Boolean(defense && latestClose != null && (major === 'up' ? latestClose < defense.price : latestClose > defense.price) &&
      minorBreak?.direction === opposite(major));
  const breakout = [setupContext, triggerContext].filter(Boolean).flatMap(context =>
    context.patterns.filter(item => item.type === 'breakout').map(item => ({ ...item, frame: context.timeframe })))
    .find(item => !isDirection(major) || item.direction === major) ?? null;
  const compression = [setupContext, read('operating')].some(context => context?.volatility.compression === true);
  const expansion = [read('operating'), setupContext].some(context => context?.volatility.expansion === true);
  if (compression) evidence.push('Compressione osservata sul contesto operativo o sul setup');
  if (expansion) evidence.push('Espansione della volatilità osservata');
  const aligned = isDirection(major) && [setup, trigger].includes(major) && !lowerOpposed && !majorConflict;
  const directional = majorConflict ? 'conflict' : aligned ? 'aligned' : isDirection(major) ? 'mixed' : 'neutral';
  return { direction: major, directional, contextQuality: missing.length ? 'incomplete' : majorConflict ? 'mixed' : 'usable',
    setupQuality: missing.length ? 'unavailable' : aligned && momentumAligned && !obstructed ? 'supported' :
      pullback || breakout || aligned ? 'mixed' : 'weak',
    evidence, conflicts, missing, majorConflict, lowerOpposed, pullback, reversal: Boolean(reversal), reversalBreak: majorBreak, breakout, compression,
    range: major === 'range' || major === 'unknown' && operational === 'range',
    defense, levels: levels.candidates };
}

const condition = (type, text, frame = null, level = null) => ({ type, text, frame, level });

export function classifyScenario(confluence, roles) {
  const c = confluence, setup = roles.trigger ?? roles.setup;
  const closeWith = (direction, frame, level, text) => condition(direction === 'up' ? 'closeAbove' : 'closeBelow', text, frame, level);
  const invalidation = c.defense ? closeWith(opposite(c.direction), c.defense.frame, c.defense.price,
    'Chiusura oltre il livello che difende la struttura guida') : condition('structureChange', 'Nuova rottura strutturale contraria');
  let scenario = 'insufficient', reasons = [], confirmation = [], invalidate = [];
  if (c.missing.length) {
    reasons = ['Timeframe richiesti senza dati pronti: ' + c.missing.join(', ')];
    confirmation = [condition('dataReady', 'Attendere candele confermate, complete e aggiornate per i ruoli richiesti')];
    invalidate = [condition('dataDegraded', 'Lacuna, ritardo o indisponibilità persistente dei dati')];
  } else if (c.reversal) {
    scenario = 'possibleReversal';
    reasons = ['Cambio di carattere esterno o rottura della difesa con conferma inferiore'];
    confirmation = [condition('retestAndStructure', 'Attendere retest e nuovi pivot concordi con il cambio di struttura', roles.structure)];
    invalidate = [condition('reclaim', 'Recupero del livello di rottura o annullamento della nuova struttura',
      roles.structure, c.reversalBreak?.price ?? c.defense?.price ?? null)];
  } else if (c.majorConflict || c.lowerOpposed && !c.pullback) {
    scenario = 'conflict';
    reasons = c.conflicts;
    confirmation = [condition('directionResolved', 'Attendere che contesto generale, struttura guida e struttura operativa tornino compatibili')];
    invalidate = [condition('alignment', 'Risoluzione del disaccordo tra i ruoli strutturali')];
  } else if (c.pullback) {
    scenario = c.direction === 'up' ? 'bullishPullback' : 'bearishPullback';
    reasons = ['Contromovimento inferiore con difesa strutturale ancora intatta'];
    confirmation = [condition('lowerReclaim', 'Attendere recupero o nuova rottura del timeframe inferiore nella direzione guida', setup)];
    invalidate = [invalidation];
  } else if (c.breakout) {
    scenario = 'breakout';
    reasons = ['Close oltre un estremo precedente sul ' + c.breakout.frame];
    confirmation = [condition('hold', 'Tenuta del livello al retest o ulteriore chiusura dalla parte della rottura',
      c.breakout.frame, c.breakout.reference)];
    const mirror = opposite(c.breakout.direction);
    invalidate = [closeWith(mirror, c.breakout.frame, c.breakout.reference, 'Chiusura di rientro oltre il livello rotto')];
  } else if (c.compression) {
    scenario = 'compression';
    reasons = ['ATR normalizzato contratto rispetto allo storico'];
    confirmation = [condition('volatilityAndClose', 'Attendere espansione con chiusura fuori dal range', roles.setup)];
    invalidate = [condition('compressionEnds', 'Volatilità fuori dai criteri di compressione o rottura del range')];
  } else if (c.directional === 'aligned') {
    scenario = c.direction === 'up' ? 'bullishContinuation' : 'bearishContinuation';
    reasons = ['Setup o trigger concorde con la struttura guida'];
    const level = c.levels.find(item => item.frame === setup && item.kind === (c.direction === 'up' ? 'resistance' : 'support'));
    confirmation = [level ? closeWith(c.direction, setup, level.price, 'Attendere chiusura oltre il prossimo livello nella direzione guida') :
      condition('trendBreak', 'Attendere chiusura oltre il prossimo livello nella direzione guida', setup)];
    invalidate = [invalidation];
  } else if (c.range) {
    scenario = 'range';
    reasons = ['Struttura laterale sul ruolo guida o operativo'];
    confirmation = [condition('rangeHolds', 'Attendere tenuta dei bordi del range', roles.structure)];
    invalidate = [condition('rangeBreak', 'Chiusura e tenuta oltre un bordo del range', roles.structure)];
  } else {
    reasons = ['Le condizioni disponibili non definiscono uno scenario coerente'];
    confirmation = [condition('structureReady', 'Attendere pivot e allineamento sufficienti per classificare lo scenario')];
    invalidate = [condition('newContext', 'Nuova struttura confermata sui timeframe richiesti')];
  }
  const levels = [...c.levels];
  if (scenario === 'possibleReversal' && c.reversalBreak) {
    levels.unshift({ kind: 'changeOfCharacter', price: c.reversalBreak.price, frame: c.reversalBreak.timeframe });
  }
  if (scenario === 'breakout') levels.unshift({ kind: 'breakout', price: c.breakout.reference, frame: c.breakout.frame });
  return { type: scenario, reasons, confirmation, invalidation: invalidate, levels };
}

export function analyzeFrames(instrument, asOf, frames, { profile = 'intraday', roles: overrides } = {}) {
  if (!Number.isFinite(asOf) || Object.values(frames).some(({ context, data }) =>
    [context?.asOf, data?.lastCloseAt, data?.lastObservationAt].some(time => time != null && time > asOf))) {
    throw new RangeError('Uno dei timeframe contiene informazioni future rispetto allo snapshot');
  }
  const roles = resolveRoles(profile, overrides);
  const confluence = evaluateConfluence(frames, roles);
  const scenario = classifyScenario(confluence, roles);
  return { version: VERSION, instrument, observedAt: asOf, profile, roles, frames, direction: confluence.direction,
    scenario, confluence, conflicts: confluence.conflicts, levels: scenario.levels,
    dataQuality: Object.fromEntries(FRAME_ORDER.map(frame => [frame, frames[frame]?.data ?? null])),
    reasons: [...new Set([...scenario.reasons, ...confluence.evidence])], invalidation: scenario.invalidation };
}

export function multiTimeframeContext(state, asOf, options, sharedMetrics) {
  return analyzeFrames(state.instrument.id, asOf, synchronizedFrames(state, asOf, sharedMetrics), options);
}
