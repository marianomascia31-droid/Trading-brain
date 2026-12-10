import { isBrokerCoarse } from '../broker/calendar.js';
import { frames, GRACE, hasGap, inspectBars, sameBar } from '../market.js';

const DAY = frames.D1.ms;
const MAX_ROWS = 120_000;
const empty = () => ({ bars: [], exclusions: [], examined: [] });
const timestamp = (bar, frame) => frame === 'D1' ? bar.sourceAt ?? bar.t : bar.t;

function mergeIntervals(intervals) {
  const ranges = [];
  for (const [from, to] of intervals.sort((a, b) => a[0] - b[0])) {
    const last = ranges.at(-1);
    if (last && last[1] >= from) last[1] = Math.max(last[1], to);
    else ranges.push([from, to]);
  }
  return ranges;
}

export function missingHistoryRanges(instrument, frame, from, to, history, now) {
  const span = frame === 'M1' ? 60_000 : frames[frame].ms;
  const covered = mergeIntervals([
    ...history.bars.map(bar => [timestamp(bar, frame), frame === 'D1' && !instrument.brokerSource ? timestamp(bar, frame) + span : bar.end]),
    ...history.examined.filter(row => row.until > now).map(row => [row.from, row.to])
  ]);
  let cursor = from;
  const missing = [];
  const append = end => {
    if (cursor < end && (frame === 'M1' && !instrument.brokerSource || hasGap(instrument, cursor, end))) missing.push({ from: cursor, to: end });
  };
  for (const [start, end] of covered) {
    if (end <= cursor) continue;
    if (start >= to) break;
    append(start);
    cursor = Math.max(cursor, end);
  }
  append(to);
  return missing;
}

function mergePage(history, page) {
  const byTime = new Map(history.bars.map(bar => [bar.t, bar]));
  for (const bar of page.bars) {
    if (byTime.has(bar.t) && !sameBar(byTime.get(bar.t), bar)) throw new Error('Revisione del provider in conflitto con lo storico salvato');
    byTime.set(bar.t, bar);
  }
  const omitted = new Map(history.exclusions.map(row => [row.bar?.t ?? row.at, row]));
  for (const bar of page.bars) omitted.delete(bar.t);
  for (const item of page.exclusions) omitted.set(item.bar?.t ?? item.at, item);
  const recent = [...history.examined, ...page.examined].filter(row => row.until > page.now);
  const byExpiry = new Map();
  for (const row of recent) {
    if (!byExpiry.has(row.until)) byExpiry.set(row.until, []);
    byExpiry.get(row.until).push([row.from, row.to]);
  }
  return { bars: [...byTime.values()].sort((a, b) => a.t - b.t).slice(-MAX_ROWS),
    exclusions: [...omitted.values()].sort((a, b) => (a.bar?.t ?? a.at) - (b.bar?.t ?? b.at)).slice(-MAX_ROWS),
    examined: [...byExpiry].flatMap(([until, spans]) => mergeIntervals(spans).map(([from, to]) => ({ from, to, until }))) };
}

export function openHistoryCache(indexedDB, name) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('ohlc');
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Archivio OHLC occupato'));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      function transaction(key, change) {
        return new Promise((done, fail) => {
          const tx = db.transaction('ohlc', change ? 'readwrite' : 'readonly');
          const store = tx.objectStore('ohlc');
          const read = store.get(key);
          let value, error;
          read.onsuccess = () => {
            try {
              value = read.result ?? empty();
              if (change) store.put(value = change(value), key);
            } catch (failure) { error = failure; tx.abort(); }
          };
          tx.oncomplete = () => done(value);
          tx.onabort = () => fail(error ?? tx.error ?? new Error('Archivio OHLC non disponibile'));
        });
      }
      resolve({ read: key => transaction(key), save: (key, page) => transaction(key, history => mergePage(history, page)),
        readExchange: () => transaction('fx-d1-window'),
        saveExchange: value => transaction('fx-d1-window', () => value) });
    };
  });
}

// Used only when IndexedDB is unavailable. The same planner can still resume within the current page.
export function memoryHistoryCache() {
  const rows = new Map();
  return {
    async read(key) { return rows.get(key) ?? empty(); },
    async readExchange() { return rows.get('fx-d1-window'); },
    async saveExchange(value) { rows.set('fx-d1-window', value); },
    async save(key, page) {
      const value = mergePage(rows.get(key) ?? empty(), page);
      rows.set(key, value);
      return value;
    }
  };
}

