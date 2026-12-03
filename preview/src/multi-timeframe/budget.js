import { MINUTE } from '../market.js';

const DAY = 1440 * MINUTE;
export const DEFAULT_BUDGET = { perMinute: 6, perDay: 700, reserve: 180 };
export const createBudget = () => ({ config: { ...DEFAULT_BUDGET }, requests: [], blockedUntil: 0 });

export function configureBudget(budget, options) {
  const { perMinute, perDay, reserve } = { ...budget.config, ...options };
  if (![perMinute, perDay, reserve].every(Number.isInteger) || perMinute < 1 || perMinute > 120 ||
      perDay < perMinute || perDay > 10_000 || reserve < 0 || reserve >= perDay) {
    throw new RangeError('Imposta limiti validi e una riserva inferiore al tetto giornaliero.');
  }
  budget.config = { perMinute, perDay, reserve };
}

export function budgetStatus(budget, now) {
  const day = budget.requests.filter(time => time > now - DAY).length;
  return { ...budget.config, usedDay: day, usedMinute: budget.requests.filter(time => time > now - MINUTE).length,
    blockedUntil: budget.blockedUntil };
}

export function reserveRequest(budget, now, priority = 'analysis') {
  budget.requests = budget.requests.filter(time => time > now - DAY);
  const status = budgetStatus(budget, now);
  if (now < budget.blockedUntil) return { reason: 'Quota Twelve Data in pausa', retryAt: budget.blockedUntil };
  if (status.usedMinute >= status.perMinute) return { reason: 'Budget al minuto raggiunto',
    retryAt: budget.requests.filter(time => time > now - MINUTE)[status.usedMinute - status.perMinute] + MINUTE };
  const limit = status.perDay - (priority === 'operational' ? 0 : status.reserve);
  if (status.usedDay >= limit) return { reason: priority === 'operational' ? 'Budget 24 ore esaurito' :
    'Budget analisi raggiunto · riserva operativa protetta',
    retryAt: budget.requests[status.usedDay - limit] + DAY };
  budget.requests.push(now);
  return null;
}

export function pauseBudget(budget, now, retryAfterMs = 3 * MINUTE) {
  budget.blockedUntil = Math.max(budget.blockedUntil, now + Math.max(MINUTE, retryAfterMs));
}

export function createBudgetedAdapter(adapter, getStore, now = Date.now) {
  return {
    async read(request) {
      if (request.signal.aborted) throw new Error('Richiesta annullata');
      const store = getStore();
      let denied;
      await store.update(state => {
        if (request.signal.aborted) return;
        denied = reserveRequest(state.apiBudget ??= createBudget(), now(), request.priority);
      });
      if (request.signal.aborted) throw new Error('Richiesta annullata');
      if (denied) throw Object.assign(new Error(denied.reason), { kind: 'budget', retryAt: denied.retryAt });
      try {
        return await adapter.read(request);
      } catch (error) {
        if (error.status === 429) {
          await store.update(state => pauseBudget(state.apiBudget ??= createBudget(), now(), error.retryAfterMs));
        }
        throw error;
      }
    }
  };
}
