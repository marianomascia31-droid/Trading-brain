import { capitalStatus } from '../capital/engine.js';
import { dayKey } from '../capital/daily.js';
import { marginAssessment, portfolioRisk } from './risk-guard.js';

export function dailyDashboard(account, guard, now, instrument, reliable) {
  if (!account) return null;
  const { book, settings } = account;
  const values = capitalStatus(book, settings.brokers[instrument], undefined, undefined, settings.marginLimitPercent);
  const key = dayKey(now), day = book.days[key];
  const realized = day?.net ?? 0;
  // Capital at the start of the accounting day excludes all realized events attributed to that day.
  const dayInitial = day?.initialBalance ?? values.balance - realized;
  return { ...values, dayInitial, realized, unrealized: values.equity - values.balance,
    target: settings.daily.target, targetProgress: settings.daily.target ? realized / settings.daily.target * 100 : null,
    lossLimit: settings.daily.lossLimit, worstRealized: Math.min(0, day?.lowest ?? 0),
    entries: day?.entries ?? 0, risk: portfolioRisk(book), margin: marginAssessment(book, guard, now, reliable),
    unverifiedMarks: Object.values(book.open).some(trade => !reliable?.(trade)),
    configured: Boolean(settings.brokers[instrument]), enabled: account.enabled };
}
