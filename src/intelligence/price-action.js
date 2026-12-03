export function inspectPriceAction(bar, previous, references, previousBreakouts, priorATR, observedAt) {
  const patterns = [];
  const add = (type, direction, details = {}) => patterns.push({
    id: [bar.t, type, direction].join(':'), type, direction, candleAt: bar.t,
    confirmedAt: bar.end, observedAt, ...details
  });
  const width = bar.h - bar.l, body = Math.abs(bar.c - bar.o);
  const bullish = bar.c > bar.o, bearish = bar.c < bar.o;
  if (width > 0) {
    if (priorATR > 0 && body >= 0.8 * priorATR && body / width >= 0.65) add('impulse', bullish ? 'up' : 'down');
    const top = bar.h - Math.max(bar.c, bar.o), bottom = Math.min(bar.c, bar.o) - bar.l;
    if (bottom / width >= 0.55 && top / width <= 0.25) add('rejection', 'up');
    if (top / width >= 0.55 && bottom / width <= 0.25) add('rejection', 'down');
  }
  if (!previous) return patterns;
  if (bar.h <= previous.h && bar.l >= previous.l && (bar.h < previous.h || bar.l > previous.l)) add('inside', 'neutral');
  if (bullish && previous.c < previous.o && bar.o <= previous.c && bar.c >= previous.o) add('engulfing', 'up');
  if (bearish && previous.c > previous.o && bar.o >= previous.c && bar.c <= previous.o) add('engulfing', 'down');
  for (const [direction, sign, wick, reference] of [
    ['up', 1, bar.h, references.high], ['down', -1, bar.l, references.low]
  ]) {
    if (reference == null || sign * (previous.c - reference) > 0) continue;
    if (sign * (bar.c - reference) > 0) add('breakout', direction, { reference });
    else if (sign * (wick - reference) > 0) add('sweep', direction, { reference });
  }
  for (const breakout of previousBreakouts) {
    if (breakout.direction === 'up' ? bar.c <= breakout.reference : bar.c >= breakout.reference) {
      add('falseBreakout', breakout.direction, { reference: breakout.reference, breakoutId: breakout.id });
    }
  }
  return patterns;
}
