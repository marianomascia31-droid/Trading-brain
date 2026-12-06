import { capitalBudget, PROFILES } from './engine.js';

export const DEFAULT_RESEARCH = Object.freeze({ paths: 1000, horizon: 100, ruinFraction: 0.5, losses: 20, lossMultiple: 1 });
const BLOCK = 5, MIN_SAMPLE = 30;
export function researchSettings(options = {}) {
  const values = { ...DEFAULT_RESEARCH, ...options };
  const { paths, horizon, ruinFraction, losses, lossMultiple } = values;
  if (![paths, horizon, losses].every(Number.isSafeInteger) || paths < 100 || paths > 5000 ||
      horizon < 1 || horizon > 500 || losses < 1 || losses > 100 ||
      !Number.isFinite(ruinFraction) || ruinFraction <= 0 || ruinFraction >= 1 ||
      !Number.isFinite(lossMultiple) || lossMultiple <= 0 || lossMultiple > 20) {
    throw new RangeError('Configurazione stress test o simulazione rovina non valida');
  }
  return { paths, horizon, ruinFraction, losses, lossMultiple };
}

function randomGenerator() {
  let seed = 0x6d2b79f5;
  return limit => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 4294967296 * limit);
  };
}

export function riskResearch(trades, settings, options = {}, incomplete = false) {
  const config = researchSettings(options);
  const floor = settings.initial * config.ruinFraction;
  const fixedLots = settings.mode === 'lots';
  const unitRisks = trades.map(trade => trade.initialRisk).filter(value => value > 0).sort((a, b) => a - b);
  const typicalLotLoss = unitRisks[Math.floor(unitRisks.length / 2)] ?? null;
  const stress = [{ step: 0, equity: settings.initial }];
  if (!fixedLots || typicalLotLoss !== null) {
    for (let step = 1; step <= config.losses; step++) {
      const current = stress.at(-1).equity;
      const loss = config.lossMultiple * (fixedLots ? typicalLotLoss : capitalBudget(current, settings));
      stress.push({ step, equity: current - loss });
      if (current - loss <= 0) break;
    }
  }
  const normalized = trades.map(trade => fixedLots ? trade.net : trade.r).filter(Number.isFinite);
  const common = { config, floor, sample: normalized.length, block: BLOCK, stress,
    stressCrossed: stress.find(point => point.equity <= floor)?.step ?? null };
  if (incomplete || normalized.length < MIN_SAMPLE) {
    return { ...common, probability: null, reason: incomplete ?
      'Storico incompleto o posizione irrisolta' : 'Sono richieste almeno 30 operazioni chiuse' };
  }

  const mean = normalized.reduce((sum, item) => sum + item, 0) / normalized.length;
  const scenarios = Object.fromEntries([['observed', 1], ['reduced', 0.5], ['zero', 0]].map(([name, edge]) => {
    const randomIndex = randomGenerator();
    let ruined = 0;
    for (let i = 0; i < config.paths; i++) {
      let balance = settings.initial, first = 0;
      for (let j = 0; j < config.horizon; j++) {
        if (j % BLOCK === 0) first = randomIndex(normalized.length);
        const outcome = normalized[(first + j % BLOCK) % normalized.length] - mean * (1 - edge);
        balance += fixedLots ? outcome : outcome * capitalBudget(balance, settings);
        if (balance <= floor) { ruined++; break; }
      }
    }
    return [name, { edge, probability: ruined / config.paths, ruined }];
  }));
  return { ...common, ...scenarios.observed, scenarios, mean, reason: null };
}

export function capitalScenarios(settings) {
  const presets = Object.entries(PROFILES).filter(([id]) => id !== 'custom').map(([profile, preset]) => ({
    label: preset.name + ' · ' + preset.percent.toLocaleString('it-IT') + '%',
    settings: { ...settings, mode: 'percent', compound: true, profile, profiles: { ...settings.profiles, [profile]: preset.percent } }
  }));
  const percent = settings.profiles[settings.profile];
  return [...presets, { label: 'Configurazione scelta', settings },
    { label: 'Composto · ' + percent.toLocaleString('it-IT') + '%', settings: { ...settings, mode: 'percent', compound: true } },
    { label: 'Fisso equivalente', settings: { ...settings, mode: 'cash', cashRisk: settings.initial * percent / 100 } }];
}
