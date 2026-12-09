import { brokerBarStatus, brokerClosingBars, brokerWindows } from '../broker/calendar.js';
import { GRACE, frames } from '../market.js';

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
  if (quoteFee && quoteCurrency && Number.isSafeInteger(tariff.rawRate) && tariff.rawRate >= 0 &&
      (tariff.minRaw == null || tariff.minRaw === 0)) {
    commissionQuotePerLot = tariff.rawRate / 1e8;
    notes.push('Tariffa cTrader ' + commissionQuotePerLot + ' ' + quoteCurrency + ' per lotto, applicata per lato al cambio pertinente.');
  } else missing.push('Commissione cTrader assente o non riproducibile con questo modello: indica una stima per lotto e lato.');
  notes.push('Slippage e overnight sono ipotesi. La dimensione tick è desunta dalle cifre dello strumento.');
  return { values, notes, missing, commissionQuotePerLot };
}

export function historicalEuroRates(response, now) {
  if (!response?.calendar || response.rejected || response.more || !Array.isArray(response.bars)) {
    throw new Error('Storico del cambio cTrader non completo o non valido');
  }
  const instrument = { brokerCalendar: response.calendar };
  const raw = response.bars.filter(bar => valid(bar.c) && Number.isFinite(bar.t) && bar.t <= now &&
    bar.end - bar.t === DAY && !brokerBarStatus(instrument, 'D1', bar)).sort((a, b) => a.t - b.t);
  const rows = brokerClosingBars(instrument, 'D1', raw).flatMap(bar => bar.end + GRACE <= now ?
    [{ at: bar.end + GRACE, end: bar.end, rate: response.inverse ? 1 / bar.c : bar.c }] : []);
  if (!rows.length) throw new Error('Nessuna quotazione D1 del cambio cTrader confermata');
  return { rows, pair: response.pair, calendar: response.calendar };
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
  const nextAfter = last.end + DAY;
  if (at >= nextAfter + GRACE &&
      brokerWindows(history.calendar, last.end, at - DAY + GRACE).some(window => window.start < at - DAY)) return null;
  return last;
}

export function withHistoricalEuroRates(dataset, history, frame) {
  const series = { ...dataset.series };
  series[frame] = (series[frame] ?? []).map(bar => {
    const quote = euroRateAt(history, bar.t);
    if (!quote) throw new Error('Cambio storico cTrader non disponibile al ' + new Date(bar.t).toISOString() + ' · seleziona una stima esplicita');
    return { ...bar, quoteToEur: quote.rate, quoteAvailableAt: quote.at };
  });
  return { ...dataset, series, executionRates: 'D1 cTrader ' + (history.pair ?? '') + ' · ultima chiusura disponibile all’apertura' };
}
