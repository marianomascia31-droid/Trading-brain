const DAY = 86_400_000;
export const DEFAULT_COSTS = {
  capital: 10_000, riskPercent: 1, spreadBps: 0, commissionBps: 0,
  commissionFixed: 0, slippageBps: 0, overnightBps: 0
};
export function simulationCosts(options = {}) {
  const config = { ...DEFAULT_COSTS, ...options };
  for (const [name, value] of Object.entries(config)) {
    if (!Number.isFinite(value) || value < 0 || (name.endsWith('Bps') && value > 1000)) {
      throw new RangeError('Parametro di simulazione non valido: ' + name);
    }
  }
  if (!(config.capital > 0) || !(config.riskPercent > 0 && config.riskPercent <= 100)) {
    throw new RangeError('Capitale positivo e rischio tra 0 e 100% richiesti');
  }
  return config;
}

export function executionPrice(raw, side, costs) {
  return raw * (1 + side * (costs.spreadBps / 2 + costs.slippageBps) / 10_000);
}
const variableFee = (price, costs) => price * costs.commissionBps / 10_000;

export function sizePosition(position, equity, costs, regime) {
  const { direction, entry, stop } = position;
  const fill = executionPrice(entry.price, direction, costs);
  const stopFill = executionPrice(stop, -direction, costs);
  const fixed = 2 * costs.commissionFixed;
  const lossPerUnit = direction * (fill - stopFill) + variableFee(fill, costs) + variableFee(stopFill, costs);
  if (!(lossPerUnit > 0 && equity > fixed)) return null;
  const size = Math.min((equity * costs.riskPercent / 100 - fixed) / lossPerUnit,
    (equity - costs.commissionFixed) / (fill + variableFee(fill, costs)));
  if (!(size > 0 && Number.isFinite(size))) return null;
  return { id: position.id, instrument: position.instrument, frame: position.frame, direction,
    strategy: position.setup?.strategyId ?? 'baseline', regime: position.setup?.regime ?? regime ?? 'unknown',
    entryAt: entry.at, entryRaw: entry.price, entryPrice: fill, initialStop: stop,
    size, initialRisk: size * lossPerUnit + fixed };
}

export function valueTrade(trade, rawPrice, at, costs) {
  const exitPrice = executionPrice(rawPrice, -trade.direction, costs);
  const fees = trade.size * (variableFee(trade.entryPrice, costs) + variableFee(exitPrice, costs)) + 2 * costs.commissionFixed;
  const nights = Math.max(0, Math.floor(at / DAY) - Math.floor(trade.entryAt / DAY));
  const overnight = nights * trade.size * trade.entryPrice * costs.overnightBps / 10_000;
  const gross = trade.direction * trade.size * (rawPrice - trade.entryRaw);
  const friction = gross - trade.direction * trade.size * (exitPrice - trade.entryPrice);
  const net = gross - friction - fees - overnight;
  return { exitPrice, exitRaw: rawPrice, exitAt: at, fees, overnight, nights, friction, gross, net, r: net / trade.initialRisk };
}

function outcomes(trades) {
  let wins = 0, losses = 0, grossWin = 0, grossLoss = 0, r = 0;
  let streakWins = 0, streakLosses = 0, maxWins = 0, maxLosses = 0;
  for (const trade of trades) {
    if (trade.net > 0) { wins++; grossWin += trade.net; streakWins++; } else streakWins = 0;
    if (trade.net < 0) { losses++; grossLoss -= trade.net; streakLosses++; } else streakLosses = 0;
    maxWins = Math.max(maxWins, streakWins);
    maxLosses = Math.max(maxLosses, streakLosses);
    r += trade.r;
  }
  const count = trades.length, net = grossWin - grossLoss;
  return { count, wins, losses, grossWin, grossLoss, net, winRate: count ? wins / count * 100 : null,
    profitFactor: grossLoss ? grossWin / grossLoss : null, expectancy: count ? net / count : null,
    meanR: count ? r / count : null, maxWins, maxLosses, insufficient: count < 30 };
}

