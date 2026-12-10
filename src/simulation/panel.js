import { androidShell, saveAndroidFile } from '../android-platform.js';
import { acquireEuroHistory, euroRateAt, withHistoricalEuroRates } from '../capital/broker-inputs.js';
import { isMomentum } from '../momentum/variants.js';
import { brokerCalendarLabel } from '../broker/calendar.js';
import { memoryHistoryCache } from './history-cache.js';
import { createHistoricalQueue, LIMIT_LABELS } from './request-queue.js';
import { acquireSimulationHistory } from './acquire.js';
import { historicalContextError, historicalWarmup, prepareHistoricalContext } from './historical-context.js';
import { createBacktestZip, dailyCsv, segmentReports, summaryCsv, validationCsv } from './exports.js';
import { QUICK_FUSION, QUICK_GLOBAL_AUDIT, QUICK_MOMENTUM, QUICK_ORIGINAL_RISK, QUICK_ORIGINAL_HOLDOUT } from './presets.js';
import { costFingerprint, lastQuickResult, loadQuickProfile, quickPeriod, quickProfile, saveQuickProfile } from './quick-profile.js';
import { quantitativeRank } from './ranking.js';
import { connectSimulationBroker } from './broker-ready.js';
import { createSetupControls } from '../institutional/setup-controls.js';
import { importCalendar } from '../institutional/inputs.js';
import { adaptiveSettings } from '../institutional/adaptive-risk.js';
import { profitSettings } from '../institutional/profit.js';
import { auditLabs, momentumLabs, momentumVariants, GLOBAL_AUDIT_LAB, globalAuditVariants, OPTIMIZATION_LAB, optimizationVariants, ORIGINAL_RISK_LAB, ENTRY_CHECKS, FUNNEL_TOTALS, funnelCsv } from './lab.js';
import { strategyLabel, strategyReason } from '../strategies/names.js';
import { isPriceStudy, studyLines, STUDY_GATE } from '../price-action/modules.js';
import { openingSettings } from '../price-action/opening-pulse.js';
import { renderPriceStudy } from '../price-action/panel.js';
import { createChart } from '../chart.js';
import { frames, instrumentFor, instruments } from '../market.js';
import { ALL_VARIANTS as VARIANTS, historyUsesBroker, importCsv, simulationFrames } from './data.js';
import { historyCsv } from './history.js';
import { capitalSettings, PROFILES, SIZING_MODES } from '../capital/engine.js';
import { createSimulation } from './replay.js';
import { DEFAULT_COSTS, resultsCsv, simulationCosts } from './performance.js';
import { riskSettings } from '../strategies/risk.js';
import { createCapitalFields } from '../capital/panel.js';
import { researchSettings } from '../capital/research.js';
import { baselineFilters } from './baseline-variants.js';
import { LAST_AUDITED_EXCLUSIVE, validationWindows, withoutReviewedSample } from './validation.js';

const DAY = frames.D1.ms;

export function elapsedText(ms) {
  const total = Math.max(0, Math.floor(ms));
  return 'Tempo trascorso · ' + (total < 1000 ? total + ' ms' : Math.floor(total / 1000) + ' s');
}
const title = Object.fromEntries(VARIANTS);
const number = (value, digits = 2) => value == null ? '—' :
  value.toLocaleString('it-IT', { minimumFractionDigits: digits, maximumFractionDigits: digits });
title.baseline = 'Core Momentum Original';
const resultLabel = result => {
  const segment = result.segment === 'development' ? 'Sviluppo' :
    result.segment === 'out-of-sample' ? 'Fuori campione ' + dateValue(result.start) : '';
  return [title[result.variant], result.capitalProfile, result.labLabel, segment].filter(Boolean).join(' · ');
};
const reportCurve = report => report?.equity ?? (report?.analysis?.equityDays?.length ? [
  { at: report.start, capital: report.stats.initial },
  ...report.analysis.equityDays.map(day => ({ at: day.closingAt, capital: day.closingEquity }))
] : []);
const percent = value => value == null ? '—' : number(value * 100) + '%';
const when = time => new Date(time).toLocaleString('it-IT');
const element = (tag, text) => {
  const item = document.createElement(tag);
  item.textContent = text;
  return item;
};
const dateValue = time => new Date(time).toISOString().slice(0, 10);

