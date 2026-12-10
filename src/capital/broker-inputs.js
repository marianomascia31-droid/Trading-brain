import { brokerBarStatus, brokerClosingBars, brokerNextClose, brokerWindows } from '../broker/calendar.js';
import { GRACE, frames, sameBar } from '../market.js';

const DAY = frames.D1.ms;
const valid = value => Number.isFinite(value) && value > 0;
const fresh = (quote, now) => Number.isFinite(quote?.at) && quote.at <= now && now - quote.at <= 15_000;

export function brokerParameters(spec, quote, fx, { now = Date.now(), historical = false } = {}) {
  const { contractSize, minLot, lotStep, tickSize, quoteCurrency, accountLeverage } = spec;
  if (![contractSize, minLot, lotStep, tickSize].every(valid)) throw new Error('Dati cTrader incompleti per contratto, lotto o tick');
  const values = { contractSize, minLot, lotStep, tickSize, tickValue: 0 };
  const notes = ['Contratto, lotti e precisione da cTrader.'];
  const missing = [];
  if (valid(accountLeverage) && !spec.leverageId) values.leverage = accountLeverage;
  else missing.push('Leva effettiva non disponibile o a fasce: usa la leva di simulazione esplicita.');
  if (quoteCurrency === 'EUR') values.quoteToEur = 1;
  else if (fresh(fx, now) && valid(fx.rate)) {
    values.quoteToEur = fx.rate;
    notes.push((historical ? 'Riferimento corrente, separato dal cambio storico' : 'Cambio corrente indicativo') +
      ' · ' + (fx.pair ?? quoteCurrency + '/EUR') + ' · ' + new Date(fx.at).toISOString());
  } else if (!historical) missing.push('Cambio corrente indisponibile: verifica il cambio stimato.');
  if (fresh(quote, now) && Number.isFinite(quote.spread) && quote.spread >= 0) {
    values.spreadTicks = Number((quote.spread / tickSize).toFixed(6));
    notes.push(historical ? 'Spread corrente usato come ipotesi fissa. Lo storico OHLC non contiene il bid/ask.' : 'Spread corrente cTrader.');
  } else missing.push('Spread corrente indisponibile: verifica la stima configurata.');
  const tariff = spec.commission;
  const quoteFee = tariff?.type === 4 || tariff?.type === 'QUOTE_CCY_PER_LOT' ||
    quoteCurrency === 'USD' && (tariff?.type === 2 || tariff?.type === 'USD_PER_LOT');
  let commissionQuotePerLot = null;
  if (quoteFee && quoteCurrency && Number.isSafeInteger(tariff.rawRate) && tariff.rawRate > 0 &&
      (tariff.minRaw == null || tariff.minRaw === 0)) {
    commissionQuotePerLot = tariff.rawRate / 1e8;
    notes.push('Tariffa cTrader ' + commissionQuotePerLot + ' ' + quoteCurrency + ' per lotto, applicata per lato al cambio pertinente.');
  } else missing.push('Commissione cTrader assente, zero non verificato o tariffa non riproducibile: si usa la stima configurata per lotto e lato.');
  notes.push('Slippage e overnight sono ipotesi. La dimensione tick è desunta dalle cifre dello strumento.');
  return { values, notes, missing, commissionQuotePerLot };
}

function checkFxPage(response) {
  if (!response?.calendar) throw new Error('Cambio D1 cTrader · calendario della coppia assente');
  if (response.rejected) throw new Error('Cambio D1 cTrader · ' + response.rejected + ' righe OHLC respinte dal gateway');
  if (!Array.isArray(response.bars)) throw new Error('Cambio D1 cTrader · risposta priva della serie OHLC');
}

