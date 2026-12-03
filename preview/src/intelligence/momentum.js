import { ema, rsi } from '../indicators.js';

export function directionalMovement(bars, period = 14) {
  let tr = 0, plus = 0, minus = 0, dxSum = 0, adx = null;
  return bars.map((bar, i) => {
    if (!i) return null;
    const prev = bars[i - 1];
    const up = bar.h - prev.h, down = prev.l - bar.l;
    const range = Math.max(bar.h - bar.l, Math.abs(bar.h - prev.c), Math.abs(bar.l - prev.c));
    const dmPlus = up > 0 && up > down ? up : 0;
    const dmMinus = down > 0 && down > up ? down : 0;
    const decay = i > period ? 1 - 1 / period : 1;
    tr = tr * decay + range;
    plus = plus * decay + dmPlus;
    minus = minus * decay + dmMinus;
    if (i < period) return null;
    const plusDI = tr ? 100 * (plus / tr) : 0;
    const minusDI = tr ? 100 * (minus / tr) : 0;
    const sum = plusDI + minusDI;
    const dx = sum ? 100 * Math.abs(plusDI - minusDI) / sum : 0;
    if (i < 2 * period) {
      dxSum += dx;
      if (i === 2 * period - 1) adx = dxSum / period;
    } else adx += (dx - adx) / period;
    return { plusDI, minusDI, dx, adx };
  });
}

export function measureMomentum(bars) {
  const closes = bars.map(bar => bar.c), current = closes.at(-1);
  const dmi = directionalMovement(bars);
  const { plusDI = null, minusDI = null, adx = null } = dmi.at(-1) ?? {};
  const pastADX = dmi.at(-6)?.adx ?? null;
  const rocAt = offset => closes.length > 10 + offset
    ? 100 * (closes.at(-1 - offset) / closes.at(-11 - offset) - 1) : null;
  const roc = rocAt(0), previousROC = rocAt(5);
  const slope = period => {
    if (closes.length < period + 5) return null;
    const line = ema(closes, period);
    return 100 * (line.at(-1) / line.at(-6) - 1) / 5;
  };
  const path = closes.slice(-21).reduce((sum, value, i, values) => i ? sum + Math.abs(value - values[i - 1]) : 0, 0);
  const efficiency = closes.length < 21 ? null : path ? Math.abs(current - closes.at(-21)) / path : 0;
  const direction = plusDI === null || plusDI === minusDI ? 'neutral' : plusDI > minusDI ? 'up' : 'down';
  const weakening = adx === null || pastADX === null || roc === null || previousROC === null || direction === 'neutral' ? null :
    adx < pastADX && (direction === 'up' ? roc < previousROC : roc > previousROC);
  return { adx, plusDI, minusDI, rsi: rsi(closes).at(-1) ?? null, ema20Slope: slope(20), ema50Slope: slope(50),
    roc, efficiency, direction, directionalStrength: adx, weakening };
}
