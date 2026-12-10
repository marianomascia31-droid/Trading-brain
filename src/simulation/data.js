import { ADAPTIVE_SELECTOR, MOMENTUM_FILTERS } from '../strategies/optimization.js';
import { MOMENTUM, isMomentum, requiresMomentumGuide } from '../momentum/variants.js';
import { brokerBarStatus, brokerNominalEnd, brokerWindows, isBrokerCoarse } from '../broker/calendar.js';
import { SETUPS } from '../institutional/setups.js';
import { FUSION } from '../institutional/decision.js';
import { STUDY_IDS } from '../price-action/modules.js';
import { normalizeOpeningMinutes } from '../price-action/opening-pulse.js';
import { strategyLabel, variantLabel } from '../strategies/names.js';
import { classifyFeedBars, frames, GRACE, MINUTE, parseTimestamp, sameBar } from '../market.js';
import { BASELINE_VARIANTS, isBaseline } from './baseline-variants.js';
import { resolveRoles } from '../multi-timeframe/analysis.js';

const DAY = 1440 * MINUTE;
export const VARIANTS = ['baseline', 'trend', 'pullback', 'breakout', 'reversal', 'range', 'compression-breakout']
  .map(id => [id, strategyLabel(id)]).concat([['multi', 'Multi-strategia']]);

export const FUSION_VARIANTS = Object.entries(SETUPS).map(([id, setup]) => [FUSION + '/' + id, setup.name]);
export const fusionVariantSetup = variant => Object.hasOwn(SETUPS, variant?.slice(FUSION.length + 1)) &&
  variant.startsWith(FUSION + '/') ? variant.slice(FUSION.length + 1) : null;

export const ALL_VARIANTS = [...VARIANTS, ...Object.entries(MOMENTUM), ...BASELINE_VARIANTS, [FUSION, 'Institutional Fusion'], ...FUSION_VARIANTS, ...STUDY_IDS.map(id => [id, strategyLabel(id)]), ...Object.entries(MOMENTUM_FILTERS),
  [ADAPTIVE_SELECTOR, 'Selettore di regime · sperimentale']]
  .map(([id, label]) => [id, variantLabel(id, label)]);
export const simulationFrameSize = frame => frame === 'M1' ? MINUTE : frames[frame].ms;

export function simulationRoles(frame, profile) {
  if (frame === 'D1') return null;
  if (frame === 'M5') return resolveRoles(profile);
  if (frame === 'M15') return resolveRoles(profile, profile === 'intraday' ?
    { setup: 'M15', trigger: null } : { structure: 'H4', operating: 'H1', setup: 'M15', trigger: null });
  if (frame === 'H1') return resolveRoles(profile, { general: profile === 'intraday' ? 'D1' : null,
    structure: 'H4', operating: null, setup: 'H1', trigger: null });
  if (frame === 'H4') return resolveRoles(profile, { general: null, structure: 'D1', operating: null, setup: 'H4', trigger: null });
  throw new RangeError('Timeframe non supportato');
}

export function simulationFrames({ frame, profile, variants }) {
  const roles = variants.some(variant => !isBaseline(variant) && variant !== 'opening-pulse' && (!isMomentum(variant) || requiresMomentumGuide(variant))) ? simulationRoles(frame, profile) : null;
  return [...new Set([frame, ...Object.values(roles ?? {}).filter(Boolean), ...(variants.includes('opening-pulse') ? ['M1'] : [])])];
}

function csvRow(line, separator) {
  const cell = separator === ',' ? /("(?:[^"]|"")*"|[^",]*)(,|$)/y : /("(?:[^"]|"")*"|[^";]*)(;|$)/y;
  const values = [];
  let pos = 0;
  do {
    cell.lastIndex = pos;
    const match = cell.exec(line);
    if (!match) throw new Error('Campo CSV malformato');
    const raw = match[1];
    values.push((raw.startsWith('"') ? raw.slice(1, -1).replaceAll('""', '"') : raw).trim());
    pos = cell.lastIndex;
    if (!match[2]) break;
  } while (pos <= line.length);
  return values;
}

export function historyUsesBroker(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const separator = lines[0].includes(';') ? ';' : ',';
  const header = csvRow(lines[0], separator).map(item => item.toLowerCase());
  const source = header.indexOf('source'), record = header.indexOf('record');
  if (source < 0 || record < 0) return false;
  return lines.slice(1).some(line => {
    const row = csvRow(line, separator);
    return row[record] === 'input' && /^cTrader demo/i.test(row[source]);
  });
}