export function historicalEuroRates(response, now) {
  checkFxPage(response);
  if (response.more || response.hasMore) throw new Error('Cambio D1 cTrader · paginazione non conclusa');
  const instrument = { brokerCalendar: response.calendar };
  const raw = response.bars.filter(bar => valid(bar.c) && Number.isFinite(bar.t) && bar.t <= now &&
    bar.end - bar.t === DAY && !brokerBarStatus(instrument, 'D1', bar)).sort((a, b) => a.t - b.t);
  const rows = brokerClosingBars(instrument, 'D1', raw).flatMap(bar => bar.end + GRACE <= now ?
    [{ at: bar.end + GRACE, end: bar.end, nextExpectedAt: brokerNextClose(response.calendar, bar, DAY, true),
      rate: response.inverse ? 1 / bar.c : bar.c }] : []);
  if (!rows.length) throw new Error('Nessuna quotazione D1 del cambio cTrader confermata');
  return { rows, pair: response.pair, calendar: response.calendar };
}

// Join native pages before computing closing times. This preserves the next-bar
// evidence at page boundaries and avoids treating a partial page as complete history.
export async function acquireEuroHistory(queue, instrument, { from, end, requiredFrom, cached, now = Date.now, signal, notify }) {
  const cutoff = Math.min(end, now()), label = 'Cambio D1 cTrader';
  const bars = new Map(), requested = new Set(), stalled = [];
  let metadata, page = 0;
  let leftEdge = from;
  const ordered = () => [...bars.values()].sort((a, b) => a.t - b.t);
  const closeBars = () => brokerClosingBars({ brokerCalendar: metadata.calendar }, 'D1', ordered());
  const period = (left, right) => new Date(left).toISOString() + ' – ' + new Date(right).toISOString();

  async function getRange(left, right, repair = false) {
    for (let before = right; before > left;) {
      signal?.throwIfAborted();
      const key = left + '|' + before;
      if (requested.has(key) || metadata && before - left <= 372 * DAY && !brokerWindows(metadata.calendar, left, before).length) return;
      if (++page > 128) throw new Error(label + ' · limite di paginazione raggiunto · ' + period(left, before));
      requested.add(key);
      notify?.({ phase: repair ? 'recovery' : 'request', page, from: left, to: before });
      const response = await queue.read({ instrument, frame: 'D1', from: left, before,
        limit: Math.min(500, Math.ceil((before - left) / DAY) + 1), signal, priority: 'analysis' }, event => {
        if (!repair || event.phase !== 'request') notify?.({ ...event, page });
      });
      signal?.throwIfAborted();
      checkFxPage(response);
      const identity = { calendar: response.calendar, pair: response.pair, inverse: response.inverse };
      if (metadata && JSON.stringify(identity) !== JSON.stringify(metadata)) {
        throw new Error(label + ' · coppia, direzione o calendario cambiati durante la lettura');
      }
      metadata = identity;
      let oldest = Infinity;
      for (const bar of response.bars) {
        const stamp = bar?.sourceAt ?? bar?.t;
        if (!bar || ![bar.t, bar.end, bar.o, bar.h, bar.l, bar.c, stamp].every(Number.isFinite) ||
            stamp !== bar.t || stamp < left || stamp > before || bar.end - bar.t !== DAY ||
            bar.l <= 0 || bar.l > Math.min(bar.o, bar.c) || bar.h < Math.max(bar.o, bar.c)) {
          throw new Error(label + ' · candela non valida o fuori dalla pagina ' + page);
        }
        const previous = bars.get(stamp);
        if (previous && !sameBar(previous, bar)) throw new Error(label + ' · prezzi discordanti alla pagina ' + page);
        // A provider can repeat the cursor exactly. This is overlap, not coverage of the requested window.
        if (stamp === before) continue;
        bars.set(stamp, previous ?? bar);
        oldest = Math.min(oldest, stamp);
      }
      const more = response.more === true || response.hasMore === true;
      if (more && !(oldest < before)) {
        if (before - left <= DAY) {
          stalled.push(period(left, before));
          return;
        }
        // Split strictly inside the failed range. Visit the more recent half first.
        const middle = left + Math.floor((before - left) / 2 / 60_000) * 60_000;
        notify?.({ phase: 'split', page, from: left, to: before });
        await getRange(middle, before, true);
        await getRange(left, middle, true);
        return;
      }
      notify?.({ phase: 'coverage', page, bars: bars.size,
        fraction: repair || !more ? 1 : Math.max(0, Math.min(1, (cutoff - oldest) / (cutoff - leftEdge))) });
      if (!more) return;
      before = oldest;
    }
  }

  if (cached?.native?.length && cached.calendar && cached.from <= cutoff && cached.cutoff >= from) {
    metadata = { calendar: cached.calendar, pair: cached.pair, inverse: cached.inverse };
    for (const bar of cached.native) if (bar.t >= from && bar.t < cutoff) bars.set(bar.t, bar);
  }
  if (!bars.size) await getRange(from, cutoff);
  if (!metadata || !bars.size) {
    const detail = stalled.length ? 'cTrader segnala altre pagine ma il cursore non avanza · ' + stalled[0] :
      'nessuna candela restituita nel periodo richiesto';
    throw new Error(label + ' · ' + detail);
  }
  const native = closeBars(), gaps = [];
  for (let i = 1; i < native.length; i++) {
    const left = native[i - 1].end, right = native[i].t;
    if (right > left && brokerWindows(metadata.calendar, left, right).length) gaps.push([left, right]);
  }
  const earliest = native[0].t, latest = native.at(-1).end;
  if (earliest - from >= DAY && brokerWindows(metadata.calendar, from, earliest).length) gaps.unshift([from, earliest]);
  if (cached?.cutoff < cutoff && bars.size && native.at(-1).t < cached.cutoff) {
    gaps.push([native.at(-1).t + 60_000, cutoff]);
  } else if (cutoff - latest >= DAY + GRACE && brokerWindows(metadata.calendar, latest, cutoff - DAY + GRACE).length) {
    gaps.push([latest, cutoff]);
  }
  for (const [left, right] of gaps) await getRange(left, right, true);
  if (Number.isFinite(requiredFrom) && !closeBars().some(bar => bar.end + GRACE <= requiredFrom)) {
    leftEdge = Math.max(0, requiredFrom - 8 * DAY);
    await getRange(leftEdge, from, true);
  }
  const history = historicalEuroRates({ ...metadata, bars: ordered() }, cutoff);
  notify?.({ phase: 'frame-complete', page, bars: history.rows.length, cached: page === 0 });
  return { ...history, native: ordered(), inverse: metadata.inverse, from: leftEdge, cutoff, stalled };
}

