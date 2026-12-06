export const DEFAULT_RISK = Object.freeze({ atrMargin: 0.25, minimumRR: 1.5, minimumScore: 70, trailingATR: 0 });
export function riskSettings(options = {}) {
  const { atrMargin, minimumRR, minimumScore, trailingATR } = { ...DEFAULT_RISK, ...options };
  if (![atrMargin, minimumRR, minimumScore, trailingATR].every(Number.isFinite) ||
      atrMargin < 0 || atrMargin > 3 || minimumRR < 1 || minimumRR > 10 ||
      minimumScore < 0 || minimumScore > 100 || trailingATR < 0 || trailingATR > 10) {
    throw new RangeError('Parametri di rischio sperimentale non validi');
  }
  return { atrMargin, minimumRR, minimumScore, trailingATR };
}

export function rewardRisk(direction, reference, stop, target) {
  if (![reference, stop, target].every(value => Number.isFinite(value) && value > 0) || ![1, -1].includes(direction)) return null;
  const risk = direction * (reference - stop), reward = direction * (target - reference);
  return risk > 0 && reward > 0 ? reward / risk : null;
}

export function assessStructuralRisk({ direction, reference, anchor, targets, atr, settings }) {
  if (!(Number.isFinite(atr) && atr > 0)) return { reason: 'ATR non utilizzabile per lo stop' };
  if (!Number.isFinite(anchor)) return { reason: 'Livello di difesa assente' };
  if (direction * (reference - anchor) < 0) return { reason: 'Livello di difesa oltre il riferimento' };
  const relevant = targets.filter(price => Number.isFinite(price) && direction * (price - reference) > 0);
  const target = direction > 0 ? Math.min(...relevant) : Math.max(...relevant);
  if (!Number.isFinite(target)) return { reason: 'Nessun target strutturale oltre il riferimento' };
  const stop = anchor - direction * settings.atrMargin * atr;
  const rr = rewardRisk(direction, reference, stop, target);
  if (rr === null) return { reason: 'Distanza al target o allo stop non positiva' };
  if (rr < settings.minimumRR) return { reason: 'Il primo target strutturale non raggiunge il rapporto R/R minimo', rr };
  return { risk: { anchor, stop, target, rr, minimumRR: settings.minimumRR, trailingATR: settings.trailingATR } };
}

export function structuralRisk(input) {
  return assessStructuralRisk(input).risk ?? null;
}

export function updateRiskAtClose(position, bar, observedAt, snapshot, { timely, reliable }) {
  if (!reliable) return;
  const { risk, direction } = position;
  if (!position.exitIntent && direction * (bar.c - risk.anchor) < 0) {
    position.exitIntent = { reason: 'INVALIDAZIONE_STRUTTURALE', reference: bar.c, observedAt };
  }
  if (!position.exitIntent && timely) {
    const scenario = snapshot?.scenario?.type;
    const opposite = direction > 0 ? 'bearish' : 'bullish';
    const adverse = snapshot && snapshot.observedAt <= observedAt && snapshot.frames[position.frame]?.data.lastCloseAt === bar.end &&
      !snapshot.confluence.missing.length && [opposite + 'Continuation', opposite + 'Pullback'].includes(scenario);
    const previous = position.adverseScenario;
    position.adverseScenario = adverse ? { scenario, candleAt: bar.t } : null;
    if (adverse && previous?.scenario === scenario && previous.candleAt === risk.previousCandleAt) {
      position.exitIntent = { reason: 'CAMBIO_SCENARIO', reference: bar.c, observedAt };
    }
  }
  risk.previousCandleAt = bar.t;
  if (timely && risk.trailingATR > 0) {
    const candidate = bar.c - direction * risk.trailingATR * position.atr;
    const currentStop = risk.pendingTrail?.price ?? position.stop;
    if (candidate > 0 && direction * (candidate - currentStop) > 0 && direction * (position.target - candidate) > 0) {
      risk.pendingTrail = { price: candidate, observedAt };
    }
  }
}
