import { capitalSettings } from '../capital/engine.js';
import { GLOBAL_AUDIT_LAB, ORIGINAL_RISK_LAB } from './lab.js';
import { FUSION } from '../institutional/decision.js';

export const QUICK_FUSION = Object.freeze({
  instrument: 'XAU/USD', frame: 'M5', profile: 'scalping', variant: FUSION,
  fusionMode: 'structure', lab: 'fusion', source: 'twelve',
  start: '2026-11-19', end: '2026-12-04', capitalModel: 'advanced'
});

export const quickFusionCapital = () => capitalSettings({
  initial: 1_000, mode: 'percent', profile: 'aggressive', profiles: { aggressive: 3 }, compound: true,
  brokers: { [QUICK_FUSION.instrument]: {
    leverage: 20, contractSize: 100, minLot: .01, lotStep: .01, tickSize: .01,
    tickValue: 0, quoteToEur: .87, spreadTicks: 20, commissionPerLot: 3, slippageTicks: 5
  } },
  daily: { target: 50, lossLimit: 60 }
});

export const QUICK_MOMENTUM = Object.freeze({
  instrument: 'XAU/USD', frame: 'M5', profile: 'scalping', variant: 'baseline',
  lab: 'momentum', source: 'twelve', capitalModel: 'advanced', threshold: '80'
});

export const quickMomentumCapital = () => {
  const model = quickFusionCapital();
  return capitalSettings({ ...model, daily: {}, marginLimitPercent: 70 });
};

export const QUICK_ORIGINAL_RISK = Object.freeze({ ...QUICK_MOMENTUM, lab: ORIGINAL_RISK_LAB });

export const QUICK_ORIGINAL_HOLDOUT = Object.freeze({
  ...QUICK_ORIGINAL_RISK, start: '2026-09-21', evaluationStart: '2026-10-05', end: '2026-11-18', validation: 'holdout'
});

export const QUICK_GLOBAL_AUDIT = Object.freeze({ ...QUICK_ORIGINAL_HOLDOUT, lab: GLOBAL_AUDIT_LAB });
