import { frames, MINUTE } from '../market.js';
import { brokerBarStatus, brokerClosingBars } from './calendar.js';

const retry = value => /^\d+$/.test(value ?? '') ? Number(value) * 1000 : null;

export const brokerPhaseLabels = {
  gateway: 'Risveglio del servizio Render', vault: 'Ripristino sessione Upstash', oauth: 'Rinnovo OAuth cTrader',
  websocket: 'Connessione WebSocket cTrader', authorization: 'Autenticazione conto demo',
  metadata: 'Sincronizzazione strumenti cTrader', backoff: 'Attesa prima della riconnessione',
  ready: 'Conto demo pronto', data: 'Acquisizione dati cTrader'
};

const brokerError = (kind, message, fields) => Object.assign(new Error(message), { kind, ...fields });

export function createBrokerClient(fetcher = globalThis.fetch, base = '/api/broker/', timeoutMs = 16_000) {
  let pausedUntil = 0, requestCount = 0, statusRequest;
  async function call(path, { method = 'GET', signal, retrySession = true,
    phase = 'data', limit = timeoutMs, headers } = {}) {
    const controller = new AbortController();
    const cancel = () => controller.abort(signal.reason === 'timeout' ? 'timeout' : 'cancelled');
    if (signal?.aborted) cancel();
    else signal?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(() => controller.abort('timeout'), limit);
    let response, value;
    try {
      requestCount++;
      response = await fetcher(path === '/healthz' ? path : base + path,
        { method, signal: controller.signal, cache: 'no-store', credentials: path === '/healthz' ? 'omit' : 'same-origin', headers });
      value = await response.json().catch(() => null);
    } catch {
      if (!controller.signal.aborted) throw brokerError('network', brokerPhaseLabels[phase] + ' · rete non raggiungibile', { phase });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
    if (controller.signal.aborted) {
      const cancelled = controller.signal.reason === 'cancelled';
      throw brokerError(cancelled ? 'cancelled' : 'timeout', cancelled ? 'Richiesta cTrader annullata' :
        brokerPhaseLabels[phase] + ' · risposta oltre ' + limit / 1000 + ' s', { phase });
    }
    if (!response.ok || !value || path === '/healthz' && value.ok !== true) {
      const detail = value?.error ?? (response.status === 404 ? 'Backend cTrader non configurato' : 'Risposta backend cTrader non valida');
      const code = typeof value?.code === 'string' ? value.code : null;
      const provider = typeof value?.providerCode === 'string' ? ' · Open API ' + value.providerCode : '';
      const error = brokerError(response.status === 504 ? 'timeout' : response.ok ? 'validation' : 'http',
        'HTTP ' + response.status + ' · ' + detail + provider, { status: response.status, httpStatus: response.status, code, phase: value?.phase ?? phase });
      if (response.status === 401 && code === 'BROKER_SESSION' && path !== 'status' && method === 'GET' && retrySession) {
        const status = await readStatus();
        if (status.authorized && !status.needsAuthorization) {
          return call(path, { signal, retrySession: false, phase, limit, headers });
        }
      }
      if (response.status === 429) {
        error.limit = 'ctrader-rate';
        error.retryAfterMs = retry(response.headers.get('Retry-After')) ?? 3000;
        error.retryAt = Date.now() + error.retryAfterMs;
        pausedUntil = Math.max(pausedUntil, error.retryAt);
      }
      throw error;
    }
    return value;
  }
  function readStatus() {
    statusRequest ??= call('status', { phase: 'vault', limit: 9000, headers: { Prefer: 'respond-async' } }).finally(() => { statusRequest = null; });
    return statusRequest;
  }
  return {
    status: readStatus,
    health: signal => call('/healthz', { signal, phase: 'gateway', limit: 13_000 }),
    get requestCount() { return requestCount; },
    get retryAt() { return pausedUntil; },
    async connect() {
      const { authorize } = await call('connect', { method: 'POST' });
      const url = new URL(authorize);
      if (url.origin !== 'https://id.ctrader.com' || url.pathname !== '/my/settings/openapi/grantingaccess/' ||
          url.searchParams.get('scope') !== 'accounts') throw new Error('Link OAuth cTrader non valido');
      return url.href;
    },
    select: (id, signal) => call('account?id=' + encodeURIComponent(id), { method: 'POST', signal, phase: 'authorization', limit: 40_000 }),
    disconnect: () => call('disconnect', { method: 'POST' }),
    conversionHistory: ({ currency, account, from, before, limit = 5000, signal }) =>
      call('fx-history?' + new URLSearchParams({ currency, account, from, before, limit }), { signal }),
    monitor: params => call('monitor'+(params?'?'+new URLSearchParams(params):''),{method:params?'POST':'GET'}),
    portfolio: (account, signal) => call('portfolio?account=' + encodeURIComponent(account), { signal }),
    specification: (symbol, signal) => call('spec?symbol=' + encodeURIComponent(symbol), { signal }),
    async read({ instrument, frame, limit, now, signal, before, from }) {
      const params = new URLSearchParams({ symbol: instrument.id, frame, limit: String(limit), account: String(instrument.brokerAccount) });
      if (before != null) params.set('before', before);
      if (from != null) params.set('from', from);
      const result = await call('bars?' + params, { signal });
      return validateHistory(result,instrument,frame,now(),before);

    }
  };
}

export function validateHistory(result,instrument,frame,observedAt,before) {
  if (!Array.isArray(result.bars)) throw brokerError('validation', 'Serie OHLC cTrader non valida');
  if (!result.bars.length && before == null) throw brokerError('empty', 'cTrader non ha restituito candele per ' + instrument.id + ' ' + frame);
  const reasons = {}, rawBars = [], seen = new Set();
  const duration = frame === 'M1' ? MINUTE : frames[frame]?.ms;
  let rejected = Number.isSafeInteger(result.rejected) && result.rejected > 0 ? result.rejected : 0;
  if (rejected) reasons['Trendbar scartate dal gateway'] = rejected;
  for (const bar of result.bars) {
    if (!bar || ![bar.t, bar.end, bar.o, bar.h, bar.l, bar.c].every(Number.isFinite) || seen.has(bar.t) || bar.end - bar.t !== duration ||
        bar.sourceAt != null && (!Number.isFinite(bar.sourceAt) || bar.sourceAt < bar.t || bar.sourceAt >= bar.end) ||
        bar.t > observedAt || bar.l <= 0 || bar.l > Math.min(bar.o, bar.c) || bar.h < Math.max(bar.o, bar.c)) {
      rejected++;
      const reason = 'Barra OHLC cTrader non valida o duplicata';
      reasons[reason] = (reasons[reason] ?? 0) + 1;
      continue;
    }
    seen.add(bar.t);
    const reason = brokerBarStatus(instrument, frame, bar);
    rawBars.push(reason ? { ...bar, displayOnly: true, exclusion: reason } : bar);
  }
  if (rejected && !rawBars.length) throw brokerError('validation', 'Nessuna barra OHLC cTrader valida');
  rawBars.sort((a, b) => a.t - b.t);
  // A disputed page cannot supply evidence of an early close.
  const displayBars = brokerClosingBars(instrument, frame, rawBars, !rejected).map(bar => {
    const reason = bar.exclusion ?? (bar.closedByNextAt ? brokerBarStatus(instrument, frame, bar) : null);
    if (!reason) return bar;
    reasons[reason] = (reasons[reason] ?? 0) + 1;
    return { ...bar, displayOnly: true, exclusion: reason };
  });
  const bars = displayBars.filter(bar => !bar.displayOnly);
  return { bars, displayBars, more: result.more, validation: {
    rejected, displayOnly: displayBars.length - bars.length, blocked: Boolean(rejected) || !bars.length, reasons
  } };
}
