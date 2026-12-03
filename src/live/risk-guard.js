import { instrumentFor } from '../market.js';

const optionalAmount = value => Number.isFinite(value) && value >= 0;

export function riskGuardSettings(options = {}) {
  const { maxRisk = 0, marginCall = 0, stopOut = 0, maxMarkAgeMinutes = 10, groups = [],
    enforceDailyLoss = true, enforceDailyTrades = true } = options;
  if (![maxRisk, marginCall, stopOut].every(optionalAmount) || stopOut > marginCall ||
      !Number.isFinite(maxMarkAgeMinutes) || maxMarkAgeMinutes < 1 || maxMarkAgeMinutes > 120 || !Array.isArray(groups)) {
    throw new RangeError('Limiti di rischio, margin call o stop-out non validi');
  }
  const normalized = groups.map(({ name, instruments, limit }) => {
    if (typeof name !== 'string' || !name.trim() || !Array.isArray(instruments) ||
        instruments.some(id => !instrumentFor(id)) || new Set(instruments).size < 2 || !(optionalAmount(limit) && limit > 0)) {
      throw new RangeError('Un gruppo richiede nome, due strumenti e un limite positivo');
    }
    return { name: name.trim(), instruments: [...new Set(instruments)], limit };
  });
  return { maxRisk, marginCall, stopOut, maxMarkAgeMinutes, groups: normalized,
    enforceDailyLoss: Boolean(enforceDailyLoss), enforceDailyTrades: Boolean(enforceDailyTrades) };
}

export function portfolioRisk(book) {
  return Object.values(book.open).reduce((sum, trade) => sum + trade.initialRisk, 0);
}

export function marginAssessment(book, guard, now, isReliable = () => true) {
  const positions = Object.values(book.open);
  const used = positions.reduce((sum, trade) => sum + trade.margin, 0);
  const equity = book.balance + positions.reduce((sum, trade) => sum + (trade.markNet ?? 0), 0);
  const level = used ? equity / used * 100 : null;
  if (!guard?.marginCall || level === null) return { state: 'unused', level };
  const maxAge = guard.maxMarkAgeMinutes * 60_000;
  const ready = positions.every(trade => Number.isFinite(trade.markObservedAt) && trade.markObservedAt <= now &&
    now - trade.markObservedAt <= maxAge && isReliable(trade));
  if (!ready) return { state: 'unverified', level };
  if (guard.stopOut && level <= guard.stopOut) {
    const selected = positions.sort((a, b) => a.markNet - b.markNet || a.id.localeCompare(b.id))[0];
    return { state: 'stopOut', level, instrument: selected.instrument, positionId: selected.id };
  }
  return { state: level <= guard.marginCall ? 'marginCall' : 'normal', level };
}

export function assessAllocation(book, trade, guard, now, isReliable) {
  if (!guard) return null;
  const { state } = marginAssessment(book, guard, now, isReliable);
  if (state === 'unverified') return 'Margine da verificare: valutazioni confermate insufficienti';
  if (state === 'stopOut' || state === 'marginCall') return 'Livello di margine sotto la soglia configurata';
  const active = Object.values(book.open), total = portfolioRisk(book) + trade.initialRisk;
  if (guard.maxRisk && total > guard.maxRisk + 1e-8) return 'Limite di rischio complessivo raggiunto';
  for (const group of guard.groups) {
    if (!group.instruments.includes(trade.instrument)) continue;
    const exposed = active.filter(item => group.instruments.includes(item.instrument))
      .reduce((sum, item) => sum + item.initialRisk, trade.initialRisk);
    if (exposed > group.limit + 1e-8) return 'Limite di esposizione correlata · ' + group.name;
  }
  return null;
}

export function paperAllocationSettings(settings, guard) {
  if (!guard) return settings;
  return { ...settings, daily: { ...settings.daily,
    lossLimit: guard.enforceDailyLoss ? settings.daily.lossLimit : 0,
    maxTrades: guard.enforceDailyTrades ? settings.daily.maxTrades : 0 } };
}

export function queueStopOut(root, now, reliable) {
  const book = root.paperCapital?.book;
  if (!book) return null;
  const assessment = marginAssessment(book, root.riskGuard, now, reliable);
  if (assessment.state !== 'stopOut') return assessment;
  if (Object.values(root.positions).some(position => position.exitIntent?.reason === 'STOP_OUT')) return assessment;
  const position = root.positions[assessment.instrument];
  if (position?.id === assessment.positionId) {
    position.exitIntent = { reason: 'STOP_OUT', observedAt: now, reference: book.open[position.id].markPrice, score: null };
  }
  return assessment;
}
