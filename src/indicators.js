export function ema(values, period) {
  const weight = 2 / (period + 1);
  let average;
  return values.map(value => {
    average = average === undefined ? value : value * weight + average * (1 - weight);
    return average;
  });
}

function wilder(values, period) {
  let total = 0;
  let average;
  return values.map((value, i) => {
    if (i < period) {
      total += value;
      if (i === period - 1) average = total / period;
    } else {
      average = (average * (period - 1) + value) / period;
    }
    return average ?? null;
  });
}

export function rsi(values, period = 14) {
  if (!values.length) return [];
  const moves = values.slice(1).map((value, i) => value - values[i]);
  const gains = wilder(moves.map(move => Math.max(0, move)), period);
  const losses = wilder(moves.map(move => Math.max(0, -move)), period);
  return [null, ...gains.map((gain, i) => {
    if (gain === null) return null;
    const loss = losses[i];
    return loss ? 100 - 100 / (1 + gain / loss) : gain ? 100 : 50;
  })];
}

export function atr(bars, period = 14) {
  return wilder(bars.map((bar, i) => {
    const previous = bars[i - 1]?.c;
    return i ? Math.max(bar.h - bar.l, Math.abs(bar.h - previous), Math.abs(bar.l - previous)) : bar.h - bar.l;
  }), period);
}