export function importCsv(text, instrument, defaultFrame, now = Date.now()) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line.trim());
  if (lines.length < 2) throw new Error('CSV vuoto o senza dati');
  const separator = lines[0].includes(';') ? ';' : ',';
  const header = csvRow(lines[0], separator).map(item => item.toLowerCase());
  const timestamp = header.includes('timestamp') ? 'timestamp' : 'datetime';
  if (new Set(header).size !== header.length || ![timestamp, 'open', 'high', 'low', 'close'].every(name => header.includes(name))) {
    throw new Error('Colonne richieste: timestamp, open, high, low, close');
  }
  const canonicalBroker = instrument.brokerSource && header.includes('end_utc') && header.includes('record');
  const input = new Map(), availability = new Map(), quotes = new Map(), exclusions = [];
  for (const [i, line] of lines.slice(1).entries()) {
    const values = csvRow(line, separator);
    if (values.length !== header.length) throw new Error('Numero di campi errato alla riga ' + (i + 2));
    const row = Object.fromEntries(header.map((name, k) => [name, values[k]]));
    // Audit rows describe how the run used native inputs and must never become native quotes.
    if (header.includes('record') && row.record !== 'input') continue;
    const frame = (row.timeframe || defaultFrame).toUpperCase();
    if (frame !== 'M1' && !Object.hasOwn(frames, frame)) throw new Error('Timeframe non valido alla riga ' + (i + 2));
    if (row.symbol && row.symbol !== instrument.id) throw new Error('Strumento diverso alla riga ' + (i + 2));
    const providerTime = row.provider_timestamp || row[timestamp];
    const stamp = parseTimestamp(providerTime, frame === 'D1' && !canonicalBroker);
    const key = frame + '|' + stamp;
    const arrival = row.available_at ? parseTimestamp(row.available_at) : null;
    if (availability.has(key) && arrival !== availability.get(key)) throw new Error('Disponibilità discordante per la stessa candela');
    availability.set(key, arrival);
    const quote = {};
    for (const [source, field, minimum] of [['spread_ticks', 'spreadTicks', 0], ['quote_to_eur', 'quoteToEur', Number.MIN_VALUE]]) {
      if (!row[source]) continue;
      const value = Number(row[source]);
      if (!Number.isFinite(value) || value < minimum) throw new Error(source + ' non valido alla riga ' + (i + 2));
      quote[field] = value;
    }
    if (row.quote_available_at_utc) {
      quote.quoteAvailableAt = parseTimestamp(row.quote_available_at_utc);
      if (!Number.isFinite(quote.quoteToEur) || quote.quoteAvailableAt > parseTimestamp(row[timestamp])) {
        throw new Error('Cambio non ancora osservabile alla riga ' + (i + 2));
      }
    }
    if (quotes.has(key) && JSON.stringify(quotes.get(key)) !== JSON.stringify(quote)) {
      throw new Error('Dati di esecuzione discordanti per la stessa candela');
    }
    quotes.set(key, quote);
    if (!input.has(frame)) input.set(frame, []);
    input.get(frame).push({ ...row, datetime: providerTime });
  }
  const series = {}, warnings = [];
  for (const [frame, rows] of input) {
    const brokerRows = canonicalBroker ? rows.map(row => {
      const t = parseTimestamp(row[timestamp]), sourceAt = parseTimestamp(row.datetime), end = parseTimestamp(row.end_utc);
      const [o, h, l, c] = ['open', 'high', 'low', 'close'].map(key => Number(row[key]));
      const bar = { t, sourceAt, end, o, h, l, c, ...(row.volume && Number.isFinite(Number(row.volume)) ? { volume: Number(row.volume) } : {}) };
      const size = simulationFrameSize(frame);
      const maximumEnd = isBrokerCoarse(frame) ? brokerNominalEnd(instrument.brokerCalendar, t, size) : t + size;
      const evidence = row.broker_next_open_utc ? parseTimestamp(row.broker_next_open_utc) : null;
      const shortened = end < maximumEnd && isBrokerCoarse(frame) && evidence === end &&
        brokerWindows(instrument.brokerCalendar, evidence, evidence + MINUTE).length > 0;
      if (end > maximumEnd || end <= t || end !== maximumEnd && !shortened ||
          sourceAt < t || sourceAt >= end || ![o, h, l, c].every(value => Number.isFinite(value) && value > 0) ||
          l > Math.min(o, c) || h < Math.max(o, c) || brokerBarStatus(instrument, frame, bar)) throw new Error('Barra cTrader incompatibile con il calendario corrente');
      return shortened ? { ...bar, closedByNextAt: evidence } : bar;
    }).sort((a, b) => a.t - b.t) : null;
    if (brokerRows?.some((bar, i) => i && (brokerRows[i - 1].t === bar.t || brokerRows[i - 1].end > bar.t))) {
      throw new Error('Barre cTrader duplicate o sovrapposte');
    }
    const { bars, displayBars, validation } = brokerRows ? { bars: brokerRows } : frame === 'M1' ? { bars: normalizeOpeningMinutes(rows, now) } :
      classifyFeedBars(rows, instrument, frame, now);
    if (validation?.rejected) throw new Error(frame + ': ' + Object.keys(validation.reasons).join(', '));
    if (validation?.displayOnly) warnings.push(frame + ': ' + validation.displayOnly + ' barre incompatibili escluse');
    for (const bar of displayBars ?? []) if (bar.displayOnly) exclusions.push({ frame, bar, reason: bar.exclusion, status: 'excluded' });
    series[frame] = bars.map(bar => {
      const availableAt = availability.get(frame + '|' + bar.sourceAt) ?? bar.end + GRACE;
      if (availableAt < bar.end + GRACE || availableAt > now) {
        if (availableAt > now && !availability.get(frame + '|' + bar.sourceAt)) {
          exclusions.push({ frame, bar, reason: 'In attesa di conferma', status: 'unconfirmed' });
          return null;
        }
        throw new Error(frame + ': available_at fuori dall’intervallo consentito');
      }
      return { ...bar, availableAt, ...quotes.get(frame + '|' + bar.sourceAt) };
    }).filter(Boolean);
  }
  return { instrument, series, warnings, exclusions, source: canonicalBroker ? 'cTrader demo (CSV)' : 'CSV' };
}

