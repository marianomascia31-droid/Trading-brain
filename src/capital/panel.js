import { brokerParameters } from './broker-inputs.js';
import { capitalSettings, DEFAULT_BROKER, PROFILES, SIZING_MODES } from './engine.js';
import { DAILY_TARGETS } from './daily.js';

const brokerLabels = {
  leverage: 'Leva (es. 20 per 1:20)', contractSize: 'Unità per lotto', marginCap: 'Tetto margine € (0 = capitale)',
  minLot: 'Lotto minimo', lotStep: 'Incremento lotto', tickSize: 'Dimensione tick',
  tickValue: 'Valore tick per lotto, valuta quotata (0 = calcolato)',
  quoteToEur: 'Euro per unità di valuta quotata', spreadTicks: 'Spread totale (tick)',
  commissionPerLot: 'Commissione € / lotto / lato', slippageTicks: 'Slippage per lato (tick)',
  overnightBps: 'Costo overnight per notte (bps)'
};
export function createCapitalFields(container) {
  const fields = {};
  let commissionQuotePerLot = null;
  function group(title) {
    const fieldset = document.createElement('fieldset');
    const legend = document.createElement('legend');
    legend.textContent = title;
    fieldset.append(legend);
    container.append(fieldset);
    return fieldset;
  }
  function field(parent, id, label, type, choices) {
    const wrapper = document.createElement('label');
    const caption = document.createElement('span');
    caption.textContent = label;
    const input = document.createElement(choices ? 'select' : 'input');
    if (choices) {
      for (const [value, name] of choices) input.add(new Option(name, value));
    } else {
      input.type = type;
      if (type === 'number') { input.step = 'any'; input.inputMode = 'decimal'; }
    }
    wrapper.append(caption, input);
    parent.append(wrapper);
    fields[id] = input;
    return input;
  }
  const account = group('Conto e dimensionamento');
  const initial = field(account, 'initial', 'Capitale iniziale €', 'number');
  const presets = field(account, 'initialPreset', 'Preset capitale', null,
    [['', 'Personalizzato'], ...[250, 500, 1000].map(value => [value, value + ' €'])]);
  presets.onchange = () => { if (presets.value) initial.value = presets.value; };
  initial.oninput = () => { presets.value = [250, 500, 1000].includes(Number(initial.value)) ? initial.value : ''; };
  field(account, 'mode', 'Dimensionamento', null, Object.entries(SIZING_MODES));
  field(account, 'profile', 'Profilo', null, Object.entries(PROFILES).map(([id, value]) => [id, value.name]));
  field(account, 'cashRisk', 'Rischio fisso / tetto automatico €', 'number');
  field(account, 'marginLimitPercent', 'Limite margine (% del collaterale, 0 = disattivato)', 'number');
  field(account, 'fixedLots', 'Lotto fisso', 'number');
  field(account, 'compound', 'Capitalizzazione composta', 'checkbox');
  const rates = group('Rischio per profilo (%)');
  for (const [id, { name }] of Object.entries(PROFILES)) field(rates, 'rate-' + id, name, 'number');
  const broker = group('Specifiche dello strumento');
  for (const [id, label] of Object.entries(brokerLabels)) field(broker, id, label, 'number');
  fields.commissionPerLot.addEventListener('input', () => { commissionQuotePerLot = null; });
  const daily = group('Limiti giornalieri · Europe/Rome');
  const target = field(daily, 'target', 'Obiettivo € (0 = disattivato)', 'number');
  const targets = field(daily, 'targetPreset', 'Preset obiettivo', null,
    [['', 'Personalizzato'], ...DAILY_TARGETS.map(value => [value, value + ' €'])]);
  targets.onchange = () => { if (targets.value) target.value = targets.value; };
  target.oninput = () => { targets.value = DAILY_TARGETS.includes(Number(target.value)) ? target.value : ''; };
  field(daily, 'lossLimit', 'Perdita massima € (0 = disattivata)', 'number');
  field(daily, 'maxTrades', 'Numero massimo di ingressi (0 = illimitato)', 'number');
  field(daily, 'stopAtTarget', 'Sospendi nuovi ingressi al raggiungimento dell’obiettivo', 'checkbox');
  const number = id => fields[id].value === '' ? NaN : Number(fields[id].value);
  function load(settings = capitalSettings(), instrument, locked = false) {
    commissionQuotePerLot = settings.brokers[instrument]?.commissionQuotePerLot ?? null;
    const { initial, mode, profile, cashRisk, fixedLots, marginLimitPercent = 0, compound, profiles, brokers, daily } = settings;
    for (const [key, value] of Object.entries({ initial, mode, profile, cashRisk, fixedLots, marginLimitPercent,
      ...DEFAULT_BROKER, ...brokers[instrument], ...daily })) fields[key].value = value;
    for (const [id, value] of Object.entries({ ...capitalSettings().profiles, ...profiles })) fields['rate-' + id].value = value;
    fields.compound.checked = compound !== false;
    fields.stopAtTarget.checked = daily.stopAtTarget;
    fields.initial.disabled = fields.initialPreset.disabled = locked;
    fields.initial.oninput();
    fields.target.oninput();
  }
  function read(instrument, brokers = {}) {
    return capitalSettings({
      initial: number('initial'), mode: fields.mode.value, profile: fields.profile.value,
      cashRisk: number('cashRisk'), marginLimitPercent: number('marginLimitPercent'), fixedLots: number('fixedLots'), compound: fields.compound.checked,
      profiles: Object.fromEntries(Object.keys(PROFILES).map(id => [id, number('rate-' + id)])),
      daily: { target: number('target'), lossLimit: number('lossLimit'), maxTrades: number('maxTrades'),
        stopAtTarget: fields.stopAtTarget.checked },
      brokers: { ...brokers, [instrument]: { ...Object.fromEntries(Object.keys(brokerLabels).map(key => [key, number(key)])),
        ...(commissionQuotePerLot != null ? { commissionQuotePerLot } : {}) } }
    });
  }
  function applyBroker(spec, quote, fx, options) {
    const result = brokerParameters(spec, quote, fx, options);
    for (const [key, value] of Object.entries(result.values)) fields[key].value = value;
    commissionQuotePerLot = result.commissionQuotePerLot;
    if (commissionQuotePerLot != null && number('quoteToEur') > 0) fields.commissionPerLot.value = commissionQuotePerLot * number('quoteToEur');
    if (commissionQuotePerLot == null && number('commissionPerLot') === 0) fields.commissionPerLot.value = '';
    return result;
  }
  function applyHistoricalRate(rate) {
    fields.quoteToEur.value = rate;
    if (commissionQuotePerLot != null) fields.commissionPerLot.value = commissionQuotePerLot * rate;
  }
  load();
  return { load, read, applyBroker, applyHistoricalRate };
}
