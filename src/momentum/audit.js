import { baseline, strongest } from '../strategy.js';
import { hasGap } from '../market.js';

const count = (object, key) => { object[key] = (object[key] ?? 0) + 1; };
const tally = () => ({ buy: {}, sell: {}, contributions: {}, regimes: {}, volatility: {}, patterns: {}, patternRegimes: {} });
const percentileBand = value => value == null ? 'indisponibile' : value < 20 ? '<20' : value >= 80 ? '≥80' : '20–79';

export function createMomentumAudit(instrument, threshold) {
  const values = tally();
  let pending = [], previous;
  function observe(history, context, bar) {
    if (previous && hasGap(instrument, previous.end, bar.t)) {
      for (const item of pending) count(values.patterns, item.type + ' · lacuna');
      pending = [];
    }
    previous = bar;
    pending = pending.filter(item => {
      const reverted = item.direction * (bar.c - item.level) <= 0;
      if (reverted || --item.remaining === 0) {
        const outcome = reverted ? ' · rientro entro 3 barre' : ' · tenuta per 3 barre';
        count(values.patterns, item.type + outcome);
        count(values.patternRegimes, item.type + ' · ' + item.stratum + outcome);
        return false;
      }
      return true;
    });
    if (history.at(-1)?.t !== bar.t) return;
    const result = baseline.evaluate(history);
    if (!result) return;
    count(values.buy, result.buy.score);
    count(values.sell, result.sell.score);
    for (const [side, entry] of Object.entries({ BUY: result.buy, SELL: result.sell })) {
      for (const item of entry.contributions) if (item.points) count(values.contributions, side + ' · ' + item.label);
    }
    const choice = strongest(result);
    if (choice.score < threshold) return;
    const technical = context();
    count(values.regimes, technical?.regime ?? 'unknown');
    count(values.volatility, percentileBand(technical?.volatility?.percentile));
    const prior = history.slice(-11, -1), direction = choice.direction;
    const stratum = (direction > 0 ? 'BUY' : 'SELL') + ' / ' + (technical?.regime ?? 'unknown');
    if (choice.contributions.find(item => item.label === 'Breakout su 10 barre')?.points) {
      const level = direction > 0 ? Math.max(...prior.map(item => item.h)) : Math.min(...prior.map(item => item.l));
      pending.push({ type: 'Breakout 10 barre', level, direction, stratum, remaining: 3 });
      count(values.patterns, 'Breakout 10 barre · eventi');
    }
    for (const event of technical?.structure.internal.breaks ?? []) {
      if (event.type !== 'CHoCH' || event.candleAt !== bar.t || (event.direction === 'up' ? 1 : -1) !== direction) continue;
      pending.push({ type: 'Inversione CHoCH', level: event.price, direction, stratum, remaining: 3 });
      count(values.patterns, 'Inversione CHoCH · eventi');
    }
  }
  return {
    observe,
    report(trades) {
      const groups = {}, totals = { gross: 0, net: 0, fees: 0, friction: 0, overnight: 0 };
      for (const trade of trades) {
        for (const field of Object.keys(totals)) totals[field] += trade[field] ?? 0;
        for (const [dimension, key] of [
          ['ora UTC', new Date(trade.entryAt).getUTCHours().toString().padStart(2, '0')],
          ['lato', trade.direction > 0 ? 'BUY' : 'SELL'], ['regime', trade.entryRegime ?? 'unknown'],
          ['uscita', trade.reason], ['score', trade.score]
        ]) {
          const bucket = groups[dimension + ' · ' + key] ??= { count: 0, net: 0, r: 0, wins: 0, mfeR: 0, maeR: 0, excursions: 0 };
          bucket.count++;
          bucket.net += trade.net;
          bucket.r += trade.r;
          bucket.wins += Number(trade.net > 0);
          if (trade.mfeR != null && trade.maeR != null) {
            bucket.mfeR += trade.mfeR;
            bucket.maeR += trade.maeR;
            bucket.excursions++;
          }
        }
      }
      const patterns = { ...values.patterns };
      for (const item of pending) count(patterns, item.type + ' · finestra incompleta');
      return { ...values, patterns, totals, groups: Object.fromEntries(Object.entries(groups).map(([key, row]) =>
        [key, { count: row.count, net: row.net, expectancy: row.net / row.count, meanR: row.r / row.count,
          winRate: row.wins / row.count, mfeR: row.excursions ? row.mfeR / row.excursions : null,
          maeR: row.excursions ? row.maeR / row.excursions : null }])) };
    }
  };
}

export function momentumAuditCsv(reports) {
  const quote = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';
  return ['scenario,segment,metric,detail,value', ...reports.flatMap(report => {
    const audit = report.momentumAudit;
    if (!audit) return [];
    return Object.entries(audit).flatMap(([metric, entries]) => Object.entries(entries).flatMap(([key, value]) =>
      typeof value === 'object' ? Object.entries(value).map(([stat, number]) => [report.scenarioKey ?? report.variant, report.segment, metric,
        key + ' · ' + stat, number].map(quote).join(',')) :
        [[report.scenarioKey ?? report.variant, report.segment, metric, key, value].map(quote).join(',')]));
  })].join('\r\n') + '\r\n';
}
