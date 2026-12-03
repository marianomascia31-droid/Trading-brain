import { ema, rsi, atr } from './indicators.js';

export const WARMUP = 64;
export const WINDOW = 300;
export const baseline = {
  version: 'v2-baseline/3.1',
  warmup: WARMUP,
  evaluate(input) {
    const bars = input.slice(-WINDOW);
    if (bars.length < WARMUP) return null;
    const closes = bars.map(bar => bar.c);
    const fast = ema(closes, 20), slow = ema(closes, 50), momentum = rsi(closes), ranges = atr(bars);
    const i = bars.length - 1, close = closes[i], volatility = ranges[i];
    const average = ranges.slice(i - 50, i).reduce((sum, value) => sum + value, 0) / 50;
    if (!Number.isFinite(volatility) || !Number.isFinite(average) || volatility <= 0 || average <= 0) return null;
    const tail = bars.slice(i - 10, i);
    const high = Math.max(...tail.map(bar => bar.h)), low = Math.min(...tail.map(bar => bar.l));
    const rate = momentum[i], previousRate = momentum[i - 1];
    const score = direction => {
      const pullback = bars.slice(i - 4).some((bar, k) =>
        direction > 0 ? bar.l <= fast[i - 4 + k] : bar.h >= fast[i - 4 + k]);
      const checks = [
        [25, 'Trend (EMA20/50)', direction * (fast[i] - slow[i]) > 0 && direction * (close - slow[i]) > 0],
        [25, 'Pullback su EMA20', pullback && direction * (close - fast[i]) > 0],
        [20, 'Conferma RSI', direction > 0 ? rate > 50 && rate < 70 && rate > previousRate : rate < 50 && rate > 30 && rate < previousRate],
        [20, 'Breakout su 10 barre', direction > 0 ? close > high : close < low],
        [10, 'Volatilità entro soglia', volatility <= 1.6 * average]
      ];
      const contributions = checks.map(([weight, label, passed]) => ({ label, weight, points: passed ? weight : 0 }));
      return { direction, score: contributions.reduce((sum, item) => sum + item.points, 0), contributions };
    };
    return { buy: score(1), sell: score(-1), atr: volatility };
  }
};
export const strongest = result => result.buy.score >= result.sell.score ? result.buy : result.sell;