export function performance(initial, equity, trades, openPositions = 0, { groups = true } = {}) {
  let peak = initial, maxDrawdown = 0, maxDrawdownPercent = 0;
  for (const point of equity) {
    peak = Math.max(peak, point.capital);
    maxDrawdown = Math.max(maxDrawdown, peak - point.capital);
    maxDrawdownPercent = Math.max(maxDrawdownPercent, (peak - point.capital) / peak * 100);
  }
  const final = equity.at(-1)?.capital ?? initial;
  const grouped = {};
  if (groups) for (const key of ['strategy', 'instrument', 'regime']) {
    const group = new Map();
    for (const trade of trades) {
      if (!group.has(trade[key])) group.set(trade[key], []);
      group.get(trade[key]).push(trade);
    }
    grouped[key] = Object.fromEntries([...group].map(([value, rows]) => [value, outcomes(rows)]));
  }
  return { ...outcomes(trades), initial, final, profit: final - initial, returnPercent: (final / initial - 1) * 100,
    maxDrawdown, maxDrawdownPercent, openPositions, grouped };
}

export function resultsCsv(report) {
  const columns = ['variant', 'capitalProfile', 'labScenario', 'currency', 'strategy', 'instrument', 'frame', 'regime', 'direction', 'entryAt', 'exitAt', 'entryRaw', 'entryPrice',
    'initialStop', 'exitRaw', 'exitPrice', 'size', 'lots', 'margin', 'riskBudget', 'initialRisk',
    'entrySpreadTicks', 'exitSpreadTicks', 'entryRate', 'exitRate', 'gross', 'friction', 'fees', 'overnight', 'net', 'r', 'reason',
    'partials', 'strategyVersion', 'signalAt', 'signalCandleAt', 'signalReference', 'score', 'contributions', 'signalATR', 'entryATR',
    'entrySession', 'entryRegime', 'durationMinutes', 'mfe', 'mae', 'mfeR', 'maeR',
    'setupId', 'target', 'finalTargetLabel', 'exitStop', 'marginUtilizationAtEntry', 'mfeCandleAt', 'management', 'scenarioKey', 'segment', 'managementEvents', 'fromUtc', 'toUtc', 'entryNATR', 'entryVolatilityPercentile', 'initialStopDistance', 'initialStopATR', 'status', 'markAt', 'markPrice', 'markNet', 'gapFrom', 'gapTo', 'gapDetectedAt'];
  const quote = value => '"' + String(value ?? '').replaceAll('"', '""') + '"';
  return [columns.join(','), ...report.flatMap(({ variant, capitalProfile, labLabel, currency, scenarioKey, segment, start, end, trades = [], openTrades = [] }) => [...trades, ...openTrades].map(trade => {
    const row = { variant, capitalProfile, labScenario: labLabel, scenarioKey, segment,
      fromUtc: Number.isFinite(start) ? new Date(start).toISOString() : null,
      toUtc: Number.isFinite(end) ? new Date(end).toISOString() : null, currency: currency ?? 'USD', status: 'closed', ...trade,
      entrySpreadTicks: trade.spec?.spreadTicks, entryRate: trade.spec?.quoteToEur,
      contributions: trade.contributions ? JSON.stringify(trade.contributions) : null,
      managementEvents: trade.managementEvents?.length ? JSON.stringify(trade.managementEvents) : null,
      partials: trade.partials?.length ? JSON.stringify(trade.partials) : null };
    for (const key of ['entryAt', 'exitAt', 'signalAt', 'signalCandleAt', 'mfeCandleAt', 'markAt', 'gapFrom', 'gapTo', 'gapDetectedAt']) {
      if (row[key] != null) row[key] = new Date(row[key]).toISOString();
    }
    return columns.map(key => quote(row[key])).join(',');
  }))].join('\r\n') + '\r\n';
}
