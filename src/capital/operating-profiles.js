import { PROFILES } from './engine.js';
import { PROFILES as TIMEFRAME_PROFILES } from '../multi-timeframe/analysis.js';

export const OPERATING_PROFILES = Object.freeze({
  scalping: { name: 'Scalping', timeframes: 'scalping', risk: 'moderate' },
  'aggressive-scalping': { name: 'Scalping aggressivo', timeframes: 'scalping', risk: 'scalping' },
  intraday: { name: 'Intraday', timeframes: 'intraday', risk: 'moderate' },
  custom: { name: 'Personalizzato', timeframes: 'intraday', risk: 'custom' }
});

export function operatingProfile(id, override = {}) {
  if (!Object.hasOwn(OPERATING_PROFILES, id)) throw new RangeError('Profilo operativo sconosciuto');
  const { timeframes, risk } = { ...OPERATING_PROFILES[id], ...override };
  if (!Object.hasOwn(TIMEFRAME_PROFILES, timeframes) || !Object.hasOwn(PROFILES, risk)) throw new RangeError('Impostazioni profilo non valide');
  return { id, timeframes, risk };
}

export function applyOperatingProfile(root, id, options, at) {
  const profile = operatingProfile(id, options);
  (root.operatingProfiles ??= {})[id] = profile;
  root.operatingProfile = id;
  if (root.paperCapital) root.paperCapital.settings.profile = profile.risk;
  if ((root.multiProfile ?? 'intraday') !== profile.timeframes) {
    root.multiProfile = profile.timeframes;
    root.decisionSince = at;
    root.decisions = {};
    root.radar = {};
  }
  return profile;
}
