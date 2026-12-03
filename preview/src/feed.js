import { frames, hasGap, normalizeBars, seriesKey } from './market.js';

const MAX_BARS = 5000;
export function createTwelveDataAdapter(getKey, fetcher = globalThis.fetch) {
  return {
    async read({ instrument, frame, limit, now, signal, before }) {
      const key = getKey();
      if (!key) throw new Error('Inserisci la chiave Twelve Data');
      const interval = frames[frame].api;
      const params = new URLSearchParams({
        symbol: instrument.id, interval, timezone: 'UTC', order: 'ASC', outputsize: String(limit), apikey: key
      });
      if (before != null) {
        const previous = new Date(before - 1000).toISOString();
        params.set('end_date', frame === 'D1' ? previous.slice(0, 10) : previous.slice(0, 19).replace('T', ' '));
      }
      if (instrument.market === 'etf') params.set('prepost', 'false');
      let response, body;
      try {
        response = await fetcher('https://api.twelvedata.com/time_series?' + params, { signal, cache: 'no-store' });
        try { body = await response.json(); } catch { body = null; }
      } catch {
        if (signal.aborted) throw new Error('Richiesta scaduta o annullata');
        throw new Error('Connessione a Twelve Data non disponibile');
      }
      const code = Number(body?.code) || response.status;
      if (code === 429 || response.status === 429) {
        const header = response.headers?.get('Retry-After');
        const delay = header == null ? NaN : /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - now();
        throw Object.assign(new Error('Limite richieste Twelve Data raggiunto'), {
          status: 429, retryAfterMs: Number.isFinite(delay) ? delay : undefined
        });
      }
      if (!response.ok || body?.status === 'error') {
        if ([401, 403, 404].includes(code)) {
          throw Object.assign(new Error('Chiave, strumento o piano Twelve Data da verificare'), { status: code });
        }
        throw Object.assign(new Error('Twelve Data ha rifiutato la richiesta (' + code + ')'), { status: code });
      }
      if (body?.meta?.symbol !== instrument.id || body.meta.interval !== interval ||
          !Array.isArray(body.values) || !body.values.length) throw new Error('Serie Twelve Data inattesa o vuota');
      return normalizeBars(body.values, instrument, frame, now());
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
    read(instrument, frame, anchor, { priority, bootstrap = false } = {}) {
      const key = seriesKey(instrument.id, frame);
      if (jobs.has(key)) return jobs.get(key).promise;
      const current = generation, requestedAt = now();
      const cursor = anchor?.t;
      const elapsed = cursor === null || cursor === undefined ? 0 : (requestedAt - cursor) / frames[frame].ms;
      const limit = cursor == null ? 300 : Math.min(MAX_BARS, Math.max(bootstrap ? 300 : 12, Math.ceil(elapsed) + 10));
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15_000);
      const job = { controller };
      job.promise = Promise.resolve().then(async () => {
        const args = { instrument, frame, limit, now, priority, signal: controller.signal };
        let bars = await adapter.read(args);
        // Request older pages only when the latest window cannot bridge the persisted anchor.
        for (let page = 1; anchor && bars[0]?.t > anchor.t &&
            hasGap(instrument, anchor.end, bars[0].t) && page < 4; page++) {
          const oldest = bars[0];
          const older = await adapter.read({ ...args, limit: MAX_BARS, before: oldest.sourceAt ?? oldest.t });
          if (!older.length || older.at(-1).t >= oldest.t) break;
          bars = [...older, ...bars];
        }
        if (current !== generation || controller.signal.aborted) return null;
        return { bars, requestedAt, observedAt: now() };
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