export function euroRateAt(history, at) {
  let left = 0, right = history.rows.length;
  while (left < right) {
    const mid = Math.floor((left + right) / 2);
    if (history.rows[mid].at <= at) left = mid + 1;
    else right = mid;
  }
  const last = history.rows[left - 1];
  if (!last || at - last.at > 7 * DAY) return null;
  // Closed weekends/holidays do not expire the last quote; a missing trading day does.
  if (last.nextExpectedAt !== null && at >= last.nextExpectedAt + GRACE) return null;
  return last;
}

export function withHistoricalEuroRates(dataset, history, frame) {
  const series = { ...dataset.series };
  series[frame] = (series[frame] ?? []).map(bar => {
    const quote = euroRateAt(history, bar.t);
    if (!quote) throw new Error('Cambio storico D1 cTrader · ' + (history.pair ?? '') +
      ' senza una chiusura valida prima di ' + new Date(bar.t).toISOString() +
      '. Il recupero automatico non ha coperto questo intervallo.' +
      (history.stalled?.length ? ' Intervallo con paginazione ferma · ' + history.stalled[0] + '.' : ''));
    return { ...bar, quoteToEur: quote.rate, quoteAvailableAt: quote.at };
  });
  return { ...dataset, series, executionRates: 'D1 cTrader ' + (history.pair ?? '') + ' · ultima chiusura disponibile all’apertura' };
}