export async function fetchHistory(adapter, instrument, framesNeeded, { start, end, now = Date.now, signal, onProgress, warmupFrom = {}, onQuota }) {
  const series = {}, warnings = [], exclusions = [], acquisition = {};
  let stopped = null;
  for (const frame of framesNeeded) {
    if (signal?.aborted) throw new Error('Acquisizione annullata');
    if (stopped) {
      acquisition[frame] = { issue: 'Non richiesto: ' + stopped, complete: false };
      warnings.push(frame + ': ' + acquisition[frame].issue);
      continue;
    }
    const bars = new Map(), excluded = new Map();
    const warmup = Math.ceil(300 * simulationFrameSize(frame) / DAY * 1.6) * DAY + 4 * DAY;
    const from = warmupFrom[frame] ?? start - warmup;
    let before = Math.min(end, now() + 1000);
    let reached = false, issue = null;
    for (let page = 0; page < 4; page++) {
      if (signal?.aborted) throw new Error('Acquisizione annullata');
      onProgress?.(frame, page + 1);
      const controller = new AbortController();
      const cancel = () => controller.abort();
      signal?.addEventListener('abort', cancel, { once: true });
      const timeout = setTimeout(cancel, 15_000);
      try {
        const overlap = page > 0 && instrument.brokerSource && isBrokerCoarse(frame);
        const batch = await adapter.read({ instrument, frame, before: before + Number(Boolean(overlap)), now, limit: 5000,
          signal: controller.signal, priority: 'analysis' });
        for (const bar of batch.displayBars ?? []) {
          if (bar.displayOnly && bar.end >= from && bar.t < end) excluded.set(bar.sourceAt, {
            frame, bar, reason: bar.exclusion ?? 'Candela incompatibile', status: 'excluded'
          });
        }
        if (batch.validation?.rejected) {
          for (const [reason, count] of Object.entries(batch.validation.reasons ?? {})) {
            exclusions.push({ frame, at: before, reason, count, status: 'rejected_page' });
          }
          throw new Error('Righe storiche native non valide');
        }
        if (batch.validation?.displayOnly) warnings.push(frame + ': barre incompatibili escluse (pagina ' + (page + 1) + ')');
        const additions = [];
        for (const bar of batch.bars) {
          const prior = bars.get(bar.t);
          if (prior && !sameBar(prior, bar)) throw new Error('Revisioni discordanti tra pagine storiche');
          if (bar.end + GRACE <= Math.min(end, now()) && bar.end >= from) {
            additions.push({ ...bar, availableAt: bar.end + GRACE });
          } else if (bar.end >= from && bar.t < Math.min(end, now())) {
            excluded.set(bar.sourceAt, { frame, bar, reason: bar.end + GRACE > now() ?
              'In attesa di conferma' : 'Disponibile dopo la fine del backtest',
              status: bar.end + GRACE > now() ? 'unconfirmed' : 'after_end' });
          }
        }
        for (const bar of additions) bars.set(bar.t, bar);
        const oldest = (batch.displayBars ?? batch.bars)[0]?.sourceAt;
        if (oldest == null || oldest >= before) break;
        if (oldest <= from) { reached = true; break; }
        before = oldest;
      } catch (error) {
        if (signal?.aborted) throw new Error('Acquisizione annullata');
        if (error.kind === 'budget' && await onQuota?.(error, frame)) {
          page--;
          continue;
        }
        warnings.push(frame + ': ' + error.message);
        issue = error.message;
        if (error.kind === 'budget' || error.status === 429) stopped = issue;
        break;
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', cancel);
      }
    }
    exclusions.push(...excluded.values());
    series[frame] = [...bars.values()].sort((a, b) => a.t - b.t);
    acquisition[frame] = { from, complete: reached, issue };
    if (!reached) warnings.push(frame + ': la finestra richiesta può essere incompleta');
  }
  return { instrument, series, warnings, exclusions, acquisition, source: (adapter.sourceName ?? (instrument.brokerSource ? 'cTrader demo' : 'Twelve Data')) + ' storico · disponibilità modellata' };
}
