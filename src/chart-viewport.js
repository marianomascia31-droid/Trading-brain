const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
export const CHART_LIMIT = 1200;

export function visibleCandles(bars, count, rightAt = null) {
  count = clamp(Math.round(count), 12, 180);
  let end = bars.length;
  if (rightAt !== null) {
    const next = bars.findIndex(bar => bar.t > rightAt);
    if (next >= 0) end = Math.max(1, next);
  }
  end = clamp(end, Math.min(bars.length, count), bars.length);
  return { start: Math.max(0, end - count), end, count, offset: Math.max(0, count - end) };
}

export function moveViewport(bars, current, { shift = 0, scale = 1, anchor = 0.5 } = {}) {
  const view = visibleCandles(bars, current.count, current.rightAt);
  const count = clamp(Math.round(view.count * scale), 12, 180);
  const adjustment = current.rightAt === null && anchor === 1 ? 0 : (count - view.count) * (1 - clamp(anchor, 0, 1));
  const end = clamp(Math.round(view.end + adjustment + shift), Math.min(count, bars.length), bars.length);
  return { count, rightAt: end < bars.length ? bars[end - 1]?.t ?? null : null };
}
