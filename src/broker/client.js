import { brokerBarStatus } from './calendar.js';

const retry = value => /^\d+$/.test(value ?? '') ? Number(value) * 1000 : null;

export function createBrokerClient(fetcher = globalThis.fetch, base = '/api/broker/') {
  async function call(path, { method = 'GET', signal } = {}) {
    let response;
    try { response = await fetcher(base + path, { method, signal: signal ?? AbortSignal.timeout(16_000), cache: 'no-store', credentials: 'same-origin' }); }
    catch {
      const error = new Error('Backend broker non raggiungibile');
      error.kind = 'network';
      throw error;
    }
    const value = await response.json().catch(() => null);
    if (!response.ok || !value) {
      const error = new Error(value?.error ?? (response.status === 404 ? 'Backend cTrader non configurato' : 'Risposta backend broker non valida'));
      error.status = error.httpStatus = response.status;
      if (response.status === 429) {
        error.limit = 'ctrader-rate';
        error.retryAfterMs = retry(response.headers.get('Retry-After')) ?? 3000;
        error.retryAt = Date.now() + error.retryAfterMs;
      }
      throw error;
    }
    return value;
  }
  return {
    status: () => call('status'),
    async connect() {
      const { authorize } = await call('connect', { method: 'POST' });
      const url = new URL(authorize);
      if (url.origin !== 'https://id.ctrader.com' || url.pathname !== '/my/settings/openapi/grantingaccess/' ||
          url.searchParams.get('scope') !== 'accounts') throw new Error('Link OAuth cTrader non valido');
      return url.href;
    },
    select: id => call('account?id=' + encodeURIComponent(id), { method: 'POST' }),
    disconnect: () => call('disconnect', { method: 'POST' }),
    specification: symbol => call('spec?symbol=' + encodeURIComponent(symbol)),
    async read({ instrument, frame, limit, now, signal, before, from }) {
      if (!instrument.brokerCalendar) throw new Error('Calendario demo mancante per ' + instrument.id);
      const params = new URLSearchParams({ symbol: instrument.id, frame, limit: String(limit), account: String(instrument.brokerAccount) });
      if (before != null) params.set('before', before);
      if (from != null) params.set('from', from);
      const result = await call('bars?' + params, { signal });
      if (!Array.isArray(result.bars)) throw new Error('Serie OHLC cTrader non valida');
      const reasons = {};
      let last = -Infinity;
      const displayBars = result.bars.map(bar => {
        if (![bar.t, bar.end, bar.o, bar.h, bar.l, bar.c].every(Number.isFinite) || bar.t <= last || bar.t >= bar.end ||
            bar.t > now() || bar.l <= 0 || bar.l > Math.min(bar.o, bar.c) || bar.h < Math.max(bar.o, bar.c)) {
          throw new Error('Barra OHLC cTrader non valida');
        }
        last = bar.t;
        const reason = brokerBarStatus(instrument, frame, bar);
        if (!reason) return bar;
        reasons[reason] = (reasons[reason] ?? 0) + 1;
        return { ...bar, displayOnly: true, exclusion: reason };
      });
      const bars = displayBars.filter(bar => !bar.displayOnly);
      return { bars, displayBars, more: result.more, validation: {
        rejected: 0, displayOnly: displayBars.length - bars.length, blocked: !bars.length && displayBars.length > 0, reasons
      } };
    }
  };
}