export async function collectHistoryFrame(queue, cache, instrument, frame, { from, end, now, signal, notify, reuse }) {
  const coarse = instrument.brokerSource && isBrokerCoarse(frame);
  const calendar = instrument.brokerSource ? '|cTrader:' + instrument.brokerAccount + '|calendar-' + (coarse ? 'v2|' : 'v3|') + JSON.stringify(instrument.brokerCalendar) : '';
  const key = instrument.id + '|' + frame + calendar;
  let history = await cache.read(key);
  const broker = Boolean(instrument.brokerSource);
  const to = broker ? Math.min(end, now()) - GRACE : Math.min(end, now() - GRACE);
  const step = frame === 'M1' ? 60_000 : frames[frame].ms;
  const hasSession = (from, to) => frame === 'M1' && !broker || hasGap(instrument, from, to);
  const cachedCoverage = reuse ? history : empty();
  const ranges = missingHistoryRanges(instrument, frame, from, to, broker ?
    { ...cachedCoverage, examined: [] } : cachedCoverage, now()).reverse();
  const total = ranges.reduce((sum, range) => sum + range.to - range.from, 0);
  let remaining = total, issue = null, page = 0;
  const update = () => notify?.({ phase: 'coverage', frame, page, fraction: total ? Math.max(0, 1 - remaining / total) : 1,
    bars: history.bars.filter(bar => bar.end > from && bar.end + GRACE <= Math.min(end, now())).length, cached: !ranges.length });
  async function download(range, repair = false) {
    let before = range.to;
    while (before > range.from && hasSession(range.from, before)) {
      if (signal?.aborted) throw new Error('Acquisizione annullata');
      if (++page > 256 && broker) {
        issue = 'Limite di paginazione raggiunto · restringi il periodo richiesto';
        return;
      }
      const lowerBound = broker ? Math.max(range.from, before - step * 4998) : range.from;
      if (!hasSession(lowerBound, before)) {
        if (!repair) remaining -= before - lowerBound;
        before = lowerBound;
        continue;
      }
      if (repair) notify?.({ phase: 'recovery', frame, page, from: lowerBound, to: before });
      try {
        const limit = Math.min(5000, Math.ceil((before - lowerBound) / step) + 2);
        const overlap = coarse && history.bars.some(bar => (bar.sourceAt ?? bar.t) === before);
        const batch = await queue.read({ instrument, frame, before: before + Number(Boolean(overlap)), from: lowerBound,
          limit, signal, priority: 'analysis' }, event => {
          if (!repair || event.phase !== 'request') notify?.({ ...event, page });
        });
        if (batch.validation?.rejected) throw new Error('Validazione locale · ' + batch.validation.rejected +
          ' righe storiche respinte · ' + Object.keys(batch.validation.reasons ?? {}).join(', '));
        const rows = batch.displayBars ?? batch.bars;
        const oldest = rows.find(bar => timestamp(bar, frame) < before);
        if (!oldest && (!broker || batch.more)) throw new Error(batch.more ?
          'Il provider segnala altre pagine ma il cursore non avanza' : 'Nessuna candela restituita dal provider');
        const checkedAt = now(), lower = oldest ? Math.max(lowerBound, timestamp(oldest, frame)) : lowerBound;
        const bars = batch.bars.filter(bar => !bar.displayOnly && !bar.provisional &&
          timestamp(bar, frame) >= lowerBound && timestamp(bar, frame) < before &&
          bar.end + GRACE <= checkedAt).map(bar => ({ ...bar, availableAt: bar.end + GRACE }));
        const exclusions = rows.filter(bar => bar.displayOnly &&
          timestamp(bar, frame) >= lowerBound && timestamp(bar, frame) < before)
          .map(bar => ({ frame, bar, reason: bar.exclusion, status: 'excluded' }));
        const until = (Math.floor(checkedAt / 900_000) + 2) * 900_000;
        history = await cache.save(key, { bars, exclusions, examined: [{ from: lower, to: before, until }], now: checkedAt });
        if (!repair) remaining -= before - lower;
        before = lower;
        update();
      } catch (error) {
        if (signal?.aborted) throw error;
        issue = error.message + (broker ? ' · ' + new Date(lowerBound).toISOString() + ' – ' + new Date(before).toISOString() : '');
        notify?.({ phase: 'error', frame, detail: issue, httpStatus: error.httpStatus, apiCode: error.apiCode });
        return;
      }
    }
    if (!repair) remaining -= before - range.from;
  }

  for (const range of ranges) {
    await download(range);
    if (issue) break;
  }
  const confirmed = () => history.bars.filter(bar => bar.end > from && bar.end + GRACE <= Math.min(end, now()));
  function uncovered() {
    const rows = confirmed(), last = rows.at(-1);
    const edge = last && !inspectBars(instrument, frame, [last], Math.min(end, now())).stale ? Math.min(last.end, to) : to;
    return missingHistoryRanges(instrument, frame, from, edge, { bars: rows, examined: [] }, now())
      .filter(range => range.from !== from || range.to - from >= step);
  }
  if (broker && !issue) {
    for (const range of uncovered()) {
      await download(range, true);
      if (issue) break;
    }
  }
  const missingRanges = broker ? uncovered() : [];
  if (missingRanges.length && !issue) {
    const first = missingRanges[0];
    issue = 'Copertura incompleta dopo il recupero · ' + missingRanges.length +
      ' intervalli di mercato · primo ' + new Date(first.from).toISOString() + ' – ' + new Date(first.to).toISOString();
    notify?.({ phase: 'error', frame, detail: issue });
  }
  update();
  const bars = confirmed();
  return { bars, exclusions: history.exclusions.filter(row => (row.bar?.end ?? row.at) > from && (row.bar?.t ?? row.at) < end),
    acquisition: { from, complete: !issue, issue, ...(broker ? { missingRanges } : {}) } };
}
