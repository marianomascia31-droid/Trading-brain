import { atr, ema, rsi } from '../indicators.js';
import { frames, instrumentFor, tradingSession } from '../market.js';
import { marketContext } from '../intelligence/context.js';
import { dataStatus } from '../multi-timeframe/data.js';
import { WARMUP } from '../strategy.js';
import { profitSettings } from '../institutional/profit.js';

export const SCHEMA = 'trading-brain.strategy/1';
const decimal = (n, low, high) => typeof n === 'number' && Number.isFinite(n) && n >= low && n <= high;
const comparisons = { gt: (a, b) => a > b, gte: (a, b) => a >= b, lt: (a, b) => a < b, lte: (a, b) => a <= b, eq: (a, b) => a === b };
const arithmetic = { add: (a, b) => a + b, sub: (a, b) => a - b, mul: (a, b) => a * b, div: (a, b) => b === 0 ? NaN : a / b };
const fields = ['open','high','low','close','ema','sma','rsi','atr','natr','roc','stdev',
  'adx','dmiPlus','dmiMinus','previousHigh','previousLow','support','resistance'];
const fieldLength = { ema: n => n * 3, rsi: n => n + 1, roc: n => n + 1, atr: n => n + 1, natr: n => n + 1 };
const periods = new Set(['ema','sma','rsi','atr','natr','roc','stdev','previousHigh','previousLow']);
const conditionValues = {
  regime: ['up','down','range','compression','expansion','unknown'],
  structure: ['up','down','range','unknown'],
  session: ['asia','london','newYork','market']
};
const invalid = message => { throw new RangeError(message); };
const keys = (value, allowed) => {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).some(key => !allowed.includes(key))) {
    invalid('Campi non ammessi nello schema della strategia');
  }
};
export const frameId = frame => Object.hasOwn(frames, frame);

export function validateStrategy(value) {
  keys(value, ['schema','id','version','name','frame','entry','exit','risk']);
  const { schema, id, version, name, frame } = value;
  if (schema !== SCHEMA || typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(id) ||
      !Number.isSafeInteger(version) || version < 1 || typeof name !== 'string' || !name.trim() || name.length > 65 || !frameId(frame)) {
    invalid('Identificativo, versione, nome o timeframe non validi');
  }
  let nodes = 0;
  const requirements = { [frame]: 44 };
  function need(interval, n) {
    if (!frameId(interval)) invalid('Timeframe di conferma non supportato');
    requirements[interval] = Math.max(requirements[interval] ?? 0, n, 44);
  }
  function expression(item, kind, depth = 0) {
    if (++nodes > 256 || depth > 12) invalid('Strategia troppo complessa');
    if (kind === 'number' && decimal(item, -1e12, 1e12)) return item;
    if (kind === 'boolean' && typeof item === 'boolean') return item;
    keys(item, ['op','args','field','period','frame','is','scale']);
    const { op } = item, nested = (child, type) => expression(child, type, depth + 1);
    const interval = item.frame ?? frame;
    if (op === 'field' && kind === 'number') {
      keys(item, ['op','field','period','frame']);
      const period = item.period ?? 14;
      if (!fields.includes(item.field) || !Number.isInteger(period) || !decimal(period, 2, 128) ||
          item.period != null && !periods.has(item.field)) invalid('Indicatore o periodo non valido');
      need(interval, periods.has(item.field) ? (fieldLength[item.field]?.(period) ?? period + 1) : 1);
      return { op, field: item.field, frame: interval, ...(periods.has(item.field) ? { period } : {}) };
    }
    if (kind === 'boolean' && Object.hasOwn(conditionValues, op)) {
      keys(item, ['op','is','frame','scale']);
      if (!conditionValues[op].includes(item.is) || item.scale != null && (op !== 'structure' || !['internal','external'].includes(item.scale))) {
        invalid('Condizione di mercato non valida');
      }
      need(interval, 44);
      return { op, is: item.is, frame: interval, ...(op === 'structure' ? { scale: item.scale ?? 'internal' } : {}) };
    }
    keys(item, ['op','args']);
    if (!Array.isArray(item.args)) invalid('Argomenti mancanti');
    const logic = ['and','or','not'].includes(op);
    if (kind === 'number' ? !Object.hasOwn(arithmetic, op) : !logic && !Object.hasOwn(comparisons, op)) invalid('Operatore non ammesso: ' + String(op));
    const minimum = op === 'not' ? 1 : 2;
    const maximum = op === 'not' ? 1 : logic ? 12 : 2;
    if (item.args.length < minimum || item.args.length > maximum) invalid('Numero di argomenti non valido');
    return { op, args: item.args.map(child => nested(child, logic ? 'boolean' : 'number')) };
  }
  keys(value.entry, ['buy','sell']);
  keys(value.exit, ['buy','sell']);
  const entry = { buy: expression(value.entry.buy, 'boolean'), sell: expression(value.entry.sell, 'boolean') };
  const exit = { buy: expression(value.exit.buy ?? false, 'boolean'), sell: expression(value.exit.sell ?? false, 'boolean') };
  const risk = value.risk;
  keys(risk, ['stopAtr','targetR','minimumRR','riskFactor','validSeconds','trailingATR','breakEvenR','targets','fractions']);
  const { stopAtr, targetR, minimumRR = 1, riskFactor = 1, validSeconds = 120, trailingATR = 0, breakEvenR = 0,
    targets, fractions } = risk;
  if (!decimal(stopAtr, .1, 10) || !decimal(targetR, .5, 15) || !decimal(minimumRR, .25, targetR) ||
      !decimal(riskFactor, .01, 1) || !Number.isInteger(validSeconds) || !decimal(validSeconds, 15, 300) ||
      !decimal(trailingATR, 0, 10) || !decimal(breakEvenR, 0, 15) || (targets == null) !== (fractions == null)) invalid('Parametri di rischio non validi');
  if (targets) profitSettings({ enabled: true, targets, fractions });
  return { definition: { schema, id, version, name: name.trim(), frame, entry, exit, risk: {
    stopAtr, targetR, minimumRR, riskFactor, validSeconds, trailingATR, breakEvenR, ...(targets ? { targets: [...targets], fractions: [...fractions] } : {})
  } }, requirements };
}