function saveFile(name, blob) {
  if(androidShell) {
    void saveAndroidFile(name,blob).catch(error=>{document.getElementById('simulation-status').textContent=error.message;});
    return;
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
function download(name, body) {
  saveFile(name, new Blob(['\uFEFF', body], { type: 'text/csv;charset=utf-8' }));
}
function drawEquity(canvas, points) {
  const width = canvas.clientWidth, height = canvas.clientHeight;
  if (!width || !height) return;
  const scale = Math.min(devicePixelRatio || 1, 2);
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  if (!points.length) return;
  let min = Infinity, max = -Infinity;
  for (const point of points) {
    min = Math.min(min, point.capital);
    max = Math.max(max, point.capital);
  }
  if (max === min) { max += 1; min -= 1; }
  const styles = getComputedStyle(document.documentElement);
  ctx.strokeStyle = styles.getPropertyValue('--cl').trim();
  ctx.fillStyle = styles.getPropertyValue('--tx').trim();
  ctx.font = '12px system-ui, sans-serif';
  ctx.fillText(number(max), 4, 12);
  ctx.fillText(number(min), 4, height - 5);
  ctx.beginPath();
  const first = points[0].at, span = Math.max(1, points.at(-1).at - first);
  points.forEach(({ at, capital }, i) => {
    const x = 68 + (at - first) / span * Math.max(1, width - 72);
    const y = 10 + (max - capital) / (max - min) * (height - 20);
    if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
  });
  ctx.stroke();
}
function comparisonTable(results) {
  const table = element('table', ''), head = table.createTHead().insertRow(), body = table.createTBody();
  const labels = ['Strategia', 'Segnali · ingressi · chiusi', 'Netto / DD', 'Expectancy / PF', 'Copertura'];
  for (const title of labels) {
    const cell = element('th', title);
    cell.scope = 'col';
    head.append(cell);
  }
  for (const report of results) {
    const s = report.stats;
    const availability = report.analysisOnly ? STUDY_GATE : report.unavailable ? 'Dati insufficienti' : report.gapLocked || report.coverageComplete === false ? 'Campione parziale' : !report.decisionChecks ? 'Nessuna valutazione con dati sufficienti' : s.insufficient ? 'Campione < 30' : 'Da validare';
    const row = element('tr', '');
    const metrics = report.analysisOnly || report.unavailable ? ['—', '—', '—'] : [[report.executions.signals, report.executions.entries, s.count].join(' · '),
      number(s.profit) + ' / ' + number(s.maxDrawdownPercent) + '%', number(s.expectancy) + ' / ' + number(s.profitFactor)];
    [resultLabel(report), ...metrics, availability].forEach((value, index) => {
      const cell = element('td', value);
      cell.dataset.caption = labels[index];
      row.append(cell);
    });
    body.append(row);
  }
  return table;
}

export function createSimulationPanel(panel, { adapter, hasKey, openHistory, broker, marketSource, researchModel }) {
  const $ = id => panel.querySelector('#' + id);
  const form = $('simulation-form'), inputs = form.elements;
  const capitalFields = createCapitalFields($('sim-capital-fields'));
  capitalFields.load(capitalSettings({ initial: 1_000 }));
  const fusionSetups = createSetupControls($('sim-fusion-setups'));
  function options(select, choices) {
    for (const [value, label] of choices) {
      const option = element('option', label);
      option.value = value;
      select.append(option);
    }
  }
  options(inputs.instrument, instruments.map(item => [item.id, item.label]));
  options(inputs.frame, Object.keys(frames).map(frame => [frame, frame]));
  options(inputs.variant, VARIANTS.map(([id, label]) => [id, id === 'baseline' ? 'Core Momentum Original' : label]));
  inputs.start.value = dateValue(Date.now() - 14 * DAY);
  inputs.end.value = dateValue(Date.now());
  inputs.frame.value = 'M15';
  for (const [name, value] of Object.entries(DEFAULT_COSTS)) inputs[name].value = value;

  const chart = createChart($('replay-canvas'), $('replay-chart'));
  const quickButtons = ['sim-quick-global', 'sim-quick-fusion', 'sim-quick-momentum', 'sim-quick-original-risk', 'sim-quick-original-holdout', 'sim-quick-optimization'].map($);
  const profileStorage = () => { try { return globalThis.localStorage; } catch { return null; } };
  let labProfile = loadQuickProfile(profileStorage()), pendingPreset, quickTiming, preparedZip, retryTask, elapsedTimer;
  const activeHistory = () => running || Boolean(preparing || worker);
  let updateElapsed;
  let mode = 'replay', replay = null, reports = [], validationResult = null, chosen = 0, running = null, timer = null, worker = null;
  const brokerCaches = new Map(), specCache = new Map(), exchangeCache = new Map();
  let sourceChosen = false, preparing = null, selectedPreset = '';
  let completedHistory = null, historyCache, cacheVolatile = false, pausedAcquisition = null, currentAcquisition = null;
  let quotaTimer = null;
  const frameProgress = new Map();
  let controller = null, generation = 0, lastReportAt = 0, chartKey = '', config = null;
  const standardCosts = () => simulationCosts(Object.fromEntries(Object.keys(DEFAULT_COSTS).map(key =>
    [key, inputs[key].value === '' ? NaN : Number(inputs[key].value)])));
  const summaryLine = (text, host) => host.append(element('p', text));
  function refreshPreflight() {
    const study = isPriceStudy(inputs.variant.value);
    const advanced = inputs.capitalModel.value === 'advanced';
    $('sim-account-model').hidden = study;
    $('sim-standard-fields').disabled = advanced || study;
    $('sim-standard-config').hidden = advanced || study;
    $('sim-advanced-config').hidden = !advanced || study;
    $('sim-momentum-partials').hidden = !advanced || !momentumLabs.includes(inputs.lab.value) &&
      (!isMomentum(inputs.variant.value) || inputs.variant.value === 'momentum-pro');
    $('sim-reuse-label').hidden = inputs.source.value === 'csv';
    $('sim-use-broker').hidden = $('sim-broker-options').hidden = inputs.source.value !== 'ctrader' || !advanced;
    $('sim-estimates-label').hidden = study || !advanced || inputs.source.value !== 'ctrader' && !selectedPreset;
    const target = $('sim-config-summary');
    target.replaceChildren();
    if (mode === 'backtest') {
      if (selectedPreset) summaryLine(selectedPreset + ' · preset caricato', target);
      const selection = name => inputs[name].selectedOptions[0]?.textContent ?? '';
      const day = value => value ? value.split('-').reverse().join('/') : '—';
      summaryLine(inputs.instrument.value + ' · ' + inputs.frame.value + ' · ' + selection('profile') + ' · ' +
        selection('source') + ' · ' + day(inputs.start.value) + '–' + day(inputs.end.value) + ' (UTC)', target);
      const fullFusion = inputs.lab.value === 'fusion' || auditLabs.includes(inputs.lab.value);
      const fusion = fullFusion || inputs.variant.value.startsWith(QUICK_FUSION.variant);
      const momentum = momentumLabs.includes(inputs.lab.value);
      const originalRisk = inputs.lab.value === ORIGINAL_RISK_LAB;
      const global = inputs.lab.value === GLOBAL_AUDIT_LAB;
      const strategy = fullFusion || momentum || originalRisk || global ? selection('lab') : selection('variant');
      if (global) summaryLine(globalAuditVariants.length +
        ' scenari operativi · capitale e costi comuni · riuso dello storico · confronto descrittivo.', target);
      if (originalRisk) {
        summaryLine('Core Momentum Original · profili 1/2/3% × tetti di margine 30/50/70%. La configurazione scelta è il riferimento.', target);
        if (inputs.validation.value) summaryLine('Fuori campione dal ' + day(inputs.evaluationStart.value) +
          ' UTC · esclusione integrale 19/11–04/12/2026, compreso il warm-up.', target);
      }
      if (momentum) summaryLine('Sei varianti e uno scenario di riferimento per ciascuna. Soglie, rischio (0,5–10%), costi e R/R minimo variano separatamente secondo il confronto scelto. Specifiche e costi sono ipotesi modificabili.', target);
      const count = inputs.variant.value === QUICK_FUSION.variant || fullFusion ? ' · ' + fusionSetups.read().length + '/6 setup attivi nella Fusion completa' : '';
      summaryLine(strategy + (fusion ? ' · ' + selection('fusionMode') + count : '') +
        (study ? '' : ' · soglia ' + inputs.threshold.value), target);
    }
    if (study) { summaryLine('Studio osservativo senza conto simulato.', target); return; }
    try {
      if (!advanced) {
        const c = standardCosts();
        summaryLine('Standard · ' + number(c.capital) + ' USD · rischio ' + c.riskPercent + '% · unità teoriche', target);
        summaryLine('Spread ' + c.spreadBps + ' bps · commissioni ' + c.commissionBps + ' bps + ' + c.commissionFixed +
          ' USD per lato · slippage ' + c.slippageBps + ' bps per lato · overnight ' + c.overnightBps + ' bps', target);
        summaryLine('Fusion con capitale standard: analisi dei setup senza ingressi. Lotti, margine e limiti giornalieri richiedono il conto avanzato.', target);
        if (!c.spreadBps && !c.commissionBps && !c.commissionFixed && !c.slippageBps && !c.overnightBps) {
          summaryLine('Tutti i costi sono impostati a zero.', target);
        }
        return;
      }
      summaryLine('Ipotesi di simulazione. Specifiche broker da verificare.', target);
      if (inputs.source.value === 'ctrader') summaryLine(inputs.fxMode.value === 'history' ?
        'Cambio storico da chiusure D1 cTrader già disponibili all’apertura. Lo spread corrente, se disponibile, è un’ipotesi fissa.' :
        'Cambio fisso di simulazione, indipendente dalle quotazioni del periodo.', target);
      const c = capitalFields.read(inputs.instrument.value);
      const spec = c.brokers[inputs.instrument.value];
      const decimal = value => value.toLocaleString('it-IT', { maximumFractionDigits: 12 });
      const percent = c.profiles[c.profile] + '% (' + PROFILES[c.profile].name + ')';
      const size = c.mode === 'cash' ? c.cashRisk + ' €' : c.mode === 'lots' ? c.fixedLots + ' lotti' :
        percent + (c.mode === 'auto' && c.cashRisk ? ' con tetto ' + c.cashRisk + ' €' : '');
      summaryLine('Avanzato · ' + number(c.initial) + ' EUR · ' + SIZING_MODES[c.mode] + ' · ' + size +
        ' · capitalizzazione ' + (c.compound ? 'attiva' : 'disattivata'), target);
      summaryLine(inputs.instrument.value + ' · leva 1:' + spec.leverage + ' · unità/lotto ' + spec.contractSize + ' · min. ' +
        decimal(spec.minLot) + ' · incremento ' + decimal(spec.lotStep) + ' · tick ' + decimal(spec.tickSize) + ' · valore tick ' +
        (spec.tickValue ? decimal(spec.tickValue) : 'calcolato automaticamente') + ' · cambio di riserva ' + decimal(spec.quoteToEur) + ' EUR per unità quotata · margine massimo ' + (spec.marginCap ? spec.marginCap + ' €' : 'capitale disponibile'), target);
      summaryLine(c.marginLimitPercent ? 'Limite d’impiego margine ' + decimal(c.marginLimitPercent) + '% del collaterale.' :
        'Tetto percentuale disattivato (0%). Il collaterale e il tetto in euro continuano a limitare il margine.', target);
      summaryLine('Spread ' + spec.spreadTicks + ' tick · slippage ' + spec.slippageTicks + ' tick per lato · commissione ' +
        (spec.commissionQuotePerLot != null ? spec.commissionQuotePerLot + ' in valuta quotata, convertita a ogni lato' :
          spec.commissionPerLot + ' € per lotto/lato') + ' · overnight ' + spec.overnightBps + ' bps. Spread e cambio del CSV prevalgono se presenti.', target);
      summaryLine('Giornata Europe/Rome · obiettivo ' + (c.daily.target ? c.daily.target + ' €' : 'disattivato') +
        (c.daily.target && c.daily.stopAtTarget ? ' (stop ingressi)' : '') + ' · perdita massima ' +
        (c.daily.lossLimit ? c.daily.lossLimit + ' €' : 'disattivata') + ' · ingressi massimi ' + (c.daily.maxTrades || 'illimitati'), target);
      if (!spec.spreadTicks && !spec.commissionPerLot && !spec.slippageTicks && !spec.overnightBps) {
        summaryLine('Tutti i costi di riserva sono impostati a zero.', target);
      }
      if ($('sim-capital-compare').checked && mode === 'backtest' && !inputs.lab.value) summaryLine('Il confronto applica i profili di rischio in scenari distinti.', target);
    } catch (error) {
      summaryLine('Configurazione incompleta · ' + error.message, target);
      if (advanced) {
        summaryLine('Inserisci le specifiche del broker e il cambio EUR per unità della valuta quotata prima di avviare. Il conto standard non verrà selezionato automaticamente.', target);
      }
    }
  }
  form.addEventListener('input', refreshPreflight);
  form.addEventListener('change', refreshPreflight);
  const status = text => { $('simulation-status').textContent = text; };
  let runningRecovery;
  async function recoverBroker(account, signal) {
    if (!runningRecovery || runningRecovery.signal?.aborted || runningRecovery.account !== account) {
      // Concurrent OHLC frames share recovery. The cancelled request's own deadline must not cancel the backtest.
      const owner = signal ?? new AbortController().signal;
      const job = connectSimulationBroker(broker, owner, status).then(ready => {
        if (ready !== account) throw new Error('Conto demo cambiato durante il ripristino');
      });
      runningRecovery = { account, signal, job };
      try { await job; }
      finally { if (runningRecovery?.job === job) runningRecovery = null; }
    } else await runningRecovery.job;
  }
  function pause() {
    clearInterval(timer);
    timer = null;
    $('sim-play').disabled = !replay;
    $('sim-pause').disabled = true;
  }
  function clearCountdown() {
    clearInterval(quotaTimer);
    quotaTimer = null;
    $('sim-acquisition-wait').textContent = '';
  }
  function acquisitionProgress(frame, _page, _detail, event) {
    clearCountdown();
    $('sim-acquisition').hidden = false;
    const bar = $('sim-acquisition-progress');
    const label = $('sim-acquisition-label');
    const messages = $('sim-acquisition-diagnostics');
    if (event.phase === 'coverage' || event.phase === 'frame-complete' || event.phase === 'aggregate') {
      const partial = event.phase === 'coverage' ? event.fraction : 1;
      if (!event.fx) frameProgress.set(frame, partial);
      const fraction = event.fx ? partial : [...frameProgress.values()].reduce((sum, value) => sum + value, 0) / event.total;
      bar.value = Math.max(bar.value, 100 * fraction);
      label.textContent = frame + ' · ' + event.bars + ' candele' +
        (event.page ? ' · ' + event.page + ' pagine elaborate' : '') +
        (event.phase === 'aggregate' ? ' aggregate localmente' : event.cached ? ' dalla cache' : '') +
        (Number.isFinite(event.warmup) ? ' · ' + event.warmup + ' prima del periodo' : '');
    } else if (event.phase === 'recovery' || event.phase === 'split') {
      label.textContent = frame + (event.phase === 'split' ? ' · cursore fermo, suddivisione automatica' :
        ' · recupero automatico dell’intervallo mancante · pagina ' + event.page);
      messages.textContent = new Date(event.from).toISOString() + ' – ' + new Date(event.to).toISOString();
    } else if (event.phase === 'request') {
      label.textContent = frame + ' · richiesta storica in corso' + (event.page ? ' · pagina ' + event.page : '');
    } else if (event.phase === 'error') {
      label.textContent = frame + ' · acquisizione interrotta';
      messages.textContent = frame + ' · ' + event.detail;
    } else if (event.phase === 'waiting') {
      const description = LIMIT_LABELS[event.limit] ?? 'Connessione o servizio temporaneamente non disponibile';
      const text = event.detail && event.detail !== description ? ' · ' + event.detail : '';
      messages.textContent = frame + ' · ' + description + text;
      const countdown = () => {
        const seconds = Math.max(0, Math.ceil((event.retryAt - Date.now()) / 1000));
        const minutes = Math.floor(seconds / 60), remainder = String(seconds % 60).padStart(2, '0');
        $('sim-acquisition-wait').textContent = 'Ripresa automatica tra ' + minutes + ':' + remainder;
      };
      countdown();
      quotaTimer = setInterval(countdown, 1000);
    }
  }
  async function getHistoryCache(account) {
    if (account) {
      if (!brokerCaches.has(account)) brokerCaches.set(account, broker.openHistory(account).catch(() => {
        cacheVolatile = true;
        return memoryHistoryCache();
      }));
      return brokerCaches.get(account);
    }
    if (!historyCache) historyCache = Promise.resolve().then(() => openHistory()).catch(() => {
      cacheVolatile = true;
      return memoryHistoryCache();
    });
    return historyCache;
  }
  function stopTask({ clock = true } = {}) {
    if (clock) stopElapsed();
    generation++;
    controller?.abort();
    worker?.terminate();
    controller = worker = null;
    running = false;
    currentAcquisition = null;
    clearCountdown();
    $('sim-start').disabled = false;
    for (const button of quickButtons) button.disabled = false;
    $('sim-cancel').hidden = true;
  }
  function selectedReport() {
    return mode === 'backtest' ? segmentReports(reports, validationResult)[chosen] : replay?.report({ lightweight: true });
  }
  function renderEntryAnalysis(report) {
    const target = $('sim-entry-analysis');
    target.replaceChildren();
    if (!report || report.analysisOnly || !report.entryChecks) return;
    const block = element('details', ''), tally = element('ul', '');
    block.append(element('summary', 'Condizioni di ingresso nel campione'));
    for (const [label, count] of Object.entries(report.entryChecks)) {
      tally.append(element('li', (ENTRY_CHECKS[label] ?? label) + ' · ' + count));
    }
    block.append(tally);
    for (const [id, reasons] of Object.entries(report.entryReasons ?? {})) {
      const row = element('details', ''), list = element('ul', '');
      row.append(element('summary', strategyLabel(id)));
      for (const [reason, count] of Object.entries(reasons).sort((a, b) => b[1] - a[1])) {
        list.append(element('li', strategyReason(reason) + ' · ' + count));
      }
      row.append(list);
      block.append(row);
    }
    for (const item of report.funnel ?? []) {
      const row = element('details', ''), list = element('ul', '');
      const labels = ['Valutazioni', 'Pattern', 'Trigger', 'Idonei', 'Segnali', 'Ingressi', 'Chiusi', 'Annullati', 'In attesa di fill'];
      row.append(element('summary', title[item.id] ?? strategyLabel(item.id)));
      FUNNEL_TOTALS.forEach((key, index) => list.append(element('li', labels[index] + ' · ' + item[key])));
      const categories = { satisfied: 'Soddisfatte', missing: 'Mancanti', patternTypes: 'Pattern', scores: 'Score',
        blocks: 'Esclusioni', contributions: 'Contributi', cancellationReasons: 'Ingressi annullati', lifecycle: 'Eventi setup', constraints: 'Vincoli strutturali', triggerDispositions: 'Esito dei singoli trigger', triggerRegimes: 'Regimi guida / trigger', triggerReasons: 'Motivo sui trigger' };
      for (const [key, label] of Object.entries(categories)) {
        const values = Object.entries(item[key]).sort((a, b) => b[1] - a[1]);
        if (values.length) list.append(element('li', label + ' · ' + values.map(([name, count]) => name + ' (' + count + ')').join(', ')));
      }
      row.append(list);
      block.append(row);
    }
    if (tally.childElementCount || report.funnel?.length) target.append(block);
  }
  function showReport(report) {
    renderEntryAnalysis(report);
    const stats = $('sim-stats'), ledger = $('sim-trades');
    for (const id of ['sim-equity', 'sim-equity-title', 'sim-trades-title']) $(id).hidden = Boolean(report?.analysisOnly);
    if (!report) {
      stats.replaceChildren();
      ledger.replaceChildren();
      drawEquity($('sim-equity'), []);
      return;
    }
    if (report.unavailable) {
      stats.replaceChildren(element('p', report.unavailable));
      ledger.replaceChildren();
      $('sim-groups').replaceChildren();
      drawEquity($('sim-equity'), []);
      return;
    }
    if (report.analysisOnly) {
      stats.replaceChildren(element('p', STUDY_GATE));
      const context = element('div', '');
      renderPriceStudy(context, report.study, value => number(value, config?.instrument.digits ?? 2));
      if (report.study?.id === 'opening-pulse') stats.append(element('p', 'Finestre con range M1 completo · ' +
        report.openingCoverage.complete + '/' + report.openingCoverage.sessions));
      stats.append(context);
      ledger.replaceChildren();
      $('sim-groups').replaceChildren();
      return;
    }
    const s = report.stats;
    const values = [
      ['Valuta del conto', report.currency ?? 'USD'],
      ['Modello di capitale', report.capitalModel === 'advanced' ? 'Avanzato EUR' : 'Standard USD'],
      ['Segnali emessi', report.executions?.signals], ['Ingressi eseguiti', report.executions?.entries],
      ['Ingressi annullati', report.executions?.cancelled], ['Segnali in attesa di fill', report.executions?.unfilled],
      ['Capitale iniziale', number(s.initial)], ['Capitale realizzato finale', number(s.initial + (report.realizedNet ?? s.profit))],
      ['Equity finale', number(s.final)], ['Profitto realizzato', number(report.realizedNet)], ['Profitto netto con mark-to-market', number(s.profit)],
      ['Rendimento', number(s.returnPercent) + '%'], ['Operazioni chiuse', s.count], ['Win rate', s.winRate == null ? '—' : number(s.winRate) + '%'],
      ['Profit factor', s.grossLoss ? number(s.profitFactor) : s.grossWin ? 'n.d. · nessuna perdita' : '—'],
      ['Drawdown massimo', number(s.maxDrawdownPercent) + '% · ' + number(s.maxDrawdown)],
      ['Expectancy', number(s.expectancy)], ['R medio', number(s.meanR)],
      ['Serie max vincite / perdite', s.maxWins + ' / ' + s.maxLosses], ['Posizioni aperte a fine periodo', s.openPositions]
    ];
    stats.replaceChildren(...values.map(([label, value]) => element('div', label + ' · ' + value)));
    if (report.segment) stats.prepend(element('p', (report.segment === 'development' ? 'Sviluppo' : 'Fuori campione') +
      ' · ' + dateValue(report.start) + ' → ' + dateValue(report.end) +
      (report.equity ? '' : ' · curva giornaliera')));
    if (report.coverage) {
      const c = report.coverage;
      const date = value => value == null ? '—' : new Date(value).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
      stats.prepend(element('p', 'Richiesto ' + date(c.requestedStart) + ' – ' + date(c.requestedEnd) +
        ' · elaborato ' + date(c.firstOpen) + ' – ' + date(c.lastObserved) +
        ' · ' + report.processed + '/' + c.available + ' candele · ' + c.excluded + ' escluse · ' + report.gaps + ' lacune' +
        (report.gapLocked ? ' · posizione congelata' : '') + (report.coverageComplete ? ' · copertura completa' : ' · copertura parziale')));
    }
    if (report.quantitativeAudit) {
      const audit = element('details', '');
      audit.append(element('summary', 'Analisi per regime, lato, sessione e settimana'));
      for (const row of report.quantitativeAudit.filter(item => ['regime al segnale', 'lato', 'sessione all’ingresso',
        'settimana UTC di chiusura'].includes(item.dimension))) {
        audit.append(element('p', row.dimension + ' · ' + row.bucket + ' · n ' + row.count + ' · netto ' + number(row.net) +
          ' · expectancy ' + number(row.expectancy) + ' · MFE/MAE ' + number(row.meanMFE_R) + '/' + number(row.meanMAE_R) + ' R'));
      }
      stats.append(audit);
    }
    if (Object.keys(report.regimePairs ?? {}).length) {
      const regimes = element('details', '');
      regimes.append(element('summary', 'Regimi osservati in guida e trigger'),
        ...Object.entries(report.regimePairs).sort((a, b) => b[1] - a[1]).map(([pair, count]) => element('div', pair + ' · ' + count)));
      stats.append(regimes);
    }
    if (report.capitalProfile) stats.append(element('div', 'Margine massimo € ' + number(report.peakMargin) + ' · ' + number(report.peakMarginPercent) + '% del collaterale all’ingresso' +
      ' · allocazioni escluse ' + report.denied + (report.lastCapitalReason ? ' · ' + report.lastCapitalReason : '')));
    for (const [reason, count] of Object.entries(report.denials ?? {})) {
      stats.append(element('div', count + ' · ' + reason));
    }
    if (report.daily) {
      const d = report.daily;
      stats.append(element('div', 'Giorni osservati ' + d.count + ' · obiettivo ' + percent(d.targetRate) +
        ' · limite perdita ' + percent(d.lossRate) + ' · media € ' + number(d.average)),
      element('div', 'Giorni positivi / piatti / negativi · ' + d.distribution.positive + ' / ' +
        d.distribution.flat + ' / ' + d.distribution.negative));
    }
    if (report.research) {
      const r = report.research;
      const stress = r.stress.at(-1);
      const chart = element('details', '');
      const series = element('ol', '');
      for (const point of r.stress.slice(1)) series.append(element('li', '€ ' + number(point.equity)));
      chart.append(element('summary', 'Stress · ' + stress.step + ' perdite · € ' + number(stress.equity)),
        element('p', r.stressCrossed ? 'Soglia di rovina simulata al passo ' + r.stressCrossed :
          !stress.step ? 'Serve almeno un trade a lotto fisso.' : 'Soglia di rovina non raggiunta.'), series);
      stats.append(chart, element('p', r.reason ?? ('Rovina stimata (capitale ≤ € ' + number(r.floor) + ') · edge osservato ' +
        percent(r.probability) + ' · ridotto ' + percent(r.scenarios?.reduced.probability) + ' · nullo ' +
        percent(r.scenarios?.zero.probability) + ' · ' + r.config.paths + ' percorsi di ' + r.config.horizon +
        ' trade · bootstrap circolare di ' + r.block + ' operazioni, campione ' + r.sample)));
    }
    if (report.analysis) {
      const a = report.analysis;
      stats.append(element('div', 'Quota profitti lordi del migliore / primi cinque · ' + percent(a.bestShare) +
        ' / ' + percent(a.topFiveShare) + ' · netto realizzato senza il migliore ' + number(a.withoutBest)),
      element('div', 'BUY · ' + a.buy.count + ' trade · netto ' + number(a.buy.net) + ' · R medio ' + number(a.buy.meanR)),
      element('div', 'SELL · ' + a.sell.count + ' trade · netto ' + number(a.sell.net) + ' · R medio ' + number(a.sell.meanR)));
      const daily = element('details', ''), list = element('ol', '');
      const limitByDay = new Map(report.daily?.days.map(day => [day.day, day]) ?? []);
      daily.append(element('summary', 'Distribuzione giornaliera · ' + a.days.length + ' giorni'));
      for (const d of a.days.slice(-120).reverse()) {
        const flags = limitByDay.get(d.day);
        list.append(element('li', d.day + ' · ' + number(d.net) + (flags?.targetHit ? ' · obiettivo' : '') +
          (flags?.lossHit ? ' · limite di perdita' : '')));
      }
      daily.append(list);
      stats.append(daily);
    }
    if (report.momentumAudit) {
      const audit = report.momentumAudit, details = element('details', ''), list = element('ul', '');
      details.append(element('summary', 'Audit Core Momentum Original'));
      for (const [label, rows] of [['Score BUY', audit.buy], ['Score SELL', audit.sell], ['Contributi superati', audit.contributions],
        ['Regime sopra soglia', audit.regimes], ['Percentile volatilità sopra soglia', audit.volatility], ['Rientri osservati', audit.patterns],
        ['Costi', audit.totals]]) {
        list.append(element('li', label + ' · ' + Object.entries(rows).map(([key, value]) => key + ' (' + number(value) + ')').join(', ')));
      }
      for (const [key, row] of Object.entries(audit.groups)) {
        list.append(element('li', key + ' · n ' + row.count + ' · netto ' + number(row.net) +
          ' · MFE/MAE ' + number(row.mfeR) + ' / ' + number(row.maeR) + ' R'));
      }
      details.append(list);
      stats.append(details);
    }
    if (report.fusion?.decision) {
      stats.append(element('p', 'Institutional Fusion · ' + report.fusion.mode + ' · ' + report.fusion.decision.reason));
      for (const stage of report.fusion.decision.stages ?? []) stats.append(element('div', 'Livello ' + stage.level + ' · ' + stage.reason));
    }
    if (report.timeframes) {
      const details = element('details', ''), tally = element('ul', '');
      details.append(element('summary', 'Copertura storica per timeframe'));
      for (const [frame, row] of Object.entries(report.timeframes)) {
        tally.append(element('li', frame + ' · ' + row.total + ' disponibili · ' + row.warmup + ' warm-up' +
          (row.required ? ' / ' + row.required + ' consecutive richieste' : '') +
          ' · ' + row.native + ' native · ' + row.aggregate + ' aggregate'));
      }
      details.append(tally);
      stats.append(details);
    }
    if (report.contexts) {
      const { valid, neutral, conflict, missing, warming, degraded, evaluated } = report.contexts;
      stats.append(element('p', 'Contesti alla decisione · ' + valid + ' direzionali, ' + neutral + ' neutri, ' +
        conflict + ' in conflitto, ' + (missing + warming + degraded) + ' non disponibili (' + missing +
        ' assenti, ' + warming + ' in warm-up, ' + degraded + ' degradati). Decisioni elaborate · ' + report.decisionChecks + '/' + evaluated));
    }
    if (!report.decisionChecks) stats.append(element('p', 'Dati insufficienti per una valutazione operativa.'));
    else if (s.insufficient) stats.append(element('p', 'Campione insufficiente per inferenza: meno di 30 operazioni chiuse. La soglia è un requisito minimo, non una conferma di affidabilità.'));
    if (report.analysis && !report.coverageComplete) stats.append(element('p', 'Copertura incompleta ai confini del periodo richiesto.'));
    if (report.gaps) stats.append(element('div', 'Lacune trigger osservate · ' + report.gaps));
    if (report.entryCancellations?.length) {
      const cancelled = element('details', '');
      cancelled.append(element('summary', 'Ingressi annullati · ' + report.entryCancellations.length));
      for (const row of report.entryCancellations) cancelled.append(element('div',
        when(row.attemptAt) + ' · ' + (title[row.setup] ?? row.setup) + ' · ' + row.reason +
        (row.minimumRR ? ' · R/R all’apertura ' + number(row.executionRR) + ' / minimo ' + number(row.minimumRR) : '')));
      stats.append(cancelled);
    }
    if (report.gapLocked) {
      const interval = report.firstFrozenGap;
      const explanation = report.stoppedAtGap ?
        'Scenario interrotto per dati mancanti con posizione attiva. Risultato parziale · ' +
          report.unprocessedBars + ' candele successive non valutate.' :
        'Posizione congelata all’ultimo prezzo noto. Le candele successive sono consultabili nel Replay.';
      const warning = element('p', explanation + (interval ? ' Lacuna UTC ' +
        new Date(interval.from).toISOString() + ' – ' + new Date(interval.to).toISOString() + '.' : ''));
      warning.className = 'sim-gap-warning';
      stats.append(warning);
    }
    if (report.openTrades?.length) stats.append(element('p', 'Risultato realizzato ' + number(report.realizedNet) + ' ' + (report.currency ?? 'USD') +
      ' · equity valutata a ' + new Date(report.equityMarkedAt).toISOString() + ' · posizione aperta nel CSV.'));

    else if (s.openPositions) stats.append(element('div', 'Il capitale finale include la valutazione della posizione ancora aperta.'));
    const groups = $('sim-groups');
    groups.replaceChildren();
    for (const [kind, list] of Object.entries(s.grouped)) for (const [key, metrics] of Object.entries(list)) {
      const group = { strategy: 'Strategia', instrument: 'Strumento', regime: 'Regime' }[kind];
      groups.append(element('li', group + ' ' + (kind === 'strategy' ? title[key] ?? key : key) + ' · ' +
        metrics.count + ' trade · netto ' + number(metrics.net) + ' · R medio ' + number(metrics.meanR) +
        (metrics.insufficient ? ' · campione < 30' : '')));
    }
    ledger.replaceChildren(...report.trades.slice(-100).reverse().map(trade => {
      const row = element('li', ''), more = element('details', '');
      more.append(element('summary', when(trade.entryAt) + ' · ' +
        (trade.direction > 0 ? 'BUY' : 'SELL') + ' · ' + (title[trade.strategy] ?? trade.strategy) +
        ' · netto ' + number(trade.net) + ' · ' + number(trade.r) + ' R'),
      element('div', 'Segnale ' + when(trade.signalAt) + ' · riferimento ' + number(trade.signalReference) +
        ' · esecuzione ' + number(trade.entryPrice) + ' → ' + number(trade.exitPrice) + ' · ' + trade.reason),
      element('div', 'Score tecnico ' + number(trade.score, 0) + '/100 · ATR ingresso ' + number(trade.entryATR, 5) +
        ' · ' + number(trade.durationMinutes) + ' min · ' + (trade.entrySession ?? '—') + ' · ' + (trade.entryRegime ?? '—') +
        ' · MFE ' + number(trade.mfeR) + ' R · MAE ' + number(trade.maeR) + ' R'));
      if (trade.lots != null) more.append(element('div', 'Lotti ' + trade.lots + ' · margine € ' + number(trade.margin) +
        ' · spread tick ' + trade.spec.spreadTicks + ' → ' + trade.exitSpreadTicks + ' · € per valuta quotata ' +
        number(trade.spec.quoteToEur, 5) + ' → ' + number(trade.exitRate, 5)));
      more.append(element('div', (trade.setupId ? 'Setup ' + trade.setupId + ' · ' : '') +
        'Target ' + number(trade.target) + (trade.finalTargetLabel ? ' (' + trade.finalTargetLabel + ')' : '') +
        ' · stop iniziale ' + number(trade.initialStop) + ' · stop finale ' + number(trade.exitStop) +
        (trade.mfeCandleAt ? ' · candela del MFE ' + when(trade.mfeCandleAt) : '')));
      for (const event of trade.managementEvents ?? []) {
        more.append(element('div', event.type === 'stop-effective' ?
          'Stop protetto ' + number(event.price) + ' · ' + event.policy + ' · attivo ' + when(event.effectiveAt) :
          event.label + ' non eseguito · ' + event.reason));
      }
      for (const partial of trade.partials ?? []) more.append(element('div', partial.label + ' · lotto ' +
        partial.lots + ' · netto ' + number(partial.net)));
      for (const item of trade.contributions ?? []) {
        more.append(element('div', item.label + ' · ' + item.points + '/' + item.weight));
      }
      row.append(more);
      return row;
    }));
    drawEquity($('sim-equity'), reportCurve(report));
  }
  new ResizeObserver(() => drawEquity($('sim-equity'), reportCurve(selectedReport()))).observe($('sim-equity'));
  function updateReplay(force = false) {
    const view = replay?.view() ?? { bars: [], marks: [], position: null, progress: 0, total: 0 };
    chart.render({ key: chartKey, frame: config?.frame, bars: view.bars, marks: view.marks, position: view.position,
      studyLines: [...studyLines(view.study), ...(view.position?.profit?.targets ?? []).map((price, i) => ({
        price, title: 'TP' + (i + 1), from: view.position.entry.at
      }))],
      format: value => number(value, config?.instrument.digits ?? 2) });
    $('replay-counter').textContent = view.progress + ' / ' + view.total + ' candele · ' +
      (view.bars.length ? when(view.bars.at(-1).end) : 'in attesa') +
      (view.gapLocked ? ' · posizione sospesa per lacuna' : view.previous?.reason ? ' · ' + view.previous.reason : '');
    if (force || Date.now() - lastReportAt > 250) {
      showReport(force ? replay?.report() : selectedReport());
      lastReportAt = Date.now();
    }
  }
  function play() {
    if (!replay || timer !== null) return;
    const speed = Number($('replay-speed').value);
    $('sim-play').disabled = true;
    $('sim-pause').disabled = false;
    timer = setInterval(() => {
      if (!replay.step()) { pause(); updateReplay(true); return; }
      updateReplay();
    }, 1000 / speed);
  }
  $('sim-play').onclick = play;
  $('sim-pause').onclick = pause;
  $('sim-next').onclick = () => { pause(); if (replay) { replay.step(); updateReplay(true); } };
  $('sim-reset').onclick = () => { pause(); if (replay) { replay.reset(); updateReplay(true); } };
  $('replay-speed').onchange = () => { if (timer !== null) { pause(); play(); } };
  $('sim-cancel').onclick = () => {
    if (preparing) { preparing.abort(); status('Configurazione broker annullata'); return; }
    pausedAcquisition = currentAcquisition;
    stopTask();
    $('sim-resume').hidden = !pausedAcquisition && !retryTask;
    $('sim-resume').textContent = pausedAcquisition ? 'Riprendi acquisizione' : 'Riprova il test';
    status(pausedAcquisition ? 'Acquisizione sospesa · le pagine completate sono conservate' : 'Elaborazione annullata');
  };
  $('sim-resume').onclick = () => {
    if (running || worker || preparing) return;
    if (pausedAcquisition?.mode === mode) void run({ ...pausedAcquisition, reuse: true });
    else if (mode === 'backtest') void retryTask?.();
  };
  $('sim-result-select').onchange = event => { chosen = Number(event.target.value); showReport(selectedReport()); };
  const exportReports = () => mode === 'backtest' ? segmentReports(reports, validationResult) : replay ? [replay.report()] : [];
  $('sim-export').onclick = () => {
    const items = exportReports();
    if (!items.length) return;
    download('trading-brain-operazioni.csv', resultsCsv(items));
  };
  $('sim-export-daily').onclick = () => {
    const items = exportReports();
    if (!items.length) return;
    download('trading-brain-giornaliero.csv', dailyCsv(items));
  };
  $('sim-export-summary').onclick = () => {
    const items = exportReports();
    if (items.length) download('trading-brain-riepilogo.csv', summaryCsv(items));
  };
  $('sim-export-funnel').onclick = () => {
    const items = exportReports();
    if (items.length) download('trading-brain-funnel.csv', funnelCsv(items));
  };
  const auditReports = () => validationResult?.runs.flatMap(run => run.windows) ?? [];
  $('sim-export-zip').onclick = () => {
    if (!completedHistory || mode !== 'backtest' || !reports.length) return;
    try {
      saveFile('trading-brain-risultati.zip', preparedZip ?? createBacktestZip(reports, completedHistory, [], validationResult));
    } catch (error) {
      status('Esportazione ZIP non riuscita · ' + error.message);
    }
  };
  $('sim-export-history').onclick = () => {
    if (!completedHistory || mode !== 'backtest') return;
    const { dataset, bounds } = completedHistory;
    const audit = [...reports, ...auditReports()];
    download('trading-brain-storico-ohlc.csv', historyCsv(dataset, bounds, audit));
  };
  inputs.variant.onchange = () => {
    $('sim-opening-settings').hidden = inputs.dailyLimit.disabled = inputs.variant.value !== 'opening-pulse';
    $('sim-study-status').hidden = !isPriceStudy(inputs.variant.value);
  };
  async function loadBrokerFields(symbol, account, historical = false, signal) {
    if (!account || !broker.instrument(symbol)) throw new Error('Seleziona un conto demo e uno strumento disponibile');
    const key = account + '|' + symbol;
    const cached = specCache.get(key);
    const pending = cached?.until > Date.now() ? cached.pending : createHistoricalQueue({
      read: request => broker.client.specification(symbol, request.signal)
    }, { recover: (_error, signal) => recoverBroker(account, signal) }).read({ instrument: broker.instrument(symbol), signal }, event => {
      if (signal && event.phase === 'waiting') acquisitionProgress('Specifiche cTrader', null, null, event);
    });
    specCache.set(key, { pending, until: Date.now() + 30_000 });
    let spec;
    try { spec = await pending; }
    catch (error) { specCache.delete(key); throw error; }
    if (signal?.aborted || broker.account() !== account || inputs.instrument.value !== symbol || inputs.source.value !== 'ctrader') {
      throw new Error('Fonte o strumento cambiato');
    }
    const result = capitalFields.applyBroker(spec, broker.quote(symbol), broker.fx?.(spec.quoteCurrency), { historical });
    $('sim-broker-feedback').textContent = [...result.notes, ...result.missing].join(' ');
    refreshPreflight();
    return result;
  }
  $('sim-use-broker').onclick = async () => {
    const button = $('sim-use-broker');
    button.disabled = true;
    try { await loadBrokerFields(inputs.instrument.value, broker?.account(), inputs.fxMode.value === 'history'); }
    catch (error) { $('sim-broker-feedback').textContent = error.message; }
    finally { button.disabled = false; }
  };
  inputs.source.onchange = event => {
    if (event) sourceChosen = true;
    $('simulation-csv-label').hidden = inputs.source.value !== 'csv';
    $('sim-broker-feedback').textContent = '';
    refreshPreflight();
  };
  const presets = {
    'sim-quick-global': QUICK_GLOBAL_AUDIT, 'sim-quick-momentum': QUICK_MOMENTUM, 'sim-quick-fusion': QUICK_FUSION,
    'sim-quick-optimization': { ...QUICK_GLOBAL_AUDIT, lab: OPTIMIZATION_LAB, coverageMode: 'common' },
    'sim-quick-original-risk': QUICK_ORIGINAL_RISK, 'sim-quick-original-holdout': { ...QUICK_ORIGINAL_HOLDOUT, lab: GLOBAL_AUDIT_LAB }
  };
  function renderQuickProfile() {
    const { capital, instrument, frame, profile, source } = labProfile;
    $('sim-quick-profile').textContent = instrument + ' · ' + frame + ' · ' + (profile === 'scalping' ? 'Scalping' : 'Intraday') +
      ' · ' + capital.initial.toLocaleString('it-IT', { style: 'currency', currency: 'EUR' }) + ' simulati';
    const current = broker?.status?.();
    $('sim-quick-connection').textContent = source === 'twelve' ? (hasKey() ? 'Twelve Data · fonte selezionata' : 'Twelve Data · chiave mancante') :
      current?.connected && current.selected ? 'cTrader demo connesso · sola lettura' :
      current?.authorized ? 'cTrader demo · sessione in ripristino' :
      current?.configured === false ? 'Gateway cTrader non configurato' : 'cTrader demo · connessione da verificare';
  }
  function renderLastResult(saved = lastQuickResult(profileStorage())) {
    const target = $('sim-last-summary');
    target.hidden = !saved;
    target.textContent = saved ? 'Ultimo test · ' + saved.label + ' · ' + saved.instrument + ' · fino al ' + dateValue(saved.end) +
      ' UTC · ' + number(saved.net) + ' ' + saved.currency + ' · ' + saved.closed + ' chiuse' +
      (saved.partial ? ' · Campione parziale' : saved.insufficient ? ' · Campione insufficiente' : '') : '';
  }
  function applyProfile() {
    const { instrument, frame, profile, source, threshold, capital, fxMode } = labProfile;
    for (const [name, value] of Object.entries({ instrument, frame, profile, source, threshold, fxMode, capitalModel: 'advanced' })) inputs[name].value = value;
    capitalFields.load(capital, instrument);
    inputs.source.onchange();
  }
  function storeProfile(profile) {
    labProfile = profile;
    renderQuickProfile();
    try { saveQuickProfile(profileStorage(), profile); return true; }
    catch { status('Profilo valido in questa pagina · memoria locale indisponibile'); return false; }
  }
  $('sim-edit-profile').onclick = () => {
    if (preparing || running || worker) return;
    applyProfile();
    status('Modifica i campi e salva il profilo dei test rapidi.');
  };
  $('sim-save-profile').onclick = () => {
    if (preparing || running || worker) return;
    try {
      if (inputs.source.value === 'csv') throw new Error('Per i test rapidi salva cTrader o Twelve Data. Importa CSV nelle impostazioni avanzate.');
      const profile = quickProfile({
        instrument: inputs.instrument.value, frame: inputs.frame.value, profile: inputs.profile.value,
        source: inputs.source.value, threshold: Number(inputs.threshold.value), fxMode: inputs.fxMode.value,
        capital: capitalFields.read(inputs.instrument.value), costVersion: labProfile.costVersion, accepted: labProfile.accepted
      });
      if (storeProfile(profile)) status('Profilo dei test rapidi salvato.');
      $('sim-quick-consent').hidden = true;
      pendingPreset = null;
    } catch (error) { status(error.message); }
  };
  function stopElapsed() {
    clearInterval(elapsedTimer);
    updateElapsed?.();
    updateElapsed = null;
  }
  function startElapsed(start) {
    clearInterval(elapsedTimer);
    const el = $('sim-elapsed');
    el.hidden = false;
    updateElapsed = () => { el.textContent = elapsedText(performance.now() - start); };
    updateElapsed();
    elapsedTimer = setInterval(updateElapsed, 250);
  }
  async function startPreset(id) {
    if (mode !== 'backtest' || running || worker || preparing) return;
    if (labProfile.accepted !== costFingerprint(labProfile)) {
      pendingPreset = id;
      const { capital, source, instrument, fxMode } = labProfile, spec = capital.brokers[instrument];
      const exchange = source === 'ctrader' && fxMode === 'history' ? 'cambio storico D1' : 'cambio EUR fisso ' + spec.quoteToEur;
      $('sim-cost-assumptions').textContent = 'Ipotesi di simulazione · ' + exchange +
        ', spread ' + spec.spreadTicks + ' tick, commissione ' + spec.commissionPerLot + ' €/lotto/lato, slippage ' +
        spec.slippageTicks + ' tick/lato, overnight ' + spec.overnightBps + ' bps/notte, leva 1:' + spec.leverage +
        '. I dati cTrader disponibili sostituiscono le stime corrispondenti. L’accettazione vale finché queste ipotesi restano uguali.';
      $('sim-quick-consent').hidden = false;
      return;
    }
    const job = new AbortController();
    preparing = job;
    const startup = performance.now(), brokerRequests = broker?.client.requestCount ?? 0;
    for (const button of quickButtons) button.disabled = true;
    $('sim-cancel').textContent = 'Annulla';
    $('sim-cancel').hidden = false;
    $('sim-quick-consent').hidden = true;
    $('sim-run-performance').hidden = true;
    startElapsed(startup);
    retryTask = () => startPreset(id);
    $('sim-resume').hidden = true;
    try {
      const holdout = id === 'sim-quick-original-holdout';
      const period = quickPeriod({ holdout, observedUntil: LAST_AUDITED_EXCLUSIVE });
      const kickoff = performance.now() - startup;
      if (labProfile.source === 'ctrader') await connectSimulationBroker(broker, job.signal, status);
      else if (!hasKey()) throw new Error('Configura la chiave Twelve Data nella vista Mercato live.');
      job.signal.throwIfAborted();
      quickTiming = { startup, kickoff, connection: performance.now() - startup - kickoff, brokerRequests };
      const preset = { ...presets[id], ...period };
      form.reset();
      for (const [name, value] of Object.entries(preset)) inputs[name].value = value;
      applyProfile();
      inputs.compare.checked = inputs.fusionMulti.checked = inputs.simRequireCalendar.checked = false;
      inputs.simPartials.checked = inputs.simStructuralTrail.checked = inputs.momentumPartials.checked = false;
      inputs.simBreakeven.checked = true;
      inputs.autoBroker.checked = inputs.reuseHistory.checked = inputs.allowBrokerEstimates.checked = true;
      inputs.fusionMode.value = 'structure';
      fusionSetups.load();
      selectedPreset = $(id).firstChild.textContent.trim();
      inputs.variant.onchange();
      $('sim-manual').open = false;
      refreshPreflight();
      preparing = null;
      await submit({ preventDefault() {} });
    } catch (error) {
      status(job.signal.aborted ? 'Test annullato · archivio OHLC conservato.' : error.message);
    } finally {
      if (preparing === job) preparing = null;
      if (!running && !worker && !preparing) {
        stopElapsed();
        for (const button of quickButtons) button.disabled = false;
        $('sim-cancel').hidden = true;
        $('sim-resume').hidden = !retryTask;
        $('sim-resume').textContent = 'Riprova il test';
      }
      quickTiming = null;
    }
  }
  for (const [id] of Object.entries(presets)) $(id).onclick = () => startPreset(id);
  $('sim-accept-costs').onclick = () => {
    if (!pendingPreset) return;
    const id = pendingPreset;
    pendingPreset = null;
    storeProfile({ ...labProfile, accepted: costFingerprint(labProfile) });
    void startPreset(id);
  };
  inputs.variant.onchange();
  renderQuickProfile();
  renderLastResult();
  refreshPreflight();

  function renderValidation(result) {
    const box = $('sim-validation-results');
    box.replaceChildren();
    if (!result) return;
    const test = result.comparison;
    const section = element('details', '');
    section.open = true;
    section.append(element('summary', (test.descriptiveOnly ? 'Validazione retrospettiva' : 'Fuori campione') + ' · ' + result.windows.length + ' finestre'),
      element('p', 'Regole fisse e capitale azzerato al valore iniziale a ogni finestra. ' +
        (test.descriptiveOnly ? 'Confronto retrospettivo descrittivo. Nessuna inferenza statistica su questi risultati.' :
          'Bootstrap circolare di ' + test.blockDays + ' giorni, confronto con Baseline, correzione di Holm.')));
    const labelFor = id => {
      const row = result.runs.find(run => run.variant === id);
      return row ? title[row.strategy] + (row.label ? ' · ' + row.label : '') : title[id];
    };
    for (const row of test.rows) {
      const item = element('details', '');
      item.append(element('summary', labelFor(row.variant) + ' · ' + row.days + ' giorni / ' + row.trades + ' operazioni'),
        element('p', row.estimate ? 'Differenza media al giorno ' + percent(row.estimate.mean) +
          ' · IC nominale 95% ' + row.estimate.interval.map(percent).join(' → ') +
          ' · p Holm ' + number(row.holmP, 4) : row.analysisOnly ? STUDY_GATE : test.descriptiveOnly ? 'Stima inferenziale omessa.' : row.complete ? 'Campione insufficiente per inferenza.' :
          'Confronto incompleto per copertura o lacune.'));
      const candidate = result.runs.find(run => run.variant === row.variant);
      const baseline = result.runs.find(run => run.variant === (row.reference ?? test.reference));
      candidate.windows.forEach((value, i) => item.append(element('div', dateValue(result.windows[i].start) + ' → ' +
        dateValue(result.windows[i].end - 1) + (value.unavailable || baseline.windows[i].unavailable ? ' · dati insufficienti' : value.analysisOnly ? ' · osservazioni ' + value.processed :
          ' · rendimento ' + number(value.stats.returnPercent) + '% · Core Momentum ' +
          number(baseline.windows[i].stats.returnPercent) + '%'))));
      section.append(item);
    }
    if (result.selection) {
      const selection = element('details', '');
      selection.append(element('summary', 'Selezione su finestre precedenti'),
        element('p', 'Priorità al rendimento netto nei soli periodi precedenti con almeno 30 operazioni. ' +
          'Verifica della selezione sulla finestra successiva.'));
      result.selection.forEach(row => selection.append(element('div', dateValue(row.start) + ' · ' +
        (row.variant ? labelFor(row.variant) + ' · fuori campione ' + number(row.outOfSampleReturn) + '%' : 'campione precedente insufficiente'))));
      section.append(selection);
    }
    const button = element('button', 'CSV fuori campione');
    button.type = 'button';
    button.onclick = () => download('trading-brain-fuori-campione.csv', validationCsv(result));
    section.append(button);
    box.append(section);
  }

  function renderComparison() {
    const all = segmentReports(reports, validationResult);
    const comparison = $('sim-comparison');
    comparison.replaceChildren(comparisonTable(all));
    const groups = quantitativeRank(reports, validationResult);
    const ranking = element('details', '');
    ranking.append(element('summary', 'Classifica descrittiva a parità di condizioni'));
    if (!groups.length) ranking.append(element('p', 'Servono almeno due scenari con copertura equivalente, almeno 30 operazioni ciascuno e condizioni comparabili.'));
    const metricLabels = { profit: 'netto', maxDrawdownPercent: 'drawdown', expectancy: 'expectancy', profitFactor: 'profit factor',
      count: 'operazioni', stability: 'giornate positive', costSensitivity: 'stress dei costi', holdout: 'fuori campione' };
    for (const group of groups) {
      ranking.append(element('p', 'Voci confrontabili, ponderate allo stesso modo · ' +
        group.comparables.map(key => metricLabels[key]).join(', ') +
        (group.comparables.includes('holdout') ? '' : ' · Fuori campione indipendente indisponibile nel confronto')));
      const rows = element('ol', '');
      for (const { report, score } of group.rows) rows.append(element('li', resultLabel(report) + ' · indice ' + number(score * 100, 1)));
      ranking.append(rows);
    }
    comparison.prepend(ranking);
    const select = $('sim-result-select');
    select.replaceChildren();
    options(select, all.map((result, i) => [i, resultLabel(result)]));
    renderValidation(validationResult);
    select.value = String(chosen);
    showReport(selectedReport());
  }

  form.onsubmit = event => {
    selectedPreset = '';
    return submit(event);
  };
  async function submit(event) {
    event.preventDefault();
    if (running || worker || preparing) return;
    const timing = quickTiming ?? { startup: performance.now(), brokerRequests: broker?.client.requestCount ?? 0 };
    startElapsed(timing.startup);
    const from = Date.parse(inputs.start.value + 'T00:00Z');
    const end = Date.parse(inputs.end.value + 'T00:00Z') + DAY;
    const configuration = () => JSON.stringify([...new FormData(form)].map(([name, value]) => [name,
      typeof value === 'string' ? value : value.name ? [value.name, value.size, value.lastModified] : null]));
    const submitted = configuration();
    const source = inputs.source.value;
    const baseInstrument = instrumentFor(inputs.instrument.value);
    const account = source === 'ctrader' || source === 'csv' && baseInstrument?.brokerOnly ? broker?.account() : null;
    const instrument = account ? broker.instrument(inputs.instrument.value) : baseInstrument;
    const historicalStudy = isPriceStudy(inputs.variant.value);
    const capitalModel = historicalStudy ? 'observational' : inputs.capitalModel.value;
    const advanced = capitalModel === 'advanced';
    const lab = mode === 'backtest' && !historicalStudy ? inputs.lab.value : '';
    const capitalComparison = !lab && mode === 'backtest' && advanced && $('sim-capital-compare').checked;
    const originalRisk = lab === ORIGINAL_RISK_LAB;
    const global = lab === GLOBAL_AUDIT_LAB;
    const optimization = lab === OPTIMIZATION_LAB;
    const variants = global ? globalAuditVariants : optimization ? optimizationVariants : originalRisk ? ['baseline'] : momentumLabs.includes(lab) ? momentumVariants : lab === 'fusion' || auditLabs.includes(lab) ? ['institutional-fusion'] : mode === 'backtest' && inputs.compare.checked && !capitalComparison && !historicalStudy && !lab ?
      VARIANTS.filter(([id]) => !isPriceStudy(id)).map(([id]) => id) : [inputs.variant.value];
    let costs, risk, capital, research, filters, validation, opening, fusion, fxHistory, fxCacheKey;
    if (advanced && (source === 'ctrader' || selectedPreset) && !inputs.allowBrokerEstimates.checked) {
      status('Conferma le ipotesi sui costi accanto al pulsante, poi avvia il test.');
      inputs.allowBrokerEstimates.focus();
      stopElapsed();
      return;
    }
    try {
      if ((global || optimization || originalRisk || momentumLabs.includes(lab)) && !advanced) throw new Error('Il confronto Momentum richiede il capitale avanzato EUR');
      if (auditLabs.includes(lab) && !advanced) throw new Error('Il confronto Fusion richiede il capitale avanzato EUR');
      if (capitalModel === 'standard') costs = standardCosts();
      risk = riskSettings(Object.fromEntries(['atrMargin', 'minimumRR', 'trailingATR'].map(key => [key, Number(inputs[key].value)])));
      if (source === 'ctrader' && !account) throw new Error('Collega e seleziona un conto demo cTrader');
      if (source === 'ctrader' && !instrument) throw new Error(baseInstrument?.id + ' · strumento assente dal conto demo selezionato.');
      if (source === 'ctrader' && !instrument.brokerCalendar) throw new Error(instrument.id + ' ' + inputs.frame.value + ' · ' + brokerCalendarLabel(instrument));
      if (source === 'twelve' && baseInstrument?.brokerOnly) throw new Error('CFD cTrader: seleziona cTrader demo come fonte');
      if (!instrument || !(from < end)) throw new Error('Intervallo date non valido');
      if (inputs.variant.value === 'opening-pulse') opening = openingSettings({ dailyLimit: Number(inputs.dailyLimit.value) });
      if (advanced) {
        if (source === 'ctrader') {
          preparing = new AbortController();
          const job = preparing, started = generation;
          const usesHistory = inputs.fxMode.value === 'history';
          $('sim-start').disabled = true;
          $('sim-cancel').hidden = false;
          $('sim-cancel').textContent = 'Annulla configurazione broker';
          status('Lettura specifiche e cambio cTrader');
          try {
            if (inputs.autoBroker.checked) {
              const loaded = await loadBrokerFields(instrument.id, account, usesHistory, job.signal);
              if (loaded.missing.length && !inputs.allowBrokerEstimates.checked) {
                throw new Error(loaded.missing.join(' ') + ' Conferma le stime nel conto EUR o inserisci i valori verificati.');
              }
            }
            if (usesHistory && instrument.quoteCurrency !== 'EUR') {
              if (!instrument.quoteCurrency) throw new Error('Valuta quotata cTrader assente. Seleziona un cambio fisso esplicito.');
              const requiredFrom = historicalWarmup(instrument, inputs.frame.value, from);
              const exchangeFrom = Math.max(0, requiredFrom - 3 * DAY);
              const exchangeTo = Math.min(end, Date.now());
              fxCacheKey = [account, instrument.quoteCurrency, exchangeFrom, exchangeTo].join('|');
              const stored = inputs.reuseHistory.checked ?
                await (await getHistoryCache(account)).readExchange().catch(() => null) : null;
              const legacyKey = [account, instrument.quoteCurrency, Math.max(0, requiredFrom - 8 * DAY), exchangeTo].join('|');
              fxHistory = exchangeCache.get(fxCacheKey);
              if (!fxHistory && (stored?.key === fxCacheKey || stored?.key === legacyKey) && stored.history?.rows?.length) {
                fxHistory = stored.history;
              }
              const cached = stored?.key?.startsWith(account + '|' + instrument.quoteCurrency + '|') ? stored.history : null;
              if (!fxHistory) {
                const exchange = createHistoricalQueue({ read: request => broker.client.conversionHistory({
                  currency: instrument.quoteCurrency, account, from: request.from, before: request.before,
                  limit: request.limit, signal: request.signal
                }) }, { recover: (_error, signal) => recoverBroker(account, signal) });
                $('sim-acquisition-progress').value = 0;
                $('sim-acquisition-diagnostics').textContent = '';
                try {
                  fxHistory = await acquireEuroHistory(exchange, instrument, { from: exchangeFrom, end: exchangeTo, requiredFrom, cached, signal: job.signal,
                    notify: progress => {
                      if (generation !== started || job.signal.aborted) return;
                      acquisitionProgress('Cambio D1 cTrader', null, null, { ...progress, fx: true, total: 1,
                        completed: Number(progress.phase === 'frame-complete') });
                    } });
                } catch (error) {
                  if (!job.signal.aborted) acquisitionProgress('Cambio D1 cTrader', null, null, { phase: 'error', detail: error.message });
                  throw error;
                }
                if (exchangeCache.size >= 8) exchangeCache.delete(exchangeCache.keys().next().value);
                exchangeCache.set(fxCacheKey, fxHistory);
              }
              const firstRate = euroRateAt(fxHistory, from);
              if (!firstRate) {
                exchangeCache.delete(fxCacheKey);
                throw new Error('Cambio storico D1 cTrader · ' + (fxHistory.pair ?? instrument.quoteCurrency) +
                  ' senza una chiusura valida prima dell’inizio del periodo ' + new Date(from).toISOString());
              }
              capitalFields.applyHistoricalRate(firstRate.rate);
            } else if (usesHistory) capitalFields.applyHistoricalRate(1);
            if (job.signal.aborted || generation !== started || inputs.instrument.value !== instrument.id ||
                inputs.source.value !== source || broker.account() !== account || configuration() !== submitted) {
              throw new Error('Configurazione annullata o modificata durante la lettura cTrader. Avvia un nuovo test.');
            }
          } finally {
            if (preparing === job) preparing = null;
            $('sim-cancel').hidden = true;
            $('sim-start').disabled = false;
          }
          refreshPreflight();
        }
        capital = capitalFields.read(instrument.id);
        research = researchSettings({ paths: Number(inputs.paths.value), horizon: Number(inputs.horizon.value),
          ruinFraction: Number(inputs.ruinPercent.value) / 100, losses: Number(inputs.losses.value),
          lossMultiple: Number(inputs.lossMultiple.value) });
      }
      const list = input => input.value.split(',').map(value => Number(value.trim()));
      fusion = { mode: inputs.fusionMode.value, multi: inputs.fusionMulti.checked, setups: { enabled: fusionSetups.read() },
        requireCalendar: inputs.simRequireCalendar.checked, macroBefore: Number(inputs.simMacroBefore.value),
        macroAfter: Number(inputs.simMacroAfter.value),
        adaptive: adaptiveSettings({ preset: inputs.simAdaptive.value || 'custom', enabled: Boolean(inputs.simAdaptive.value) }),
        profit: profitSettings({ enabled: advanced && inputs.simPartials.checked, targets: list(inputs.simTargets),
          fractions: list(inputs.simFractions), breakEven: inputs.simBreakeven.checked, trailingATR: Number(inputs.simProfitTrail.value),
          trailingStructure: inputs.simStructuralTrail.checked, reduceOnAbnormal: Number(inputs.simReduction.value) })
      };
      filters = baselineFilters({ minStopATR: Number(inputs.minStopATR.value), maxStopATR: Number(inputs.maxStopATR.value),
        maxSpreadStop: Number(inputs.maxSpreadPercent.value) / 100, latencyMinutes: Number(inputs.latencyMinutes.value) });
      if (mode === 'backtest' && inputs.validation.value) {
        if (capitalComparison || lab && !global && !optimization && !originalRisk && !auditLabs.includes(lab) && !momentumLabs.includes(lab)) throw new Error('Per la validazione fuori campione usa una configurazione fissata e un confronto separato');
        validation = { evaluationStart: Date.parse(inputs.evaluationStart.value + 'T00:00Z'),
          testDays: Number(inputs.testDays.value), excludeEntireReviewedSample: originalRisk, excludeFusionSample: auditLabs.includes(lab) || momentumLabs.includes(lab), outOfSampleOnly: inputs.validation.value === 'holdout' };
        validationWindows({ start: from, end, ...validation });
        if (!originalRisk && variants.every(id => id === 'baseline')) throw new Error('Scegli una variante da confrontare con la Baseline');
      }
    } catch (error) {
      stopElapsed();
      if (!selectedPreset) $('sim-manual').open = true;
      if (advanced) $('sim-advanced-config').open = true;
      status(error.message);
      return;
    }
    const options = { start: from, end, frame: inputs.frame.value, profile: inputs.profile.value, costs, risk,
      coverageMode: mode === 'backtest' && !validation ? inputs.coverageMode.value : 'integral',
      historical: true, captureHistory: mode === 'backtest', capitalModel, threshold: Number(inputs.threshold.value), variant: variants[0], variants, capital, capitalComparison, research, filters, validation, opening, lab, fusion, momentumPartials: advanced && inputs.momentumPartials.checked };
    timing.configuration = performance.now() - timing.startup - (timing.connection ?? 0) - (timing.kickoff ?? 0);
    const comparison = { model: inputs.compareModel.checked, intelligence: inputs.compareIntelligence.checked,
      referenceFile: inputs.intermarketCsv.files[0], referenceSymbol: inputs.intermarketSymbol.value };
    void run({ instrument, options, mode, source, account, timing, comparison, macroFile: inputs.simCalendar.files[0],
      file: inputs.csv.files[0], reuse: inputs.reuseHistory.checked, fxHistory, fxCacheKey,
      rateMethod: source === 'ctrader' && advanced ? (inputs.fxMode.value === 'history' ? 'historical' : 'estimate') : null });
  };

  function showRetry() {
    $('sim-resume').hidden = !retryTask;
    $('sim-resume').textContent = 'Riprova il test';
  }
  async function run(task) {
    stopTask({ clock: false });
    const current = generation;
    const { instrument, options, source, account, macroFile, file, reuse, fxHistory, fxCacheKey, rateMethod, comparison } = task;
    const timing = task.timing ?? { startup: performance.now(), brokerRequests: broker?.client.requestCount ?? 0 };
    startElapsed(timing.startup);
    const historyStart = performance.now();
    let historyAttempts = 0;
    const { start: from, end, fusion } = options;
    const previous = completedHistory;
    const sameHistory = options.lab === GLOBAL_AUDIT_LAB && previous?.source === source &&
      previous.account === account && previous.file === file && previous.dataset.instrument.id === instrument.id &&
      previous.bounds.start === from && previous.bounds.end === end && previous.bounds.frames[0] === options.frame;
    config = { instrument, frame: options.frame };
    pausedAcquisition = null;
    currentAcquisition = source !== 'csv' ? task : null;
    $('sim-resume').hidden = true;
    $('sim-acquisition').hidden = source === 'csv';
    $('sim-run-performance').hidden = true;
    frameProgress.clear();
    $('sim-acquisition-progress').value = 0;
    $('sim-acquisition-label').textContent = 'Verifica della cache OHLC';
    $('sim-acquisition-diagnostics').textContent = '';
    running = true;
    replay = null;
    pause();
    $('sim-start').disabled = true;
    for (const button of quickButtons) button.disabled = true;
    $('sim-cancel').textContent = source !== 'csv' ? 'Annulla acquisizione' : 'Annulla elaborazione';
    $('sim-cancel').hidden = false;
    $('sim-output').hidden = mode === 'replay' || !completedHistory;
    controller = new AbortController();
    const { signal } = controller;
    try {
      if (macroFile?.size > 2_000_000) throw new RangeError('Calendario troppo grande');
      if (macroFile) fusion.calendar = importCalendar(await macroFile.text());
      if (comparison?.model) {
        const model=researchModel?.();
        if (options.validation || task.mode!=='backtest') throw Error('Avvia il confronto ML separatamente in modalità backtest');
        if(!model || options.start<=model.observedThrough)throw Error('Importa un modello e scegli un periodo interamente successivo ai dati osservati dal modello');
        options.variants=['baseline'];
        options.lab=null;
        options.capitalComparison=false;
        options.scenarios=[{variant:'baseline',scenarioKey:'baseline',labLabel:'Original'},
          {variant:'baseline',scenarioKey:'baseline@ml',labLabel:'Original · filtro ML di ricerca',model}];
      }
      if (comparison?.intelligence) {
        if (options.validation || task.mode !== 'backtest') throw Error('Avvia il confronto Intelligence in modalità backtest senza un secondo confronto');
        const candidate=options.scenarios?.find(row=>row.model);
        const referenceFile = comparison.referenceFile;
        const symbol=comparison.referenceSymbol;
        if(!macroFile || !referenceFile || symbol===instrument.id)throw Error('Per il confronto servono il calendario point-in-time e un CSV guida di un altro strumento');
        if(referenceFile.size>15_000_000)throw Error('CSV guida troppo grande');
        const reference=importCsv(await referenceFile.text(),instrumentFor(symbol),options.frame);
        const references={[symbol]:reference.series[options.frame]};
        options.variants=['baseline'];
        options.lab=null;
        options.capitalComparison=false;
        options.scenarios=['technical','macro','intermarket','full'].map(mode=>({variant:'baseline',scenarioKey:'baseline@'+mode,
          labLabel:'Intelligence · '+mode,intelligence:{mode,references,requireData:true}}));
        if(candidate)options.scenarios.push(candidate,{...candidate,scenarioKey:'baseline@full-ml',labLabel:'Intelligence + ML · ricerca',
          intelligence:{mode:'full',references,requireData:true}});

      }
      const framesNeeded = simulationFrames(options);
      let dataset;
      const reusable = sameHistory && (previous.rawDataset ?? previous.dataset);
      const plan = reusable && prepareHistoricalContext(reusable, options);
      if (reusable && (source === 'csv' || !historicalContextError(plan, reusable, options))) {
        dataset = reusable;
        $('sim-acquisition-label').textContent = 'Storico già acquisito riutilizzato';
      } else if (source === 'csv') {
        if (!file || file.size > 12_000_000) throw new Error('Scegli un CSV fino a 12 MB');
        const content = await file.text();
        const brokerHistory = instrument.brokerOnly || historyUsesBroker(content);
        const csvInstrument = brokerHistory ? broker?.instrument(instrument.id) : instrument;
        if (brokerHistory && !(broker?.account() && csvInstrument?.brokerCalendar)) {
          throw new Error('Ricollega il conto cTrader con lo strumento e il calendario per importare questo CSV');
        }
        dataset = importCsv(content, csvInstrument, options.frame);
      } else {
        if (source === 'ctrader' && broker.account() !== account) await recoverBroker(account, signal);
        const cache = await getHistoryCache(account);
        if (cacheVolatile) $('sim-acquisition-diagnostics').textContent = 'IndexedDB non disponibile · cache valida in questa pagina';
        const authorized = source === 'ctrader' ? { sourceName: 'cTrader demo (OHLC provider)', read: request => {
          if (broker.account() != null && broker.account() !== account) throw new Error('Conto demo cambiato');
          historyAttempts++;
          return broker.client.read(request);
        } } : { read: request => {
          if (!hasKey()) throw new Error('Configura la chiave Twelve Data nella vista Mercato live');
          historyAttempts++;
          return adapter.read(request);
        } };
        dataset = await acquireSimulationHistory(authorized, instrument, options, { cache, reuse, signal,
          queueOptions: source === 'ctrader' ? { recover: (_error, signal) => recoverBroker(account, signal) } : undefined,
          onProgress: (...items) => { if (current === generation) acquisitionProgress(...items); } });
      }
      if (current !== generation) return;
      timing.history = performance.now() - historyStart;
      const prepareStart = performance.now();
      if (options.validation?.excludeEntireReviewedSample) dataset = withoutReviewedSample(dataset);
      const rawDataset = dataset;
      if (fxHistory) {
        try { dataset = withHistoricalEuroRates(dataset, fxHistory, options.frame); }
        catch (error) {
          exchangeCache.delete(fxCacheKey);
          const exchangeStore = await getHistoryCache(account);
          await exchangeStore.saveExchange(null).catch(() => {});
          throw error;
        }
        const exchangeStore = await getHistoryCache(account);
        void exchangeStore.saveExchange({ key: fxCacheKey, history: fxHistory }).catch(() => {});
      }
      else if (rateMethod) dataset = { ...dataset, executionRates: rateMethod === 'estimate' ?
        'Cambio fisso di simulazione' : 'Strumento quotato in EUR (1:1)' };
      timing.data = performance.now() - prepareStart;
      currentAcquisition = null;
      clearCountdown();
      if (current !== generation) return;
      if (!dataset.series[options.frame]?.some(bar => bar.end >= from && bar.end < end)) {
        throw new Error(instrument.id + ' ' + options.frame + ' · nessuna candela confermata dal ' +
          new Date(from).toISOString() + ' al ' + new Date(end).toISOString() +
          (dataset.warnings.length ? ' · ' + dataset.warnings.join(' · ') : ''));
      }
      status(dataset.source + (dataset.warnings.length ? ' · ' + dataset.warnings.join(' · ') : ''));
      if (mode === 'replay') {
        const historicalPlan = prepareHistoricalContext(dataset, options);
        const error = historicalContextError(historicalPlan, dataset, options);
        if (error) throw new RangeError(error);
        replay = createSimulation(dataset, { ...options, historicalPlan });
        chartKey = instrument.id + '|' + options.frame + '|' + from;
        $('sim-output').hidden = false;
        $('sim-play').disabled = false;
        updateReplay(true);
      } else {
        $('sim-cancel').textContent = 'Annulla elaborazione';
        status('Controllo preliminare della copertura causale · ' + framesNeeded.join(', '));
        worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
        worker.onerror = () => { stopTask(); showRetry(); status('Errore di avvio del worker. Dati OHLC conservati.'); };
        worker.onmessage = ({ data }) => {
          if (current !== generation) return;
          if (data.progress?.phase) status(data.progress.phase);
          else if (data.progress) {
            const { variant, count, scenario, totalScenarios } = data.progress;
            status('Backtest · scenario ' + scenario + '/' + totalScenarios + ' · ' + (title[variant] ?? variant) +
              ' · ' + count + ' candele valutate');
          } else {
            stopTask();
            if (data.error) { status(data.error); showRetry(); return; }
            reports = data.results;
            validationResult = data.validation ?? null;
            preparedZip = data.zip ?? null;
            chosen = 0;
            retryTask = null;
            const preferred = options.validation?.outOfSampleOnly ? validationResult?.runs.flatMap(row => row.windows) : reports;
            const reference = preferred?.find(row => !row.unavailable && !row.analysisOnly);
            if (reference) renderLastResult(lastQuickResult(profileStorage(), {
              label: selectedPreset || resultLabel(reference), instrument: reference.instrument, end: reference.end - 1,
              net: reference.stats.profit, closed: reference.stats.count, currency: reference.currency ?? 'USD',
              partial: !reference.coverageComplete, insufficient: reference.stats.insufficient
            }));
            const ms = value => Math.round(value ?? 0) + ' ms';
            const mem = data.telemetry?.heapSample;
            const gatewayRequests = (broker?.client.requestCount ?? 0) - timing.brokerRequests;
            $('sim-perf-values').textContent = [
              'Avvio ' + ms(timing.kickoff), 'Connessione ' + ms(timing.connection), 'Configurazione e FX ' + ms(timing.configuration),
              'Storico OHLC ' + ms(timing.history), 'Preparazione ' + ms(timing.data + (data.telemetry?.prepareMs ?? 0)),
              'Indicatori di contesto ' + ms(data.telemetry?.indicatorsMs), 'Backtest totale ' + ms(data.telemetry?.backtestMs),
              'ZIP ' + ms(data.telemetry?.zipMs), mem == null ? 'Picco heap worker non esposto dal browser' :
                'Massimo heap campionato ' + (mem / 1048576).toFixed(1) + ' MiB',
              'Tentativi OHLC ' + historyAttempts + (source === 'ctrader' ? ' · HTTP gateway durante il test ' + gatewayRequests : '')
            ].join(' · ');
            $('sim-run-performance').hidden = false;
            completedHistory = { dataset, rawDataset, bounds: { start: from, end, frames: framesNeeded },
              source, account, file, validation: options.validation };
            $('sim-export-history').hidden = $('sim-export-zip').hidden = false;
            $('sim-output').hidden = false;
            const warnings = [...new Set(reports.flatMap(report => report.warnings))];
            status(dataset.source + (warnings.length ? ' · ' + warnings.join(' · ') : '') +
              (data.zipError ? ' · ZIP: ' + data.zipError : ' · Risultati pronti'));
            renderComparison();
          }
        };
        worker.postMessage({ dataset, options, bounds: { start: from, end, frames: framesNeeded } });
      }
    } catch (error) {
      if (current === generation) {
        stopElapsed();
        status(error.message);
        showRetry();
      }
    } finally {
      if (current === generation) running = false;
      if (!worker && current === generation) {
        $('sim-start').disabled = false;
        for (const button of quickButtons) button.disabled = false;
        $('sim-cancel').hidden = true;
        controller = null;
      }
    }
  }
  return {
    busy: activeHistory,
    brokerUpdated: renderQuickProfile,
    invalidateBroker() {
      specCache.clear();
      exchangeCache.clear();
      preparing?.abort();
      if (currentAcquisition?.source === 'ctrader') { stopTask(); status('Acquisizione interrotta: conto demo cambiato'); }
    },
    select(next, { preserveBacktest = false } = {}) {
      if (preserveBacktest && next === 'live' && mode === 'backtest') {
        panel.hidden = true;
        return;
      }
      if (mode !== next) {
        if (next !== 'backtest') selectedPreset = '';
        preparing?.abort();
        if (currentAcquisition) pausedAcquisition = currentAcquisition;
        pause();
        stopTask();
      }
      panel.hidden = next === 'live';
      if (next === 'live') return;
      if (mode !== next) {
        $('sim-output').hidden = next !== 'backtest' || !completedHistory;
        $('sim-manual').open = next === 'replay';
      }
      mode = next;
      if (!sourceChosen && marketSource) {
        inputs.source.value = marketSource();
        inputs.source.onchange();
      }
      $('sim-resume').hidden = pausedAcquisition?.mode !== mode && !(mode === 'backtest' && retryTask);
      $('sim-replay').hidden = mode !== 'replay';
      $('sim-comparison').hidden = mode !== 'backtest';
      $('sim-result-select').hidden = mode !== 'backtest';
      $('sim-compare-label').hidden = mode !== 'backtest';
      $('sim-capital-compare-label').hidden = mode !== 'backtest';
      $('sim-validation').hidden = mode !== 'backtest';
      $('sim-lab-selector').hidden = mode !== 'backtest';
      $('sim-quick-overview').hidden = $('sim-quick-settings').hidden = $('sim-presets').hidden = mode !== 'backtest';
      $('sim-quick-consent').hidden = mode !== 'backtest' || !pendingPreset;
      renderQuickProfile();
      for (const button of quickButtons) button.hidden = mode !== 'backtest';
      if (mode === 'replay') $('sim-manual').open = true;
      $('sim-export-history').hidden = $('sim-export-zip').hidden = mode !== 'backtest' || !completedHistory;
      refreshPreflight();
      $('sim-start').textContent = mode === 'backtest' ? 'Calcola backtest' : 'Prepara replay';
      if (mode === 'replay' && replay) updateReplay(true);
    }
  };
}
