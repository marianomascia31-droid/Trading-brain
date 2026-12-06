export const INTERMARKET = Object.freeze({
  gold: { symbol: 'XAU/USD', type: 'metallo spot' }, eurusd: { symbol: 'EUR/USD', type: 'forex spot' },
  nasdaq: { symbol: 'QQQ', type: 'ETF · proxy informativo Nasdaq 100' },
  sp500: { symbol: 'SPY', type: 'ETF · proxy informativo S&P 500' },
  us30: { symbol: null, type: 'Indice o CFD da identificare' }, dax: { symbol: null, type: 'Indice o CFD da identificare' },
  dollar: { symbol: null, type: 'Indice del dollaro' }, yields: { symbol: null, type: 'Rendimento obbligazionario' }
});

export function compareReturns(left, right, asOf, { window = 30, minimum = 10 } = {}) {
  if (!Number.isFinite(asOf) || !Number.isInteger(window) || !Number.isInteger(minimum) || minimum < 3 || window < minimum || window > 500) {
    throw new RangeError('Finestra intermarket non valida');
  }
  function returns(rows) {
    const known = rows.filter(bar => !bar.provisional && !bar.displayOnly && bar.end <= asOf &&
      (bar.availableAt ?? bar.end) <= asOf && Number.isFinite(bar.c) && bar.c > 0);
    const result = new Map();
    for (let i = 1; i < known.length; i++) {
      const current = known[i], previous = known[i - 1];
      if (current.t === previous.end) result.set(previous.end + '|' + current.end, Math.log(current.c / previous.c));
    }
    return result;
  }
  const a = returns(left), b = returns(right);
  const values = [...a].filter(([key]) => b.has(key)).slice(-window).map(([key, value]) => [value, b.get(key)]);
  if (values.length < minimum) return { status: 'insufficient', samples: values.length, correlation: null, divergence: null };
  const average = index => values.reduce((sum, item) => sum + item[index], 0) / values.length;
  const ax = average(0), bx = average(1);
  let aa = 0, bb = 0, ab = 0;
  for (const [x, y] of values) { aa += (x - ax) ** 2; bb += (y - bx) ** 2; ab += (x - ax) * (y - bx); }
  const denominator = Math.sqrt(aa * bb);
  return { status: denominator > 0 ? 'ready' : 'flat', samples: values.length,
    correlation: denominator > 0 ? Math.max(-1, Math.min(1, ab / denominator)) : null,
    divergence: values.at(-1)[0] * values.at(-1)[1] < 0, latestReturns: values.at(-1) };
}

const macroNumber = value => Number.isFinite(value) ? value : null;
export function macroSnapshot(rows, asOf) {
  return rows.filter(row => typeof row.id === 'string' && Number.isFinite(row.scheduledAt) &&
    Number.isFinite(row.knownAt) && row.knownAt <= asOf).map(row => {
    const releases = (row.releases ?? []).filter(item => Number.isFinite(item.at) && item.at >= row.scheduledAt && item.at <= asOf)
      .sort((a, b) => a.at - b.at).map(item => ({ at: item.at, actual: macroNumber(item.actual) }));
    return { id: row.id, name: String(row.name ?? row.id), country: String(row.country ?? ''),
      currency: String(row.currency ?? ''), importance: String(row.importance ?? ''),
      scheduledAt: row.scheduledAt, knownAt: row.knownAt,
      previous: (row.previousKnownAt ?? row.knownAt) <= asOf ? macroNumber(row.previous) : null,
      consensus: (row.consensusKnownAt ?? row.knownAt) <= asOf ? macroNumber(row.consensus) : null, actual: releases.at(-1)?.actual ?? null, revisions: releases };
  });
}
export function calendarAdapter(provider) {
  return {
    async read(query) {
      if (!provider?.read) return { status: 'unavailable', events: [] };
      const rows = await provider.read(query);
      if (!Array.isArray(rows)) throw new TypeError('Risposta calendario economico non valida');
      return { status: 'ready', events: macroSnapshot(rows, query.asOf) };
    }
  };
}
export function macroAssessment(snapshot, at, { currencies = ['USD'], before = 15, after = 15, required = false } = {}) {
  if (![before, after].every(value => Number.isFinite(value) && value >= 0)) throw new RangeError('Finestra macro non valida');
  if (snapshot?.status !== 'ready') return { available: false, blocked: required, alert: [], reason: 'Fonte macro indisponibile' };
  const near = snapshot.events.filter(row => row.knownAt <= at && currencies.includes(row.currency) && row.importance === 'high' &&
    at >= row.scheduledAt - before * 60_000 && at <= row.scheduledAt + after * 60_000);
  return { available: true, blocked: near.length > 0,
    alert: near.filter(row => row.scheduledAt > at), near,
    reason: near.length ? 'Finestra di esclusione macro' : 'Nessun evento rilevante nella finestra' };
}

