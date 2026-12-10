import { rewardRisk } from './strategies/risk.js';

export function fillEntry(position, bar) {
  position.status = 'open';
  position.entry = { price: bar.o, at: bar.t };
  const plan = position.risk;
  position.stop = plan?.stop ?? bar.o - position.direction * 1.5 * position.atr;
  position.target = plan?.target ?? bar.o + position.direction * 3 * position.atr;
  if (plan) {
    position.executionRR = rewardRisk(position.direction, bar.o, position.stop, position.target);
    if (position.executionRR === null || position.executionRR + (plan.rrTolerance ?? 0) < plan.minimumRR ||
        position.direction * (bar.o - plan.anchor) <= 0) {
      position.status = 'cancelled';
      position.cancelReason = 'Gap o rapporto rischio/rendimento non idoneo all’apertura teorica';
      position.entry = null;
      return;
    }
  }
  if (position.stop <= 0 || position.target <= 0 ||
      !Number.isFinite(position.stop) || !Number.isFinite(position.target)) {
    position.status = 'cancelled';
    position.cancelReason = 'Livelli teorici fuori dominio';
    position.entry = null;
  }
}
export function applyPendingRisk(position, bar, decisionDelay = 0) {
  const targetUpdate = position.risk?.pendingTarget;
  if (targetUpdate && bar.t >= targetUpdate.observedAt + decisionDelay) {
    position.target = targetUpdate.price;
    delete position.risk.pendingTarget;
  }
  const trail = position.risk?.pendingTrail;
  if (trail && bar.t >= trail.observedAt + decisionDelay) {
    position.stop = position.direction > 0 ? Math.max(position.stop, trail.price) : Math.min(position.stop, trail.price);
    delete position.risk.pendingTrail;
  }
}
export function protectiveExit(position, bar, scheduled, decisionDelay = 0) {
  applyPendingRisk(position, bar, decisionDelay);
  const { direction, stop, target } = position;
  const long = direction > 0;
  if (long ? bar.o <= stop : bar.o >= stop) return { price: bar.o, reason: 'STOP_GAP', at: bar.t };
  if (long ? bar.o >= target : bar.o <= target) return { price: target, reason: 'TARGET_GAP', at: bar.t };
  if (position.exitIntent && bar.t >= position.exitIntent.observedAt + decisionDelay) {
    return { price: bar.o, reason: position.exitIntent.reason ?? 'SCORE_OPPOSTO', at: bar.t };
  }
  if (scheduled) return { price: bar.o, reason: scheduled, at: bar.t };
  const stopped = long ? bar.l <= stop : bar.h >= stop;
  const reached = long ? bar.h >= target : bar.l <= target;
  if (stopped) return { price: stop, reason: reached ? 'STOP_AMBIGUO' : 'STOP', at: null };
  return reached ? { price: target, reason: 'TARGET', at: null } : null;
}
