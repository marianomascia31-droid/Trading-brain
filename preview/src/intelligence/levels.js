const LOOKBACK = 180;

export function measureLevels(bars, structure, sessions, atr, toleranceATR = 0.3) {
  const current = bars.at(-1);
  if (!current) return { supports: [], resistances: [], previousHigh: null, previousLow: null, tolerance: null };
  const recent = bars.slice(-LOOKBACK);
  const window = bars.slice(-21, -1);
  const previousHigh = window.length ? Math.max(...window.map(bar => bar.h)) : null;
  const previousLow = window.length ? Math.min(...window.map(bar => bar.l)) : null;
  const tolerance = atr > 0 ? atr * toleranceATR : 0;
  const candidates = new Map();
  for (const scale of [structure.internal, structure.external]) {
    for (const swing of scale.swings) {
      if (swing.pivotAt < recent[0].t) continue;
      const key = swing.side + ':' + swing.pivotAt;
      if (!candidates.has(key)) candidates.set(key, {
        price: swing.price, side: swing.side, at: swing.confirmedAt, source: 'swing'
      });
    }
  }
  const addRange = (range, source) => {
    if (!range?.complete) return;
    candidates.set(source + ':high', { price: range.high, side: 'high', at: range.end, source });
    candidates.set(source + ':low', { price: range.low, side: 'low', at: range.end, source });
  };
  addRange(sessions.previousTradingDay, 'giornata precedente');
  for (const named of sessions.named) addRange(named.latestCompleted, named.label);
  const sorted = [...candidates.values()].sort((a, b) => a.price - b.price);
  const groups = [];
  for (const anchor of sorted) {
    const last = groups.at(-1);
    if (last && anchor.price - last[0].price <= tolerance) last.push(anchor);
    else groups.push([anchor]);
  }
  const levels = groups.map(group => {
    const price = group.reduce((sum, item) => sum + item.price, 0) / group.length;
    const since = Math.min(...group.map(item => item.at));
    // Evaluate each anchor only after its own confirmation; count contact episodes, not candles.
    let tests = 0, touching = false, lastTestAt = null;
    for (const bar of recent) {
      const match = group.some(item => bar.t >= item.at && bar.l <= item.price + tolerance && bar.h >= item.price - tolerance);
      if (match && !touching) tests++;
      if (match) lastTestAt = bar.end;
      touching = match;
    }
    const distance = Math.abs(price - current.c);
    const ageBars = recent.filter(bar => bar.t >= since).length;
    const sources = [...new Set(group.map(item => item.source))];
    const strength = Math.min(100, 15 + Math.min(tests, 5) * 12 + Math.min(group.length - 1, 3) * 5 +
      (ageBars <= 30 ? 10 : 0));
    return { price, type: price < current.c || (price === current.c && group[0].side === 'low') ? 'support' : 'resistance',
      tests, lastTestAt, ageBars, ageMs: current.end - since, firstConfirmedAt: since, distance,
      distanceATR: atr > 0 ? distance / atr : null, strength, sources, anchors: group.length };
  });
  levels.sort((a, b) => a.distance - b.distance || b.strength - a.strength);
  return { supports: levels.filter(item => item.type === 'support'), resistances: levels.filter(item => item.type === 'resistance'),
    previousHigh, previousLow, tolerance };
}
