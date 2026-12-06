export const ADAPTIVE_PRESETS = Object.freeze({
  challenge: { name: 'Prop Firm Challenge (simulazione)', abnormal: .5, drawdown: .5, countertrend: .5 },
  funded: { name: 'Funded (simulazione)', abnormal: .7, drawdown: .5, countertrend: .5 },
  custom: { name: 'Personalizzato', abnormal: 1, drawdown: 1, countertrend: 1 }
});
export function adaptiveSettings(options = {}) {
  const { preset = 'custom', enabled = false, drawdownAt = .05, maxSpreadTicks = 0 } = options;
  if (!Object.hasOwn(ADAPTIVE_PRESETS, preset) || !Number.isFinite(drawdownAt) || drawdownAt <= 0 || drawdownAt > 1 ||
      !Number.isFinite(maxSpreadTicks) || maxSpreadTicks < 0) throw new RangeError('Limiti adattivi non validi');
  const factors = Object.fromEntries(['abnormal', 'drawdown', 'countertrend'].map(key => {
    const value = options[key] ?? ADAPTIVE_PRESETS[preset][key];
    if (!Number.isFinite(value) || value <= 0 || value > 1) throw new RangeError('Il rischio adattivo può soltanto ridursi');
    return [key, value];
  }));
  return { preset, enabled: Boolean(enabled), drawdownAt, maxSpreadTicks, ...factors };
}
export function riskAdjustment(config, { abnormal = false, drawdown = 0, countertrend = false, spreadTicks } = {}) {
  const rules = adaptiveSettings(config);
  if (!rules.enabled) return { multiplier: 1, reasons: [] };
  if (rules.maxSpreadTicks > 0 && (!Number.isFinite(spreadTicks) || spreadTicks > rules.maxSpreadTicks)) {
    return { denied: 'Spread oltre il massimo configurato o non disponibile', multiplier: 0, reasons: [] };
  }
  const reasons = [];
  const factors = [[abnormal, 'abnormal', 'Volatilità anomala'], [drawdown >= rules.drawdownAt, 'drawdown', 'Drawdown'],
    [countertrend, 'countertrend', 'Setup controtrend']];
  let multiplier = 1;
  for (const [active, key, reason] of factors) {
    if (active && rules[key] < 1) { reasons.push(reason); multiplier = Math.min(multiplier, rules[key]); }
  }
  return { multiplier, reasons };
}
