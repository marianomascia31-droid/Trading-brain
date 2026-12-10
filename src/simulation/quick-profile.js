import { capitalSettings, DEFAULT_BROKER } from '../capital/engine.js';
import { frames, instrumentFor } from '../market.js';
import { quickMomentumCapital } from './presets.js';

const DAY = frames.D1.ms;
const PROFILE_KEY = 'tb-simulation-profile-v1';
const RESULT_KEY = 'tb-simulation-result-summary-v1';
const COST_VERSION = 2;
const ESTIMATED_OVERNIGHT_BPS = 1;
const REVIEWED_END = Date.UTC(2026, 11, 5);
const date = ms => new Date(ms).toISOString().slice(0, 10);

export function quickProfile(value = {}) {
  const instrument = instrumentFor(value.instrument)?.id ?? 'XAU/USD';
  const fallback = quickMomentumCapital().brokers['XAU/USD'];
  const saved = value.capital?.brokers?.[instrument];
  const spec = value.costVersion !== COST_VERSION && saved?.commissionPerLot === 0 ?
    { ...saved, commissionPerLot: fallback.commissionPerLot, commissionQuotePerLot: null } : saved;
  const overnightBps = spec?.overnightBps === 0 && value.costVersion !== COST_VERSION ?
    ESTIMATED_OVERNIGHT_BPS : spec?.overnightBps ?? ESTIMATED_OVERNIGHT_BPS;
  const capital = capitalSettings({
    initial: 1000, marginLimitPercent: 50, ...value.capital,
    brokers: { [instrument]: { ...DEFAULT_BROKER, ...fallback, ...spec, overnightBps } }
  });
  const result = {
    instrument, capital, costVersion: COST_VERSION, frame: Object.hasOwn(frames, value.frame) ? value.frame : 'M5',
    profile: value.profile === 'intraday' ? 'intraday' : 'scalping',
    source: value.source === 'twelve' ? 'twelve' : 'ctrader',
    threshold: [70, 80, 90].includes(value.threshold) ? value.threshold : 80,
    fxMode: value.fxMode === 'estimate' ? 'estimate' : 'history',
    accepted: typeof value.accepted === 'string' ? value.accepted : ''
  };
  return result;
}

export function costFingerprint(profile) {
  const { brokers } = profile.capital;
  return JSON.stringify([COST_VERSION, profile.source, profile.instrument, profile.fxMode, brokers[profile.instrument]]);
}

export function loadQuickProfile(storage) {
  try { return quickProfile(JSON.parse(storage?.getItem(PROFILE_KEY)) ?? {}); }
  catch { return quickProfile(); }
}

export function saveQuickProfile(storage, profile) {
  storage.setItem(PROFILE_KEY, JSON.stringify(quickProfile(profile)));
}

export function quickPeriod({ holdout = false, now = Date.now(), observedUntil = REVIEWED_END } = {}) {
  const today = Math.floor(now / DAY) * DAY;
  if (!holdout) return { start: date(today - 14 * DAY), end: date(today - DAY), validation: '' };
  const cutoff = today - observedUntil >= 3 * DAY ? observedUntil : REVIEWED_END;
  const evaluationStart = Math.max(today - 21 * DAY, cutoff);
  if (today - evaluationStart < 3 * DAY) throw new RangeError('Lo storico successivo al campione già analizzato è ancora troppo breve.');
  return { start: date(Math.min(evaluationStart - 14 * DAY, Date.UTC(2026, 10, 5))),
    end: date(today - DAY), evaluationStart: date(evaluationStart), validation: 'holdout' };
}

export function lastQuickResult(storage, summary) {
  try {
    if (summary) storage?.setItem(RESULT_KEY, JSON.stringify(summary));
    const saved = JSON.parse(storage?.getItem(RESULT_KEY));
    return typeof saved?.label === 'string' && typeof saved?.instrument === 'string' &&
      [saved.end, saved.closed, saved.net].every(Number.isFinite) ? saved : null;
  } catch { return summary ?? null; }
}