export function reactionStudy(event, confirmed, asOf, minutes = 15) {
  const available = confirmed.filter(bar => !bar.provisional && !bar.displayOnly && bar.end <= asOf &&
    (bar.availableAt ?? bar.end) <= asOf && Number.isFinite(bar.c) && bar.c > 0);
  const before = available.findLast(bar => bar.end <= event.scheduledAt);
  const after = available.find(bar => bar.t >= event.scheduledAt && bar.end >= event.scheduledAt + minutes * 60_000);
  return before && after ? { from: before.end, to: after.end, logReturn: Math.log(after.c / before.c) } : null;
}

// cTrader remains read-only in this contract. The injected backend owns authentication and symbol mapping.
export const cTraderReadAdapter = client => ({
  available: Boolean(client?.readCandles),
  read: request => client?.readCandles ? client.readCandles(request) : Promise.reject(Error('Adattatore cTrader non collegato'))
});

const instant = value => Number.isFinite(value) ? value : typeof value === 'string' &&
  /(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? Date.parse(value) : NaN;
export function importCalendar(text) {
  const data = JSON.parse(text), source = data?.source?.trim();
  const from = instant(data?.coverage?.from), to = instant(data?.coverage?.to);
  if (!source || !Number.isFinite(from) || !Number.isFinite(to) || to <= from || !Array.isArray(data.events) ||
      data.events.length > 10_000) throw new RangeError('Origine, copertura e calendario documentati sono obbligatori');
  const ids = new Set();
  const events = data.events.map(row => {
    const scheduledAt = instant(row.scheduledAt), knownAt = instant(row.knownAt);
    if (typeof row.id !== 'string' || !row.id || ids.has(row.id) || !/^[A-Z]{3}$/.test(row.currency ?? '') ||
        !['high', 'medium', 'low'].includes(row.importance) || !Number.isFinite(knownAt) ||
        !Number.isFinite(scheduledAt) || scheduledAt < from || scheduledAt > to || knownAt > scheduledAt) {
      throw new RangeError('Evento macro non valido: identificativi, orari espliciti, valuta e importanza richiesti');
    }
    ids.add(row.id);
    const releases = (row.releases ?? []).map(item => {
      const at = instant(item.at);
      if (!Number.isFinite(at) || at < scheduledAt || !Number.isFinite(item.actual)) throw new RangeError('Pubblicazione macro non valida');
      return { at, actual: item.actual };
    }).sort((a, b) => a.at - b.at);
    if (releases.some((item, index) => index > 0 && releases[index - 1].at === item.at)) throw new RangeError('Revisioni macro simultanee');
    const consensusKnownAt = row.consensusKnownAt == null ? knownAt : instant(row.consensusKnownAt);
    const previousKnownAt = row.previousKnownAt == null ? knownAt : instant(row.previousKnownAt);
    if (![consensusKnownAt, previousKnownAt].every(Number.isFinite)) throw new RangeError('Disponibilità della stima macro non valida');
    return { ...row, scheduledAt, knownAt, releases, consensusKnownAt, previousKnownAt };
  });
  return { source, coverage: { from, to }, events };
}
export function importedCalendarAt(calendar, asOf) {
  if (!calendar || asOf < calendar.coverage.from || asOf > calendar.coverage.to) return { status: 'unavailable', events: [] };
  return { status: 'ready', source: calendar.source, events: macroSnapshot(calendar.events, asOf) };
}
