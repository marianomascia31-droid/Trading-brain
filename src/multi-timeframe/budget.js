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

const recent = (budget, now) => budget.requests.filter(time => Number.isFinite(time) && time <= now && time > now - DAY).sort((a, b) => a - b);

export function budgetStatus(budget, now) {
  const day = recent(budget, now);
  const minute = day.filter(time => time > now - MINUTE);
  return { ...budget.config, usedDay: day.length, usedMinute: minute.length,
    minuteRenewAt: minute.length ? minute[0] + MINUTE : null, dayRenewAt: day.length ? day[0] + DAY : null,
    blockedUntil: budget.blockedUntil, providerLimit: budget.blockedUntil > now ? budget.providerLimit ?? 'provider-rate' : null };
}

export function reserveRequest(budget, now, priority = 'analysis') {
  budget.requests = recent(budget, now);
  const status = budgetStatus(budget, now);
  if (now < budget.blockedUntil) return { reason: 'Quota Twelve Data in pausa', retryAt: budget.blockedUntil, limit: status.providerLimit };
  if (status.usedMinute >= status.perMinute) return { reason: 'Budget al minuto raggiunto', limit: 'app-minute',
    retryAt: budget.requests.filter(time => time > now - MINUTE)[status.usedMinute - status.perMinute] + MINUTE };
  const limit = status.perDay - (priority === 'operational' ? 0 : status.reserve);
  if (status.usedDay >= limit) return { limit: 'app-day', reason: priority === 'operational' ? 'Budget 24 ore esaurito' :
    'Budget analisi raggiunto · riserva operativa protetta',
    retryAt: budget.requests[status.usedDay - limit] + DAY };
  budget.requests.push(now);
  return null;
}

export function pauseBudget(budget, now, retryAfterMs = 3 * MINUTE, limit = 'provider-rate') {
  const until = now + Math.max(1000, retryAfterMs);
  if (until >= budget.blockedUntil) {
    budget.blockedUntil = until;
    budget.providerLimit = limit;
  }
}

export function createBudgetedAdapter(adapter, getStore, now = Date.now) {
  const live = new Set();
  let paused = false;
  return {
    setLivePaused(value) {
      paused = value;
      if (paused) for (const controller of live) controller.abort();
    },
    async read(request) {
      const history = request.scope === 'history';
      const controller = new AbortController();
      const cancel = () => controller.abort();
      const check = () => {
        if (request.signal.aborted || controller.signal.aborted || (!history && paused)) {
          throw Object.assign(new Error('Richiesta annullata'), { kind: 'cancelled' });
        }
      };
      check();
      if (!history) live.add(controller);
      request.signal.addEventListener('abort', cancel, { once: true });
      const store = getStore();
      try {
        let denied;
        await store.update(state => {
          if (controller.signal.aborted || (!history && paused)) return;
          denied = reserveRequest(state.apiBudget ??= createBudget(), now(), request.priority);
        });
        check();
        if (denied) throw Object.assign(new Error(denied.reason), { kind: 'budget', retryAt: denied.retryAt, limit: denied.limit });
        return await adapter.read({ ...request, signal: controller.signal });
      } catch (error) {
        if (error.status === 429) {
          const time = now();
          const until = error.retryAfterMs ?? (error.limit === 'provider-day' ?
            (Math.floor(time / DAY) + 1) * DAY - time + 1000 : MINUTE - time % MINUTE + 1000);
          await store.update(state => pauseBudget(state.apiBudget ??= createBudget(), time, until, error.limit));
          error.retryAt = time + Math.max(1000, until);
        }
        throw error;
      } finally {
        live.delete(controller);
        request.signal.removeEventListener('abort', cancel);
      }
    }
  };
}
