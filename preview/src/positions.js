export function fillEntry(position, bar) {
  position.status = 'open';
  position.entry = { price: bar.o, at: bar.t };
  position.stop = bar.o - position.direction * 1.5 * position.atr;
  position.target = bar.o + position.direction * 3 * position.atr;
  if (position.stop <= 0 || position.target <= 0 ||
      !Number.isFinite(position.stop) || !Number.isFinite(position.target)) {
    position.status = 'cancelled';
    position.cancelReason = 'Livelli teorici fuori dominio';
    position.entry = null;
  }
}
export function protectiveExit(position, bar) {
  const { direction, stop, target } = position;
  const long = direction > 0;
  if (long ? bar.o <= stop : bar.o >= stop) return { price: bar.o, reason: 'STOP_GAP', at: bar.t };
  if (long ? bar.o >= target : bar.o <= target) return { price: target, reason: 'TARGET_GAP', at: bar.t };
  if (position.exitIntent && bar.t >= position.exitIntent.observedAt) {
    return { price: bar.o, reason: 'SCORE_OPPOSTO', at: bar.t };
  }
  const stopped = long ? bar.l <= stop : bar.h >= stop;
  const reached = long ? bar.h >= target : bar.l <= target;
  if (stopped) return { price: stop, reason: reached ? 'STOP_AMBIGUO' : 'STOP', at: null };
  return reached ? { price: target, reason: 'TARGET', at: null } : null;
}
