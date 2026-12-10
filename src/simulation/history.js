import { brokerExecutionBar, brokerGapCategory } from '../broker/calendar.js';
import { GRACE, hasGap, inspectBars, sessionExclusionCategory } from '../market.js';

const iso = time => Number.isFinite(time) ? new Date(time).toISOString() : '';
const quote = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';
const columns = ['record', 'symbol', 'timeframe', 'timestamp', 'end_utc', 'provider_timestamp', 'available_at', 'observed_at',
  'open', 'high', 'low', 'close', 'volume', 'spread_ticks', 'quote_to_eur', 'source', 'origin', 'source_timeframe', 'phase',
  'status', 'reason', 'count', 'session_category', 'broker_next_open_utc', 'quote_available_at_utc'];

export function historyCsv(dataset, { start, end, frames }, reports = []) {
  const lines = [columns.join(',')];
  const symbol = dataset.instrument.id;
  const seen = new Set();
  function write(record, frame, bar, { status, reason, count, observedAt, t = bar?.t, to = bar?.end, category = '' } = {}) {
    const at = bar?.availableAt ?? (record === 'input' ? bar.end + GRACE : null);
    const phase = !Number.isFinite(at) ? '' : at > end ? 'after_end' : at < start ? 'warmup' : 'sample';
    const row = [record, symbol, frame, iso(t), iso(to), iso(bar?.sourceAt), iso(at), iso(observedAt),
      bar?.o, bar?.h, bar?.l, bar?.c, bar?.volume, bar?.spreadTicks, bar?.quoteToEur,
      dataset.source, ['local', 'historical-aggregate'].includes(bar?.source) ? 'aggregate' : bar ? 'native' : '', bar?.sourceFrame,
      phase, status, reason, count, record === 'exclusion' ? sessionExclusionCategory(dataset.instrument, t, reason) : category, iso(bar?.closedByNextAt), iso(bar?.quoteAvailableAt)].map(quote).join(',');
    if (!seen.has(row)) {
      seen.add(row);
      lines.push(row);
    }
  }
  for (const frame of frames) {
    const bars = dataset.series[frame] ?? [];
    let prior;
    for (const bar of bars) {
      const confirmed = !bar.provisional && !bar.displayOnly;
      const used = confirmed && (bar.availableAt ?? bar.end + GRACE) <= end;
      if (used && prior && bar.t !== prior.end) {
        const missing = hasGap(dataset.instrument, prior.end, bar.t);
        if (missing || dataset.instrument.brokerSource && bar.t > prior.end) {
          const category = dataset.instrument.brokerSource ?
            brokerGapCategory(dataset.instrument.brokerCalendar, prior.end, bar.t) : '';
          let from = prior.end, to = bar.t;
          if (!missing) {
            from = brokerExecutionBar(dataset.instrument, frame, prior).end;
            to = brokerExecutionBar(dataset.instrument, frame, bar).t;
          }
          write(missing ? 'gap' : 'closure', frame, null, { t: from, to, category,
            status: missing ? 'missing_in_input' : 'scheduled',
            reason: missing ? 'Intervallo in sessione privo di barre native; eventuali aggregati usati sono registrati separatamente' :
              'Intervallo chiuso da calendario cTrader' });
        }
      }
      if (used) prior = bar;
      write(used ? 'input' : 'exclusion', frame, bar, {
        status: used ? 'confirmed' : confirmed ? 'after_end' : bar.displayOnly ? 'excluded' : 'unconfirmed',
        reason: !used ? bar.exclusion ?? 'Non utilizzata nella finestra' : undefined
      });
    }
    if (!prior && !reports.some(report => report.timeframes?.[frame]?.aggregate > 0)) write('gap', frame, null, { t: start, to: end, status: 'missing_in_input', reason: 'Timeframe nativo assente' });
    else if (prior && (dataset.instrument.brokerSource ? inspectBars(dataset.instrument, frame, [prior], end).stale :
      prior.end < end - GRACE && hasGap(dataset.instrument, prior.end, end - GRACE))) {
      write('gap', frame, null, { t: prior.end, to: end, status: 'coverage_boundary', reason: 'Copertura finale da verificare' });
    }
  }
  for (const item of dataset.exclusions ?? []) {
    if (frames.includes(item.frame)) write('exclusion', item.frame, item.bar, { ...item, t: item.bar?.t ?? item.at });
  }
  const aggregates = new Map();
  for (const report of reports) {
    for (const { frame, bar, observedAt } of report.history ?? []) {
      write('used_aggregate', frame, bar, { status: 'confirmed', observedAt });
      if (bar.source !== 'historical-aggregate') continue;
      if (!aggregates.has(frame)) aggregates.set(frame, new Map());
      aggregates.get(frame).set(bar.t, bar);
    }
  }
  for (const [frame, bars] of aggregates) {
    let prior;
    for (const bar of [...bars.values()].sort((a, b) => a.t - b.t)) {
      if (prior && hasGap(dataset.instrument, prior.end, bar.t)) {
        write('gap', frame, null, { t: prior.end, to: bar.t, status: 'missing_in_aggregate',
          reason: 'Bucket incompleto o fonte non disponibile' });
      }
      prior = bar;
    }
  }
  return lines.join('\r\n') + '\r\n';
}