export function parseStrategy(text) {
  if (typeof text !== 'string' || text.length > 65_536) invalid('Strategia oltre il limite di 64 KiB');
  return validateStrategy(JSON.parse(text));
}

export function saveStrategy(root, compiled, mode = 'import', id) {
  const definition = { ...compiled.definition };
  const terminal = root.terminal ??= {};
  const library = terminal.library ??= {};
  if (mode === 'duplicate') { definition.id = id; definition.version = 1; }
  const versions = Object.hasOwn(library, definition.id) ? library[definition.id] : [];
  if (mode === 'edit') definition.version = (versions.at(-1)?.definition.version ?? 0) + 1;
  if (versions.some(item => item.definition.version === definition.version)) invalid('Versione già presente. Salva una nuova revisione o duplica la strategia.');
  if (Object.values(library).flat().length >= 150) invalid('Archivio strategie al limite di 150 versioni.');
  const saved = validateStrategy(definition);
  library[definition.id] = [...versions, saved].sort((a, b) => a.definition.version - b.definition.version);
  return definition.id + '@' + definition.version;
}
export function lookup(root, key) {
  const [id, version] = String(key).split('@');
  const library = root.terminal?.library;
  return library && Object.hasOwn(library, id) ? library[id].find(item => String(item.definition.version) === version) : undefined;
}

export const BUILT_IN = 'catalogue';
export function assignStrategy(root, { key, instrument, frame }, at) {
  const builtIn = key === BUILT_IN;
  if (!(builtIn ? frameId(frame) : lookup(root, key)) || !instrumentFor(instrument) || !Number.isFinite(at)) {
    invalid('Strategia, timeframe o strumento non disponibile');
  }
  const terminal = root.terminal ??= {};
  const assignments = terminal.assignments ??= [];
  const existing = assignments.filter(row => row.instrument === instrument);
  if (existing.some(row => (row.key === BUILT_IN) !== builtIn)) {
    invalid('Per lo stesso mercato scegli il catalogo oppure le strategie personalizzate.');
  }
  if (existing.some(row => row.key === key)) return;
  if (assignments.length >= 30) invalid('Troppe assegnazioni per il monitoraggio locale');
  assignments.push({ key, instrument, at, ...(builtIn ? { frame } : {}) });
}

