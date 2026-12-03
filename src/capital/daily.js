const localDay = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit'
});
export const DAILY_TARGETS = [30, 50, 70, 100];
export const dayKey = at => localDay.format(at);

export function dailyRules(options = {}) {
  const { target = 0, lossLimit = 0, maxTrades = 0, stopAtTarget = false } = options;
  if (![target, lossLimit, maxTrades].every(value => Number.isFinite(value) && value >= 0) ||
      !Number.isSafeInteger(maxTrades)) throw new RangeError('Limiti giornalieri non validi');
  return { target, lossLimit, maxTrades, stopAtTarget: Boolean(stopAtTarget) };
}

export function observeDay(book, at) {
  const key = dayKey(at);
  return book.days[key] ??= { day: key, entries: 0, exits: 0, net: 0, highest: 0, lowest: 0 };
}

export function recordDailyClose(day, net) {
  day.exits++;
  day.net += net;
  day.highest = Math.max(day.highest, day.net);
  day.lowest = Math.min(day.lowest, day.net);
}

export function dailyBlock(day, rules) {
  if (!day) return null;
  if (rules.lossLimit > 0 && day.lowest <= -rules.lossLimit) return 'Limite di perdita giornaliera raggiunto';
  if (rules.target > 0 && rules.stopAtTarget && day.highest >= rules.target) return 'Obiettivo giornaliero raggiunto';
  if (rules.maxTrades > 0 && day.entries >= rules.maxTrades) return 'Numero massimo di operazioni giornaliere raggiunto';
  return null;
}

export function dailySummary(book, rules) {
  const days = Object.values(book.days).sort((a, b) => a.day.localeCompare(b.day)).map(day => ({
    ...day, targetHit: rules.target > 0 && day.highest >= rules.target,
    lossHit: rules.lossLimit > 0 && day.lowest <= -rules.lossLimit
  }));
  const count = days.length;
  const targetCount = days.filter(day => day.targetHit).length, lossCount = days.filter(day => day.lossHit).length;
  return { days, count, targetCount, lossCount, targetRate: count && rules.target ? targetCount / count : null,
    lossRate: count && rules.lossLimit ? lossCount / count : null,
    distribution: { negative: days.filter(day => day.net < 0).length,
      flat: days.filter(day => day.net === 0).length, positive: days.filter(day => day.net > 0).length },
    average: count ? days.reduce((sum, day) => sum + day.net, 0) / count : null };
}
