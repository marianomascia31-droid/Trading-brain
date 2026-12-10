const DAY = 86_400_000;
const finite = value => Number.isFinite(value) ? value : null;

function isoWeek(at) {
  if (!Number.isFinite(at)) return 'indisponibile';
  const date = new Date(at);
  return new Date(Math.floor(at / DAY) * DAY - ((date.getUTCDay() + 6) % 7) * DAY).toISOString().slice(0, 10);
}

function band(value, boundaries, labels) {
  if (!Number.isFinite(value)) return 'indisponibile';
  const next = boundaries.findIndex(limit => value < limit);
  return labels[next < 0 ? labels.length - 1 : next];
}

function mean(rows, field) {
  const values = rows.map(row => finite(row[field])).filter(value => value !== null);
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function aggregate(rows) {
  let wins = 0, losses = 0, gain = 0, loss = 0, net = 0, fees = 0, friction = 0, overnight = 0;
  let consecutiveLosses = 0, maxConsecutiveLosses = 0;
  for (const trade of rows) {
    net += trade.net;
    if (trade.net > 0) { wins++; gain += trade.net; }
    if (trade.net < 0) { losses++; loss -= trade.net; }
    consecutiveLosses = trade.net < 0 ? consecutiveLosses + 1 : 0;
    maxConsecutiveLosses = Math.max(maxConsecutiveLosses, consecutiveLosses);
    fees += trade.fees ?? 0;
    friction += trade.friction ?? 0;
    overnight += trade.overnight ?? 0;
  }
  return { count: rows.length, wins, losses, net, expectancy: rows.length ? net / rows.length : null,
    profitFactor: loss > 0 ? gain / loss : null, fees, friction, overnight, meanR: mean(rows, 'r'),
    meanMFE_R: mean(rows, 'mfeR'), meanMAE_R: mean(rows, 'maeR'), meanStopATR: mean(rows, 'initialStopATR'),
    meanStopDistance: mean(rows, 'initialStopDistance'), meanEntryNATR: mean(rows, 'entryNATR'),
    meanDurationMinutes: mean(rows, 'durationMinutes'), maxConsecutiveLosses };
}

// Descriptive attribution within one scenario and window. Each dimension is a different partition
// of the same trades. Its bucket totals must never be treated as independent samples.
export function quantitativeTradeAudit(trades) {
  const groups = new Map();
  function add(dimension, bucket, trade) {
    const key = dimension + '|' + bucket;
    if (!groups.has(key)) groups.set(key, { dimension, bucket, trades: [] });
    groups.get(key).trades.push(trade);
  }
  for (const trade of trades) {
    const side = trade.direction > 0 ? 'BUY' : 'SELL';
    const regime = trade.signalRegime ?? trade.regime ?? 'unknown';
    add('lato', side, trade);
    add('regime al segnale', regime, trade);
    add('lato / regime', side + ' / ' + regime, trade);
    add('regime all’ingresso', trade.entryRegime ?? 'unknown', trade);
    add('sessione all’ingresso', trade.entrySession ?? 'indisponibile', trade);
    add('score', trade.score ?? 'indisponibile', trade);
    add('percentile volatilità all’ingresso', band(trade.entryVolatilityPercentile, [20, 80], ['<20', '20–<80', '≥80']), trade);
    add('stop iniziale / ATR ingresso', band(trade.initialStopATR, [1, 2], ['<1', '1–<2', '≥2']), trade);
    add('settimana UTC di chiusura', isoWeek(trade.observedAt ?? trade.exitAt), trade);
    add('uscita', trade.reason ?? 'indisponibile', trade);
  }
  return [{ dimension: 'totale', bucket: 'tutte', ...aggregate(trades) }, ...[...groups.values()].map(({ dimension, bucket, trades: rows }) => {
    const { maxConsecutiveLosses, ...metrics } = aggregate(rows);
    return { dimension, bucket, ...metrics };
  })];
}

export function quantitativeAuditCsv(reports) {
  const metrics = ['count', 'wins', 'losses', 'net', 'expectancy', 'profitFactor', 'fees', 'friction', 'overnight',
    'meanR', 'meanMFE_R', 'meanMAE_R', 'meanStopATR', 'meanStopDistance', 'meanEntryNATR', 'maxConsecutiveLosses', 'meanDurationMinutes'];
  const quote = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';
  const date = value => Number.isFinite(value) ? new Date(value).toISOString() : '';
  return [['variant','scenarioKey','segment','fromUtc','toUtc','currency','dimension','bucket',...metrics].join(','),
    ...reports.flatMap(report => (report.quantitativeAudit ?? []).map(row => [report.variant, report.scenarioKey,
      report.segment, date(report.start), date(report.end), report.currency ?? 'USD', row.dimension, row.bucket,
      ...metrics.map(key => row[key])].map(quote).join(',')))].join('\r\n') + '\r\n';
}