export function catalogueProfile(assignment, trigger, roles) {
  const frame = trigger ?? assignment.frame;
  const requirements = Object.fromEntries([...new Set([frame, ...Object.values(roles ?? {}).filter(Boolean)])].map(name => [name,name === frame ? WARMUP : 44]));
  return { definition: { frame }, requirements };
}

export function terminalTasks(root, selected, cursor = 0, catalogue) {
  const assignments = root.terminal?.assignments ?? [];
  const symbols = [...new Set(assignments.map(row => row.instrument).filter(symbol => symbol !== selected))];
  const rotating = symbols.length ? symbols[cursor % symbols.length] : null;
  const rows = new Map();
  function add(instrument, compiled, exitsOnly = false) {
    if (!compiled) return;
    const { definition, requirements } = compiled;
    for (const [frame, minBars] of Object.entries(requirements).sort(([a],[b]) => Number(a === definition.frame) - Number(b === definition.frame))) {
      const key = instrument + '|' + frame;
      const previous = rows.get(key);
      const process = frame === definition.frame;
      rows.set(key, { instrument, frame, minBars: Math.max(previous?.minBars ?? 0, minBars),
        process: process || Boolean(previous?.process), priority: exitsOnly ? 'operational' : previous?.priority ?? 'analysis' });
    }
  }
  for (const position of Object.values(root.positions)) if (position.setup?.executionMode === 'quote') {
    add(position.instrument, position.setup.custom ?? position.setup.catalogue, true);
  }
  if (root.terminal?.active && !root.monitoring?.paused) for (const row of assignments) {
    if (row.instrument === selected || row.instrument === rotating) {
      add(row.instrument, row.key === BUILT_IN ? catalogue?.(row) : lookup(root, row.key));
    }
  }
  return { rows: [...rows.values()], next: symbols.length ? (cursor + 1) % symbols.length : 0 };
}

export function availableInputs(archive, requirements, now, trigger, candleEnd) {
  const inputs = {};
  if (!archive || now < archive.asOf || !tradingSession(archive.instrument, now)) return inputs;
  for (const [frame, count] of Object.entries(requirements)) {
    const series = archive.series[frame], technical = series?.intelligence, bars = technical?.history;
    if (archive.instrument.brokerSource && (!archive.instrument.brokerCalendar ||
        series?.brokerCalendarStamp !== JSON.stringify(archive.instrument.brokerCalendar))) continue;
    if (!bars || bars.length < count || dataStatus(archive, frame, now).status !== 'ready' ||
        technical.observedAt > now || bars.at(-1).end > candleEnd ||
        frame === trigger && bars.at(-1).end !== candleEnd) continue;
    let context;
    inputs[frame] = { bars, context: () => context ??= marketContext(technical, { asOf: now }), marketOpen: true };
  }
  return inputs;
}

function readField(barset, field, period) {
  const { bars } = barset, last = bars.at(-1);
  const component = { open:'o', high:'h', low:'l', close:'c' }[field];
  if (component) return last[component];
  if (['adx','dmiPlus','dmiMinus','support','resistance'].includes(field)) {
    const context = barset.context();
    const momentum = context.momentum;
    return { adx: momentum.adx, dmiPlus: momentum.plusDI, dmiMinus: momentum.minusDI,
      support: context.levels.supports[0]?.price, resistance: context.levels.resistances[0]?.price }[field];
  }
  if (field === 'previousHigh' || field === 'previousLow') {
    const slice = bars.slice(-period - 1, -1);
    return field === 'previousHigh' ? Math.max(...slice.map(bar => bar.h)) : Math.min(...slice.map(bar => bar.l));
  }
  if (field === 'atr' || field === 'natr') {
    const value = atr(bars, period).at(-1);
    return field === 'atr' ? value : value == null ? null : value / last.c * 100;
  }
  const prices = bars.map(bar => bar.c);
  if (field === 'ema') return ema(prices, period).at(-1);
  if (field === 'rsi') return rsi(prices, period).at(-1);
  if (field === 'roc') return (last.c / prices.at(-period - 1) - 1) * 100;
  const recent = prices.slice(-period), average = recent.reduce((a,b) => a+b, 0) / period;
  return field === 'sma' ? average : Math.sqrt(recent.reduce((sum, item) => sum + (item-average)**2, 0) / period);
}

