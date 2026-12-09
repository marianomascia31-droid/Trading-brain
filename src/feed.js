import { isBrokerCoarse } from './broker/calendar.js';
import { normalizeOpeningMinutes } from './price-action/opening-pulse.js';
import { frames, hasGap, classifyFeedBars, seriesKey } from './market.js';

const MAX_BARS = 5000;
const errorOf = (kind, message, fields) => Object.assign(new Error(message), { kind, ...fields });
const pageResult = result => Array.isArray(result) ? { bars: result, displayBars: result } : result;
function providerLimit(description) {
  const message = String(description ?? '');
  if (/for (?:the |this |current )*minute|\bminute limit\b|attendi il prossimo minuto/i.test(message)) return 'provider-rate';
  return /per day|for (?:the |this |current )*day|daily|\/day|\bday limit\b|giornal/i.test(message) ?
    'provider-day' : 'provider-rate';
}
export function createTwelveDataAdapter(getKey, fetcher = globalThis.fetch) {
  return {
    async read({ instrument, frame, limit, now, signal, before, from }) {
      const key = getKey();
      if (!key) throw new Error('Inserisci la chiave Twelve Data');
      const interval = frame === 'M1' ? '1min' : frames[frame].api;
      const params = new URLSearchParams({
        symbol: instrument.id, interval, timezone: 'UTC', order: 'ASC', outputsize: String(limit), apikey: key
      });
      if (before != null) {
        const previous = new Date(before - 1000).toISOString();
        params.set('end_date', frame === 'D1' ? previous.slice(0, 10) : previous.slice(0, 19).replace('T', ' '));
      }
      if (from != null) {
        const first = new Date(from).toISOString();
        params.set('start_date', frame === 'D1' ? first.slice(0, 10) : first.slice(0, 19).replace('T', ' '));
      }
      if (instrument.market === 'etf') params.set('prepost', frame === 'M1' ? 'true' : 'false');
      let response, body;
      try {
        response = await fetcher('https://api.twelvedata.com/time_series?' + params, { signal, cache: 'no-store' });
        try { body = await response.json(); } catch { body = null; }
      } catch {
        if (signal.aborted) throw errorOf('network', 'Rete: richiesta scaduta o annullata');
        throw errorOf('network', 'Rete: connessione a Twelve Data non disponibile');
      }
      const code = Number(body?.code) || response.status;
      const kind = response.ok ? 'api' : 'http';
      const httpStatus = response.status;
      const label = (response.ok ? 'API Twelve Data ' + code :
        'HTTP ' + httpStatus + (body?.code && code !== httpStatus ? ' · API Twelve Data ' + code : '')) + ' · ';
      if (code === 429 || response.status === 429) {
        const header = response.headers?.get('Retry-After');
        const delay = header == null ? NaN : /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - now();
        throw errorOf(kind, label + 'limite richieste Twelve Data raggiunto', {
          status: 429, httpStatus, apiCode: body?.code ? code : null,
          limit: providerLimit(body?.message),
          retryAfterMs: Number.isFinite(delay) && delay > 0 ? delay : undefined
        });
      }
      if (!response.ok || body?.status === 'error') {
        const message = [401, 403, 404].includes(code) ?
          'Chiave, strumento o piano Twelve Data da verificare' : 'Twelve Data ha rifiutato la richiesta';
        throw errorOf(kind, label + message, { status: code, httpStatus, apiCode: body?.code ? code : null });
      }
      if (body?.meta?.symbol !== instrument.id || body.meta.interval !== interval ||
          !Array.isArray(body.values) || !body.values.length) {
        throw errorOf('validation', 'Validazione locale: serie Twelve Data inattesa o vuota');
      }
      if (frame === 'M1') {
        try { return { bars: normalizeOpeningMinutes(body.values, now()) }; }
        catch (error) { throw errorOf('validation', 'Validazione locale M1: ' + error.message); }
      }
      return classifyFeedBars(body.values, instrument, frame, now(), body.meta.exchange_timezone);
    }
  };
}

// A backend adapter can implement the same read() contract with validated canonical bars.
export function createFeed(adapter, now = Date.now) {
  const jobs = new Map();
  let generation = 0;
  return {
    invalidate() {
      generation++;
      for (const job of jobs.values()) job.controller.abort();
      jobs.clear();
    },
    read(instrument, frame, anchor, { priority, bootstrap = false, minBars = 0 } = {}) {
      const provider = instrument.brokerSource ? 'ctrader:' + instrument.brokerAccount : 'twelve';
      const key = provider + '|' + seriesKey(instrument.id, frame);
      if (jobs.has(key)) return jobs.get(key).promise;
      const current = generation, requestedAt = now();
      const cursor = anchor?.t;
      const elapsed = cursor === null || cursor === undefined ? 0 : (requestedAt - cursor) / (frames[frame]?.ms ?? 60_000);
      const limit = Math.min(MAX_BARS, Math.max(minBars, cursor == null || bootstrap ? 300 : 12, Math.ceil(elapsed) + 10));
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort('timeout'), 15_000);
      const job = { controller };
      job.promise = Promise.resolve().then(async () => {
        const args = { instrument, frame, limit, now, priority, signal: controller.signal };
        const { bars: newest, displayBars, validation } = pageResult(await adapter.read(args));
        let bars = newest, recoveryError;
        // A failed backfill must not discard prices from the successful latest response.
        for (let page = 1; anchor && bars[0]?.t > anchor.t &&
            hasGap(instrument, anchor.end, bars[0].t) && page < 4; page++) {
          const oldest = bars[0];
          let older;
          try {
            older = pageResult(await adapter.read({ ...args, limit: MAX_BARS, before: (oldest.sourceAt ?? oldest.t) + Number(Boolean(instrument.brokerSource) && isBrokerCoarse(frame)) }));
          } catch (error) {
            if (!validation) throw error; // Compatibility with alternate adapters.
            recoveryError = error;
            break;
          }
          const prefix = instrument.brokerSource && isBrokerCoarse(frame) ? older.bars.filter(bar => bar.t < oldest.t) : older.bars;
          if (!prefix.length || prefix.at(-1).t >= oldest.t) break;
          bars = [...prefix, ...bars];
          if (validation && older.validation?.rejected) validation.blocked = true;
        }
        if (current !== generation) return null;
        return { bars, requestedAt, observedAt: now(), ...(validation ? { displayBars, validation, recoveryError } : {}) };
      }).catch(error => {
        if (current !== generation) return null;
        throw error;
      }).finally(() => {
        clearTimeout(timeout);
        if (jobs.get(key) === job) jobs.delete(key);
      });
      jobs.set(key, job);
      return job.promise;
    }
  };
}