export function ruleValue(rule, inputs) {
  if (typeof rule === 'boolean' || typeof rule === 'number') return rule;
  const { op } = rule;
  if (rule.frame) {
    const data = Object.hasOwn(inputs, rule.frame) ? inputs[rule.frame] : null;
    if (!data) return null;
    if (op === 'field') {
      const value = readField(data, rule.field, rule.period);
      return Number.isFinite(value) ? value : null;
    }
    if (op === 'session') {
      if (!data.marketOpen) return false;
      return rule.is === 'market' || (data.context().session.named.find(item => item.id === rule.is)?.active ?? false);
    }
    const model = data.context();
    const value = op === 'regime' ? model.regime : model.structure?.[rule.scale]?.direction;
    return value == null ? null : value === rule.is;
  }
  const args = rule.args.map(item => ruleValue(item, inputs));
  if (args.some(value => value === null)) return null;
  if (op === 'and') return args.every(Boolean);
  if (op === 'or') return args.some(Boolean);
  if (op === 'not') return !args[0];
  const result = (arithmetic[op] ?? comparisons[op])(...args);
  return typeof result === 'boolean' || Number.isFinite(result) ? result : null;
}

export function decideCustom(candidates, archive, bar, at, frame) {
  const plans = [], strategies = [];
  for (const candidate of candidates) {
    const { definition, requirements } = candidate;
    const scope = availableInputs(archive, requirements, at, frame, bar.end);
    const missing = Object.keys(requirements).filter(name => !scope[name]);
    const buy = missing.length ? null : ruleValue(definition.entry.buy, scope);
    const sell = missing.length ? null : ruleValue(definition.entry.sell, scope);
    const volatility = scope[frame] && atr(scope[frame].bars).at(-1);
    const direction = buy === sell || buy === null || sell === null ? 0 : buy ? 1 : -1;
    const { risk } = definition;
    const stop = bar.c - direction * risk.stopAtr * volatility;
    const target = bar.c + direction * risk.stopAtr * risk.targetR * volatility;
    const valid = direction && volatility > 0 && stop > 0 && target > 0;
    const reason = missing.length ? 'Storico non pronto · ' + missing.join(', ') : buy === null || sell === null ?
      'Condizioni o formule prive di dati' : buy && sell ? 'Conflitto BUY e SELL nella strategia' : !valid ?
        direction ? 'Livelli di rischio non validi' : 'Condizioni di ingresso assenti' : direction > 0 ? 'Regole BUY soddisfatte' : 'Regole SELL soddisfatte';
    const strategyId = 'custom:' + definition.id + '@' + definition.version;
    strategies.push({ id: strategyId, name: definition.name, score: null, reason });
    if (valid) plans.push({ custom: candidate, executionMode: 'quote', strategyId, strategyVersion: strategyId,
      name: definition.name, direction, frame, reference: bar.c, atr: volatility, observedAt: at, candleCloseAt: bar.end,
      score: null, contributions: [], reason, expiresAt: at + risk.validSeconds * 1000, riskFactor: risk.riskFactor,
      risk: { stop, target, rr: risk.targetR, minimumRR: risk.minimumRR, anchor: stop },
      targets: risk.targets?.map(fraction => bar.c + (target - bar.c) * fraction),
      invalidation: 'Stop, target, scadenza o regola di uscita dichiarata' });
  }
  const conflict = new Set(plans.map(plan => plan.direction)).size > 1;
  const setup = conflict ? null : plans[0] ?? null;
  return { state: setup ? 'confirmed' : 'noTrade', observedAt: at, candleCloseAt: bar.end, setup,
    reason: conflict ? 'Strategie assegnate in direzioni opposte' : setup?.reason ?? strategies.map(row => row.name + ' · ' + row.reason).join(' / '),
    strategies };
}

export function customCandidates(root, symbol, frame, candleEnd) {
  return (root.terminal?.assignments ?? [])
    .filter(row => row.instrument === symbol && row.at < candleEnd)
    .map(row => lookup(root, row.key))
    .filter(item => item?.definition.frame === frame);
}
