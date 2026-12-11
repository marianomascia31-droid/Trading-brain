import { createDemoPanel } from './broker/demo-panel.js';
import { BUILT_IN, assignStrategy, availableInputs, catalogueProfile, customCandidates, decideCustom, lookup, ruleValue, terminalTasks } from './terminal/strategy.js';
import { executionTime, observeCustomExit, processTerminalQuote, quoteIsFresh } from './terminal/execution.js';
import { linkDemoSignal, sampleJournal } from './terminal/journal.js';
import { createTerminalPanel } from './terminal/panel.js';
import { brokerConnectionMessage, createMobileShell, mobileRoutes } from './mobile-shell.js';
import { createOperationalMobile } from './live/mobile-operational.js';
import { manualSignal } from './live/professional.js';
import { androidAction, androidShell } from './android-platform.js';
import { dailyDashboard } from './live/dashboard.js';
import { modeOf, paperEmergency, paperHalted, updateExecution } from './live/execution-control.js';
import { readResearchModel } from './research/ml.js';
import { intelligenceAssessment, intelligenceModes } from './research/intelligence.js';
import { MANAGEMENT, RESEARCH_MANAGEMENT, observeResearchExit, researchRisk } from './simulation/management.js';
import { ADAPTIVE_SELECTOR, evaluateAdaptiveSelector, MOMENTUM_FILTERS, momentumFilterIssue } from './strategies/optimization.js';
import { isOptimizedMomentum } from './simulation/baseline-variants.js';
import { FUSION_VARIANTS, fusionVariantSetup } from './simulation/data.js';
import { MOMENTUM, evaluateMomentum, isMomentum, requiresMomentumGuide, momentumScheduledExit, momentumSpread } from './momentum/variants.js';
import { brokerCalendarLabel, isBrokerCoarse } from './broker/calendar.js';
import { createBrokerClient } from './broker/client.js';
import { createBrokerPanel } from './broker/panel.js';
import { createSetupControls } from './institutional/setup-controls.js';
import { enabledFusionSetups, pruneFusionSetups } from './institutional/setups.js';
import { createFusion, evaluateFusion, mergeFusion, observeFusion, FUSION, FUSION_MODES } from './institutional/decision.js';
import { institutionalSettings } from './institutional/price-action.js';
import { adaptiveSettings } from './institutional/adaptive-risk.js';
import { profitSettings } from './institutional/profit.js';
import { compareReturns, importedCalendarAt, importCalendar, macroAssessment, reactionStudy, INTERMARKET } from './institutional/inputs.js';
import { frames, inspectBars, MINUTE, instrumentFor, instruments, seriesKey, tradingSession } from './market.js';
import { createFeed, createTwelveDataAdapter } from './feed.js';
import { configure, ENTRY_AGE, initialState, processBatch } from './engine.js';
import { baseline, strongest } from './strategy.js';
import { createBrowserPlatform } from './platform.js';
import { OPERATING_PROFILES, applyOperatingProfile, operatingProfile } from './capital/operating-profiles.js';
import { estimatePaperTrade, tradeTicket } from './live/trade-ticket.js';
import { createChart, chartBars } from './chart.js';
import { marketContext, updateMarketIntelligence } from './intelligence/context.js';
import { intelligenceSeries } from './intelligence/integration.js';
import { createIntelligencePanel } from './intelligence/panel.js';
import { dataStatus, ingestNative, recordFeedFailure, refreshDue, requestAnchor, warmupRequest } from './multi-timeframe/data.js';
import { multiTimeframeContext, resolveRoles } from './multi-timeframe/analysis.js';
import { migrateBrokerTiming, multiDataFor } from './multi-timeframe/integration.js';
import { budgetStatus, configureBudget, createBudget, createBudgetedAdapter } from './multi-timeframe/budget.js';
import { createRoleInputs, renderMultiPanel } from './multi-timeframe/panel.js';
import { APP_VERSION, renderDiagnostics } from './diagnostics.js';
import { evaluateDecision } from './strategies/decision.js';
import { strategyLabel, strategyReason } from './strategies/names.js';
import { createPriceStudy, isPriceStudy, observeStructureStudy, priceStudyContext, studyLines } from './price-action/modules.js';
import { ingestOpeningMinutes, nextOpeningRequest, openingSettings } from './price-action/opening-pulse.js';
import { renderPriceStudy } from './price-action/panel.js';
import { strategies } from './strategies/registry.js';
import { riskSettings, updateRiskAtClose } from './strategies/risk.js';
import { expectedTrigger, renderDecisionDiagnostics } from './decision-diagnostics.js';
import { createSimulationPanel } from './simulation/panel.js';
import { createCapitalFields } from './capital/panel.js';
import { configurePaperCapital, observePaperDay, paperCapitalHooks } from './capital/paper.js';
import { capitalStatus, capitalSettings, PROFILES, valueCapitalTrade } from './capital/engine.js';
import { dailyBlock, dailySummary, dayKey } from './capital/daily.js';
import { claimLocalAlerts, dailyAlerts, feedAlert, radarAlerts, recordAlert, tradeAlert } from './live/alerts.js';
import { createLivePanels } from './live/panel.js';
import { baselineObservation, radarObservation } from './live/scanner.js';
import { monitoringStatus, monitorRecovery, operationalTrigger, planLiveRequests, requestIsDue } from './live/scheduler.js';
import { queueStopOut } from './live/risk-guard.js';

const $ = id => document.getElementById(id);
const isolatedPreview = document.querySelector('meta[name=trading-brain-storage]')?.content === 'preview';
const platform = createBrowserPlatform(isolatedPreview ? 'preview' : 'standalone');
const chart = createChart($('cv'), $('wrap'));
const intelligence = createIntelligencePanel($('intelligence'), render);
const failures = new Map(), pending = new Map();
const frameList = Object.keys(frames);
const roleInputs = createRoleInputs($('mtf-role-fields'));
const date = time => time == null ? '—' : new Date(time).toLocaleString('it-IT');
const reason = {
  REGOLA_STRATEGIA: 'Uscita da regola della strategia',
  STOP: 'Stop loss', STOP_OUT: 'Stop-out virtuale su margine', STOP_GAP: 'Stop con gap al prezzo di apertura',
  STOP_AMBIGUO: 'Stop prioritario: entrambi i livelli toccati',
  TARGET: 'Take profit', TARGET_GAP: 'Gap favorevole: fill al target',
  SCORE_OPPOSTO: 'Score opposto: fill all’apertura successiva',
  INVALIDAZIONE_STRUTTURALE: 'Invalidazione strutturale',
  DETERIORAMENTO_MOMENTUM: 'Deterioramento del momentum',
  CAMBIO_REGIME: 'Cambio di regime',
  KILL_SWITCH_PAPER: 'Chiusura paper richiesta',
  DURATA_MOMENTUM: 'Durata massima Momentum',
  CAMBIO_SCENARIO: 'Cambio di scenario confermato'
};
let state = initialState(), store, twelveStore, id = instruments[0].id, frame = 'M15';
let key = platform.readKey(), storageError = '', viewSince = Date.now(), instrumentSince = viewSince, expanded = false, drawing = '';
let minuteView = false;
let running = false, rerun = false, credentialVersion = 0;
let terminalCursor = 0, quoteDispatch, noticePosition;
let scannerCursor = 0, openingCursor = 0, lastPause = null, resumeAt = Date.now(), alertDispatch = null;
const savedMarket = platform.readMarketSource();
let marketSource = savedMarket.source, brokerAccount = savedMarket.account, brokerStatus = {}, switchingSource = 0;
let lastMobileQuoteRender = 0;
let loadingSource = null, sourceError = '', brokerWakeup, brokerWakeupAt = 0;
const brokerApi = createBrokerClient();
const sourceReady = () => marketSource === 'twelve' ? Boolean(key) :
  Boolean(brokerStatus.connected && brokerAccount && brokerStatus.selected === brokerAccount);
function marketInstrument(symbol) {
  const base = instrumentFor(symbol), spec = brokerStatus.symbols?.[symbol];
  return base && spec && brokerStatus.selected ? { ...base, digits: spec.digits ?? base.digits, brokerSource: 'ctrader',
    brokerAccount: brokerStatus.selected, quoteCurrency: spec.quoteCurrency, brokerCalendar: spec.calendar, brokerCalendarInfo: spec.calendarInfo } : null;
}
const calendarStamp = instrument => JSON.stringify(instrument?.brokerCalendar ?? null);
const calendarRequested = series => series?.brokerCalendarAttempt ?? series?.brokerCalendarStamp;
const brokerRetryAt = () => Math.max(brokerStatus.historyBudget?.retryAt ?? 0, brokerApi.retryAt);
const brokerBudget = () => ({ ...brokerStatus.historyBudget, retryAt: brokerRetryAt() });
const brokerCalendarChanged = (status, previous) =>
  [...new Set([...Object.keys(status.symbols ?? {}), ...Object.keys(previous.symbols ?? {})])].some(symbol =>
    JSON.stringify(status.symbols?.[symbol]?.calendar ?? null) !== JSON.stringify(previous.symbols?.[symbol]?.calendar ?? null));
const currentInstrument = symbol => marketSource === 'ctrader' ?
  (sourceReady() ? marketInstrument(symbol) : null) ?? state.multiTimeframe?.[symbol]?.instrument ?? instrumentFor(symbol) :
  instrumentFor(symbol);
const supported = symbol => marketSource === 'ctrader' ? Boolean(marketInstrument(symbol) || state.multiTimeframe?.[symbol]?.instrument?.brokerCalendar) : Boolean(instrumentFor(symbol) && !instrumentFor(symbol).brokerOnly);
const liveQuotes = () => marketSource === 'ctrader' && sourceReady() ? brokerStatus.quotes ?? {} : {};
const budgetedAdapter = createBudgetedAdapter(createTwelveDataAdapter(() => key), () => twelveStore ?? store);
const feed = createFeed({ read: request => marketSource === 'ctrader' ? brokerApi.read(request) : budgetedAdapter.read(request) });
const paperFields = createCapitalFields($('paper-fields'));
const eur = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
const modelKey='trading-brain-research-model';
function savedResearchModel() {
  try {const raw=localStorage.getItem(modelKey);return raw?readResearchModel(raw):null;}catch{return null;}
}
function renderResearch() {
  const model=savedResearchModel(), target=$('research-status');
  const metrics=model?.walkForward?.at?.(-1)?.metrics;
  if(!model){target.textContent='Nessun modello caricato';return;}
  target.textContent=model.version+' · '+String(model.dataset??'')+' · dati osservati fino a '+new Date(model.observedThrough).toISOString()+
    (Number.isFinite(metrics?.brier)?' · Brier '+metrics.brier.toFixed(3)+' · riferimento '+Number(metrics.referenceBrier).toFixed(3):'')+
    (Number.isFinite(metrics?.featureOutsideTrainScale)?' · feature fuori scala '+(metrics.featureOutsideTrainScale*100).toFixed(1)+'%':'')+
    ' · ricerca, inferenza operativa disattivata';
}
$('research-model').onchange=async event=>{
  try{
    const file=event.target.files[0];
    if(!file||file.size>150000)throw Error('Modello JSON assente o troppo grande');
    const model=readResearchModel(await file.text());
    localStorage.setItem(modelKey,JSON.stringify(model));
    renderResearch();
  }catch(error){$('research-status').textContent=error.message;}
};
$('research-disable').onclick=()=>{localStorage.removeItem(modelKey);renderResearch();};
renderResearch();
const simulator = createSimulationPanel($('simulation'), { adapter: budgetedAdapter, hasKey: () => Boolean(key && twelveStore), openHistory: platform.openHistory, marketSource: () => marketSource,
  researchModel:savedResearchModel, broker: { client: brokerApi, status: () => brokerStatus,
    refresh: () => brokerPanel.refresh(), preferredAccount: () => brokerAccount, account: () => brokerStatus.connected ? brokerStatus.selected : null,
    instrument: marketInstrument, quote: symbol => brokerStatus.quotes?.[symbol], fx: currency => brokerStatus.fx?.[currency], openHistory: platform.openBrokerHistory } });
let appMode = 'live', liveTab = 'chart';
const inBacktest = () => appMode === 'backtest' || appMode === 'live' && simulator.busy();
const selected = () => seriesKey(id, frame);
const individual = root => strategies.some(entry => entry.id === root.decisionMode);
const fusionOnly = root => root.decisionMode === FUSION || Boolean(fusionVariantSetup(root.decisionMode));
const liveMomentumFilter = mode => mode === 'baseline-no-range' || isOptimizedMomentum(mode);
const isExperimental = root => ['experimental', ADAPTIVE_SELECTOR].includes(root.decisionMode) || fusionOnly(root) || individual(root);
const enabledFor = root => individual(root) ? [root.decisionMode] : root.enabledStrategies;
const usesTopDown = root => isExperimental(root) || requiresMomentumGuide(root.decisionMode);
const usesDecision = root => isExperimental(root) || isMomentum(root.decisionMode);
const usesFusion = root => fusionOnly(root) || root.decisionMode === 'experimental' && root.fusionOptions?.multi;
const effectiveRisk = root => riskSettings({ minimumScore: root.config.threshold, ...(root.experimentalRisk ?? {}) });
const profileFor = root => ({ profile: root.multiProfile ?? 'intraday', roles: root.multiRoles?.[root.multiProfile ?? 'intraday'] });
const rolesFor = root => {
  const { profile, roles } = profileFor(root);
  return resolveRoles(profile, roles);
};
const triggerFor = root => {
  const resolved = rolesFor(root);
  return resolved.trigger ?? resolved.setup;
};
const activeTrigger = root => root.decisionMode === 'momentum-scalping' ? 'M5' : usesTopDown(root) ? triggerFor(root) : null;
function assistantCatalogue(root, row) {
  const mode = root.decisionMode ?? 'baseline';
  if (isPriceStudy(mode)) return null;
  const guided = usesTopDown(root);
  return { ...catalogueProfile(row, activeTrigger(root), guided ? rolesFor(root) : {}),
    name: strategyLabel(mode), mode };
}
function momentumAssessment(current, archive, interval, bar, at, snapshot, history) {
  const technical = archive.series[interval].intelligence;
  const context = () => technical.cursor && technical.observedAt <= at ? marketContext(technical, { asOf: at }) : null;
  const spec = current.paperCapital?.settings.brokers[archive.instrument.id];
  return evaluateMomentum({ variant: current.decisionMode, history, bar, at, frame: interval, threshold: current.config.threshold,
    context, snapshot: requiresMomentumGuide(current.decisionMode) ? snapshot(profileFor(current)) : null,
    spread: momentumSpread(spec, bar), spec, capitalAvailable: Boolean(spec && current.paperCapital?.enabled), partials: current.momentumPartials });
}
function scheduleBrokerResume() {
  const at = brokerRetryAt();
  if (at <= Date.now() || at === brokerWakeupAt) return;
  clearTimeout(brokerWakeup);
  brokerWakeupAt = at;
  brokerWakeup = setTimeout(() => {
    brokerWakeupAt = 0;
    if (marketSource === 'ctrader' && platform.visible()) {
      if (brokerRetryAt() > Date.now()) scheduleBrokerResume();
      else void refresh();
    }
  }, at - Date.now() + 100);
}
function renderBrokerQuote() {
  const panel = $('broker-chart-quote'), quote = liveQuotes()[id];
  panel.hidden = !quote?.at;
  panel.textContent = quote?.at ?
    'cTrader · Bid ' + format(id, quote.bid) + ' · Ask ' + format(id, quote.ask) +
    ' · Spread ' + format(id, quote.spread) + (Date.now() - quote.at > 15_000 ? ' · obsoleto' : '') : '';
}
async function activateMarket(source, { restore = false } = {}) {
  const account = source === 'ctrader' ? (restore ? savedMarket.account : brokerStatus.selected) : null;
  if (source === 'ctrader' && !(account && (restore || brokerStatus.connected))) throw new Error('Seleziona un conto demo connesso');
  const sequence = ++switchingSource;
  loadingSource = sequence;
  try {
    const nextStore = source === 'ctrader' ? await platform.openBrokerState(account) : twelveStore;
    if (!nextStore) throw new Error('Archivio locale della fonte non disponibile');
    let next = await nextStore.read();
    if (source === 'ctrader' && next.brokerTimingVersion !== 3) next = await nextStore.update(migrateBrokerTiming);
    if (sequence !== switchingSource || !restore && source === 'ctrader' && account !== brokerStatus.selected) return;
    if (!restore) platform.writeMarketSource(source, account);
    credentialVersion++;
    feed.invalidate();
    simulator.invalidateBroker();
    failures.clear();
    pending.clear();
    store = nextStore;
    marketSource = source;
    brokerAccount = account;
    sourceError = '';
    state = next;
    id = next.view?.instrument && instrumentFor(next.view.instrument) &&
      (restore || supported(next.view.instrument)) ? next.view.instrument :
      source === 'ctrader' ? Object.keys(brokerStatus.symbols ?? {}).find(supported) ?? 'XAU/USD' : 'XAU/USD';
    frame = frames[next.view?.frame] ? next.view.frame : 'M15';
    viewSince = instrumentSince = resumeAt = Date.now();
    brokerPanel.setSource(source);
    render();
    void refreshChart();
    void refresh();
  } finally {
    if (loadingSource === sequence) loadingSource = null;
  }
}

const brokerPanel = createBrokerPanel($('broker-panel'), {
  client: brokerApi, selectedInstrument: () => id,
  onStatus(status) {
    const previous = brokerStatus;
    brokerStatus = status;
    simulator.brokerUpdated();
    if (sourceReady() && marketSource === 'ctrader') void observeTerminalQuotes();
    const statusChanged = previous.connected !== status.connected || previous.selected !== status.selected || previous.error !== status.error;
    if (statusChanged || liveTab === 'connection' || Date.now() - lastMobileQuoteRender >= 4000) {
      lastMobileQuoteRender = Date.now();
      renderShellSummary();
    }
    if (liveTab === 'monitor') void refreshPortfolio();
    if (marketSource !== 'ctrader' || loadingSource) return;
    scheduleBrokerResume();
    if (status.connected !== previous.connected && (previous.selected || status.selected)) {
      const at=Date.now();
      void change(current=>{
        recordAlert(current,{id:'gateway|'+Boolean(status.connected)+'|'+at,
          types:[status.connected?'connection':'feed'],at,reason:status.connected?'cTrader demo riconnesso':'cTrader demo disconnesso'});
      });
    }
    if (status.selected !== brokerAccount && status.selected && status.connected) {
      void activateMarket('ctrader').catch(error => { sourceError = error.message; render(); });
    } else if (sourceReady() && brokerCalendarChanged(status, previous)) {
      credentialVersion++;
      feed.invalidate();
      pending.clear();
      failures.clear();
      void refreshChart({ reconnect: true });
      void refresh();
      render();
    } else if (status.connected !== previous.connected || status.selected !== previous.selected || status.error !== previous.error) {
      if (!sourceReady()) { credentialVersion++; feed.invalidate(); pending.clear(); }
      else if (!previous.connected || previous.selected !== brokerAccount) {
        failures.clear();
        void refreshChart({ reconnect: true });
      }
      render();
      void refresh();
    }
    if (JSON.stringify(status.symbols?.[id]?.calendarInfo) !== JSON.stringify(previous.symbols?.[id]?.calendarInfo)) render();
    if ($('multi-timeframe').open || $('diagnostics').open) {
      const current = status.historyBudget, before = previous.historyBudget;
      if (current?.usedMinute !== before?.usedMinute || current?.retryAt !== before?.retryAt || current?.pending !== before?.pending) render();
    }
    renderBrokerQuote();
    if (liveTab === 'scanner' && (statusChanged || Date.now() - lastMobileQuoteRender < 50)) renderLivePanels();
    if (liveTab === 'chart') {
      const currentQuote = liveQuotes()[id], now = Date.now();
      if (currentQuote?.at <= now && now - currentQuote.at <= 15_000 &&
          Number.isFinite(currentQuote.bid) && Number.isFinite(currentQuote.ask)) {
        $('last').textContent = format(id, (currentQuote.bid + currentQuote.ask) / 2);
        $('price-source').textContent = 'Medio Bid/Ask';
      } else if ($('price-source').textContent === 'Medio Bid/Ask') render();
    }
    if ($('instrument-sheet').open && (status.selected !== previous.selected || status.connected !== previous.connected ||
        Object.keys(status.symbols ?? {}).join() !== Object.keys(previous.symbols ?? {}).join())) mobile.catalog();
  },
  onSource: async source => {
    try { await activateMarket(source); }
    finally { brokerPanel.setSource(marketSource); }
  },
  onSelect: () => simulator.invalidateBroker(),
  onDisconnect: () => simulator.invalidateBroker()
});
const brokerToggle = $('broker-panel');
brokerToggle.addEventListener('toggle', () => { if (brokerToggle.open) void brokerPanel.refresh(); });
setInterval(() => {
  if (!document.hidden && !simulator.busy() && (brokerToggle.open || marketSource === 'ctrader' || document.querySelector('#simulation-form [name=source]').value === 'ctrader')) {
    void brokerPanel.refresh();
  }
}, 1200);
setInterval(() => {
  void refreshChart();
  void refreshBrokerMinutes();
  if (liveTab === 'signals' && platform.visible()) renderShellSummary();
}, 12_000);
const oauthReturn = new URL(location.href);
const returnedFromBroker = oauthReturn.searchParams.has('broker');
if (returnedFromBroker) {
  const result = oauthReturn.searchParams.get('broker');
  oauthReturn.searchParams.delete('broker');
  globalThis.history.replaceState(null, '', oauthReturn);
  brokerToggle.open = true;
  if (result === 'denied') $('broker-diagnostics').textContent = 'Autorizzazione demo non riuscita. Ripeti il collegamento.';
}

function clearExperimentalSetups(root) {
  root.decisionSince = Date.now();
  root.decisions = {};
  root.radar = {};
  root.baselineScan = {};
}

const localAlerts = platform.alerts;
const livePanels = createLivePanels(document, {
  requestPermission: platform.alerts.requestPermission,
  saveScanner: async options => {
    await change(current => { current.scanner = options; });
    void refresh();
    return storageError || undefined;
  },
  saveAlerts: async options => { await change(current => { current.alertPreferences = options; }); return storageError || undefined; },
  saveGuard: async options => { await change(current => { current.riskGuard = options; }); return storageError || undefined; },
  editCapital: () => $('paper-capital-button').click(),
  openChart: symbol => { shell.navigate('chart'); select(symbol, frame); }
});

function reliableMark(root, trade, now) {
  const position = root.positions[trade.instrument];
  if (position?.id === trade.id && position.setup?.executionMode === 'quote') {
    const quote = liveQuotes()[trade.instrument];
    return platform.online() && sourceReady() && quoteIsFresh(quote, now) &&
      Number.isFinite(trade.markObservedAt) && trade.markObservedAt <= now && now - trade.markAt <= 15_000;
  }
  const archive = root.multiTimeframe?.[trade.instrument];
  if (!archive || !platform.online() || !sourceReady() || !Number.isFinite(trade.markObservedAt)) return false;
  const current = dataStatus(archive, trade.frame, Math.max(now, archive.asOf));
  return current.status === 'ready' && !current.stale && trade.markAt === current.lastCloseAt;
}
const moduleOptions = root => ({ operating: triggerFor(root), guide: rolesFor(root).structure, opening: root.openingSettings });
function studyFor(root, symbol, at) {
  if (!isPriceStudy(root.decisionMode)) return null;
  const options = moduleOptions(root);
  const study = priceStudyContext(root.priceStudies?.[symbol], root.decisionMode, instrumentFor(symbol), at, options);
  const archive = root.multiTimeframe?.[symbol];
  if (study.id === 'structure-flow' && archive) {
    study.data = Object.fromEntries([...new Set([options.operating, options.guide])].map(interval =>
      [interval, dataStatus(archive, interval, Math.max(at, archive.asOf))]));
  }
  return study;
}

function renderLivePanels() {
  const now = Date.now();
  const monitoring = monitoringStatus({ online: platform.online(), key: sourceReady(), storage: store, hidden: !platform.visible(),
    now, lastCycle: state.monitoring?.lastCycle ?? null, previous: state.monitoring?.recovery });
  const historical = appMode !== 'live';
  if (!historical) livePanels.render(state, ['monitor', 'notifications'].includes(liveTab) ? 'signals' : liveTab, {
    selected: id, frame, radarFrame: triggerFor(state), experimental: isExperimental(state), now, monitoring,
    quotes: liveQuotes(), supported, source: marketSource,
    studyFor: symbol => studyFor(state, symbol, now), reasons: reason, reliable: trade => reliableMark(state, trade, now), temporary: monitoring.status !== 'active'
  });
  if (liveTab === 'scanner') {
    const paused = state.monitoring?.paused;
    const valid = monitoring.lastCycle && !monitoring.interrupted && !inBacktest();
    const watch = (state.scanner?.watch ?? []).filter(supported);
    const observations = [...new Set([id, ...watch])].map(symbol => state.radar?.[symbol]).filter(Boolean);
    const latestQuote = Math.max(0, ...[id, ...watch].map(symbol => liveQuotes()[symbol]?.at ?? 0));
    const count = observations.filter(item => item.observedAt <= now && now - item.observedAt <= ENTRY_AGE &&
      ['forming', 'confirmed'].includes(item.state)).length;
    $('monitor-state').textContent = (paused ? 'Scanner sospeso · uscite paper ancora monitorabili' :
      valid ? 'Monitoraggio disponibile con app visibile' : 'In attesa di un ciclo con feed disponibile') +
      ' · ' + (watch.join(', ') || 'nessuno strumento in watchlist') + ' · ultimo ciclo ' + date(monitoring.lastCycle) +
      ' · ultimo Bid/Ask ' + date(latestQuote || null) + ' · setup recenti ' + count +
      ' · prossima rotazione secondo budget e chiusura candele';
    $('monitor-start').disabled = !store || !paused;
    $('monitor-stop').disabled = !store || Boolean(paused);
  }
  const positions = Object.keys(state.positions).length;
  $('sim-live-status').textContent = inBacktest() ? 'Richieste live sospese durante lo Strategy Lab · ' +
    positions + ' posizioni virtuali in archivio' : positions + ' posizioni virtuali live · ' +
    (!positions ? 'Nessuna uscita da monitorare' : monitoring.status === 'active' ? 'Monitoraggio uscite disponibile secondo feed e budget' :
      'Monitoraggio limitato · ' + monitoring.status) + ' · nuovi ingressi live sospesi in questa vista';
}

function node(tag, value) {
  const element = document.createElement(tag);
  element.textContent = value;
  return element;
}
function format(instrument, value) {
  return value == null ? '—' : value.toFixed(currentInstrument(instrument)?.digits ?? 2);
}
function details(element, mark) {
  if (mark?.score == null) return;
  for (const contribution of mark.contributions) {
    element.append(node('span', contribution.label + ' · ' + contribution.points + '/' + contribution.weight));
  }
}
function drawLedger() {
  const records = $('records');
  const positions = new Map([...state.operations, ...Object.values(state.positions)].map(item => [item.id, item]));
  const items = state.signals.slice().reverse().map(mark => {
    const operation = positions.get(mark.positionId);
    const item = node('li', '');
    item.append(node('b', mark.type + ' · ' + mark.instrument + ' · ' + mark.frame));
    item.append(node('div', 'Pubblicato ' + date(mark.observedAt) + ' · candela ' + date(mark.candleCloseAt)));
    item.append(node('div', 'Riferimento ' + format(mark.instrument, mark.reference) +
      (mark.score == null ? '' : ' · score tecnico ' + mark.score + '/100') + ' · ' + mark.strategyVersion));
    if (mark.type !== 'CLOSE') item.append(node('div',
      strategyLabel(operation?.setup?.strategyId ?? mark.strategyName ?? 'baseline', mark.strategyName) + ' · ' + strategyReason(mark.reason)));
    if (mark.risk) item.append(node('div', 'SL ' + format(mark.instrument, mark.risk.stop) +
      ' · TP ' + format(mark.instrument, mark.risk.target) + ' · R/R ' + mark.risk.rr.toFixed(2)));
    if (mark.type === 'CLOSE') {
      item.append(node('div', reason[mark.reason] + ' · uscita teorica ' + format(mark.instrument, mark.execution)));
    } else if (operation?.entry) {
      item.append(node('div', 'Entrata teorica ' + format(mark.instrument, operation.entry.price) +
        ' · ' + date(operation.entry.at) + ' · SL ' + format(mark.instrument, operation.stop) +
        ' · TP ' + format(mark.instrument, operation.target)));
    } else {
      item.append(node('div', operation?.cancelReason ?? 'In attesa dell’apertura teorica'));
    }
    if (operation?.capitalStatus === 'denied') item.append(node('div', 'Solo segnale tecnico · ' + operation.capitalReason));
    if (operation?.capitalPlan) item.append(node('div', operation.capitalPlan.lots + ' lotti · margine ' +
      eur.format(operation.capitalPlan.margin) + ' · rischio iniziale ' + eur.format(operation.capitalPlan.initialRisk)));
    if (operation?.capitalResult) {
      const { net, r, mfeR, maeR } = operation.capitalResult;
      item.append(node('div', 'Risultato paper ' + eur.format(net) + ' · ' + r.toFixed(2) + ' R' +
        (mfeR == null ? '' : ' · MFE ' + mfeR.toFixed(2) + ' R · MAE ' + maeR.toFixed(2) + ' R')));
    }
    details(item, mark);
    return item;
  });
  records.replaceChildren(...(items.length ? items : [node('li', 'Nessun segnale registrato')]));
}

let liveMacro, macroRequest, macroCheckedAt = 0;
const italy = new Intl.DateTimeFormat('it-IT',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Rome'});
const intelligenceSettings = root => root.intelligence ?? {mode:'technical',before:15,after:15};
function selectedIntelligence(root,symbol,interval,at,score) {
  const policies = intelligenceSettings(root);
  return intelligenceAssessment({ ...policies,live:liveMacro,instrument:symbol,at,score,
    historicalCalendar:root.fusionOptions?.calendar,
    primary:root.multiTimeframe?.[symbol]?.series?.[interval]?.native,
    references:Object.fromEntries(Object.entries(root.multiTimeframe ?? {}).filter(([key,archive])=>key!==symbol &&
      archive.series[interval]?.native?.length).map(([key,archive])=>[key,archive.series[interval].native])) });
}
async function refreshMacro(force=false) {
  if (macroRequest || !force && (liveMacro?.expiresAt > Date.now() || Date.now()-macroCheckedAt < 60_000)) return macroRequest;
  macroCheckedAt=Date.now();
  macroRequest = fetch(new URL('./api/intelligence/macro',location.href),{signal:AbortSignal.timeout(10000),cache:'no-store'})
    .then(async response=>{if(!response.ok)throw Error('HTTP '+response.status);liveMacro=await response.json();})
    .catch(()=>{})
    .finally(()=>{macroRequest=null;renderMacro();renderShellSummary();});
  return macroRequest;
}
function renderMacro() {
  const config=intelligenceSettings(state);
  $('intelligence-mode').value=config.mode;
  $('intelligence-required').checked=config.requireData===true;
  if (!$('macro-center').open) return;
  const now=Date.now();
  const recent = liveMacro?.expiresAt >= now ? liveMacro : null;
  const context = selectedIntelligence(state,id,frame,now);
  const items = [node('p', recent ? 'BLS · '+recent.calendar.status+' · acquisizione '+italy.format(recent.fetchedAt) :
    'Calendario BLS indisponibile o scaduto'),node('p',context.reason)];
  for(const event of (recent?.calendar?.events??[]).filter(row=>row.scheduledAt>=now).slice(0,8)) {
    items.push(node('p',italy.format(event.scheduledAt)+' · '+event.name+' · '+event.currency+' · '+event.importance+
      ' · tra '+Math.ceil((event.scheduledAt-now)/60000)+' min · precedente / consenso / effettivo —'));
  }
  const yields=recent?.treasury?.rows[0];
  if(yields)items.push(node('p','U.S. Treasury · '+yields.date+' · 2Y '+yields.y2+'% · 10Y '+yields.y10+'%'));
  for(const item of recent?.indicators?.rows??[]) {
    const [currently,previous]=item.rows;
    items.push(node('p',item.name+' · '+currently.period+' '+currently.value+
      (previous?' · '+previous.period+' '+previous.value:'')+' · acquisizione '+italy.format(item.knownAt)));
  }
  if(context.intermarket) {
    items.push(node('p','Intermarket · '+context.intermarket.risk));
    for(const row of context.intermarket.markets) items.push(node('p',row.symbol+' · '+(row.ready ?
      row.series.map(s=>s.window+' barre '+(s.correlation?.toFixed(2)??'—')).join(' / ') +
      (row.unstable ? ' · instabile' : '') : 'serie non sincrona o obsoleta')));
  }
  for(const [name,value] of Object.entries(context.scores)) if(value!=null)items.push(node('span',name+' '+value+'/100 · '));
  $('macro-status').replaceChildren(...items);
}
$('macro-center').ontoggle=()=>{if($('macro-center').open)void refreshMacro();renderMacro();};
$('macro-refresh').onclick=()=>void refreshMacro(true);
for(const field of ['intelligence-mode','intelligence-required','macro-pre','macro-post'])$(field).onchange=()=>{
  const mode=$('intelligence-mode').value;
  if(!Object.hasOwn(intelligenceModes,mode))return;
  void change(root=>{root.intelligence={mode,requireData:$('intelligence-required').checked,
    before:Math.max(0,Math.min(120,Number($('macro-pre').value))),after:Math.max(0,Math.min(120,Number($('macro-post').value)))};});
  if(['macro','full'].includes(mode))void refreshMacro();
};

function renderExecution() {
  $('execution-mode').value=modeOf(state);
  $('execution-status').textContent=paperHalted(state)?'Nuovi ingressi paper sospesi · monitoraggio uscite attivo':
    modeOf(state)==='signals'?'Solo segnali · nessuna posizione nuova':'Paper Trading · ingressi secondo lo stato del motore';
  $('paper-halt').textContent=paperHalted(state)?'Riabilita ingressi paper':'Arresta ingressi paper';
}
$('execution-mode').onchange=event=>{
  const mode=event.target.value;
  void change(root=>{updateExecution(root,{mode,halted:paperHalted(root)},Date.now());clearExperimentalSetups(root);});
};
$('paper-halt').onclick=()=>void change(root=>{
  const at=Date.now();
  if(paperHalted(root))updateExecution(root,{mode:modeOf(root),halted:false},at);
  else paperEmergency(root,'stop',at);
  clearExperimentalSetups(root);
  if(paperHalted(root))recordAlert(root,{id:'paper-halt|'+at,at,types:['halt'],reason:'Kill Switch paper attivato'});
});
$('paper-cancel').onclick=()=>void change(root=>{paperEmergency(root,'cancel',Date.now());clearExperimentalSetups(root);});
$('paper-close-positions').onclick=()=>void change(root=>{paperEmergency(root,'close',Date.now());clearExperimentalSetups(root);});

function renderShellSummary() {
  const broker = marketSource === 'ctrader';
  const configured = broker ? sourceReady() : Boolean(key);
  const connected = configured && platform.online();
  const provider = broker ? 'cTrader demo' : 'Twelve Data';
  const connection = $('app-connection');
  const label = !platform.online() ? 'Offline' : connected ? provider : 'Collega feed';
  connection.querySelector('span').textContent = label;
  connection.dataset.connected = String(connected);
  connection.setAttribute('aria-label', 'Connessione · ' + label);
  const last = state.multiTimeframe?.[id]?.series?.[frame]?.display?.at(-1)?.t ?? state.series[selected()]?.history?.at(-1)?.t;
  if (liveTab === 'connection') {
    $('connection-last').textContent = provider + ' · Ultima candela disponibile ' + date(last) +
      (broker ? ' · Gateway Render · ' + (brokerStatus.authorized ? 'OAuth autorizzato' : 'OAuth da collegare') : '');
    $('connection-session').textContent = brokerConnectionMessage(brokerStatus, savedMarket.source === 'ctrader' ? savedMarket.account : null);
    $('system-key').hidden = broker;
    $('connection-open-app').hidden = !androidShell;
  }
  $('guide-broker').hidden = brokerStatus.connected && Boolean(brokerStatus.selected);
  const selectedAccount = sourceReady() && broker && brokerStatus.account ? {
    ...brokerStatus.account, brokerName: brokerStatus.accounts?.find(account => account.id === brokerAccount)?.broker
  } : null;
  if (liveTab === 'profiles') {
    const roles = rolesFor(state);
    $('profile-timeframes').textContent = id + ' · Trigger ' + triggerFor(state) +
      ' · Struttura ' + (roles.structure ?? '—') + ' · Contesto ' + (roles.context ?? '—');
  }
  if (liveTab === 'capital') mobile.account('broker-capital', selectedAccount, Date.now());
  if (liveTab === 'signals') mobile.signals(state, liveQuotes(), Date.now(), signal => {
    const archive = state.multiTimeframe?.[signal.instrument];
    if (!sourceReady() || !platform.online() || !archive?.series?.[signal.frame]?.intelligence?.history.length) return false;
    const now = Math.max(Date.now(), archive.asOf);
    const feedState = dataStatus(archive, signal.frame, now);
    return feedState.status === 'ready' && !feedState.stale;
  }, noticePosition);
  if (liveTab === 'home') {
    mobile.account('home-broker-metrics', selectedAccount, Date.now());
    mobile.watchlist(state, liveQuotes(), Date.now());
    $('home-broker').textContent = brokerStatus.connected ? brokerStatus.selected ? 'cTrader demo collegato' :
      'cTrader · scegli il conto demo' : 'cTrader non collegato';
    $('home-provider').textContent = 'Fonte attiva · ' + provider +
      (connected ? (broker ? ' · sessione disponibile' : ' · chiave configurata') : broker ? ' · in attesa della sessione' : key ? ' · offline' : ' · configurazione richiesta');
    const now = Date.now();
    const account = dailyDashboard(state.paperCapital, state.riskGuard, now, id, trade => reliableMark(state, trade, now));
    $('home-paper-metrics').hidden = !account;
    $('home-paper-setup').hidden = Boolean(account);
    $('home-title').nextElementSibling.textContent = selectedAccount ? 'Conto demo' : 'Paper trading';
    $('home-equity').textContent = account ? eur.format(account.equity) : '—';
    $('home-capital').textContent = account ? eur.format(account.dayInitial) : '—';
    $('home-pnl').textContent = account ? eur.format(account.realized) : '—';
    $('home-pnl').className = account?.realized > 0 ? 'up' : account?.realized < 0 ? 'dn' : '';
    $('home-account-info').textContent = account ? account.unverifiedMarks ? 'Equity con ultime valutazioni disponibili.' :
      account.enabled ? 'Dimensionamento paper attivo.' : 'Nuove allocazioni paper sospese.' : 'Il capitale paper non è ancora configurato.';
    const positions = Object.values(state.positions).filter(position => position.status === 'open');
    $('home-positions').replaceChildren(...(positions.length ? positions.slice(0, 3).map(position =>
      node('p', position.instrument + ' · ' + (position.direction > 0 ? 'BUY' : 'SELL') + ' · ' + position.frame)) :
      [node('p', 'Nessuna posizione aperta.')]));
    const events = liveMacro?.expiresAt >= now ? liveMacro.calendar.events.filter(event => event.scheduledAt >= now).slice(0, 2) : [];
    $('home-events').replaceChildren(...(events.length ? events.map(event => node('p', italy.format(event.scheduledAt) + ' · ' + event.name)) :
      [node('p', macroRequest ? 'Calendario in aggiornamento.' : 'Nessun evento disponibile dalla fonte corrente.')]));
  }
  if (liveTab === 'home' || liveTab === 'signals') {
    const ideas = Object.entries(state.radar ?? {}).filter(([, value]) => Number.isFinite(value.observedAt) &&
      Date.now() - value.observedAt <= ENTRY_AGE && ['forming', 'confirmed'].includes(value.state)).slice(0, 3);
    const target = $(liveTab === 'home' ? 'home-setups' : 'signal-opportunities');
    target.replaceChildren(...(ideas.length ? ideas.map(([symbol, value]) => node('p', symbol + ' · ' +
      (value.state === 'forming' ? 'Setup in formazione' : 'Setup tecnico osservato') + ' · ' +
      strategyLabel(value.setup?.strategyId, value.setup?.name))) : [node('p', 'Nessun setup recente disponibile.')]));
  }
}

function render() {
  renderMacro();
  renderExecution();
  renderShellSummary();
  renderLivePanels();
  if (liveTab === 'home') demoPanel.render();
  if (['terminal','journal','home'].includes(liveTab)) terminalPanel.render(state, liveTab);
  if ($('ledger').open) drawLedger();
  if ($('paper-capital').open) drawPaperCapital();
  if (appMode !== 'live' || !['chart', 'analysis', 'decisions', 'diagnostics', 'catalog'].includes(liveTab)) return;
  const instrument = currentInstrument(id), series = state.series[selected()], position = state.positions[id];
  const formatPrice = value => format(id, value);
  const history = series?.history ?? [];
  const provisional = series?.provisional;
  const display = state.multiTimeframe?.[id]?.series[frame];
  const showMinute = minuteView && marketSource === 'ctrader';
  const minuteSeries = state.multiTimeframe?.[id]?.series?.M1;
  const bars = showMinute ? chartBars([], null, minuteSeries?.display, minuteSeries?.lastResponse?.requestedAt) :
    chartBars(history, provisional, display?.display, display?.lastResponse?.requestedAt);
  const last = bars.at(-1), previous = bars.at(-2);
  const marks = state.signals.filter(item => item.instrument === id);
  $('name').textContent = instrument.name;
  $('sub').textContent = instrument.label + ' · ' + (showMinute ? 'M1 · Solo grafico' : frame) + (marketSource === 'ctrader' ? ' · cTrader demo' : '');
  renderBrokerQuote();
  const currentQuote = liveQuotes()[id], quoteNow = Date.now();
  const livePrice = currentQuote?.at <= quoteNow && quoteNow - currentQuote.at <= 15_000 &&
    Number.isFinite(currentQuote.bid) && Number.isFinite(currentQuote.ask) ? (currentQuote.bid + currentQuote.ask) / 2 : null;
  $('last').textContent = formatPrice(livePrice ?? last?.c);
  $('price-source').textContent = livePrice != null ? 'Medio Bid/Ask' : last ? 'Ultima candela' : '';
  $('chg').title = 'Variazione tra le ultime due candele visualizzate';
  $('chart-empty').hidden = bars.length > 0;
  $('chart-empty-label').textContent = sourceReady() ? 'In attesa di candele' : 'Serie non disponibile';
  $('chart-empty').querySelector('button').hidden = sourceReady();
  const change = previous ? (last.c / previous.c - 1) * 100 : null;
  $('chg').textContent = change === null ? '' : (change > 0 ? '+' : '') + change.toFixed(2) + '%';
  $('chg').className = change > 0 ? 'up' : change < 0 ? 'dn' : '';
  $('onb').textContent = state.config.enabled ? 'ON' : 'OFF';
  $('onb').classList.toggle('on', state.config.enabled);
  $('onb').setAttribute('aria-pressed', String(state.config.enabled));
  $('onb').disabled = !store;
  $('decision-mode').disabled = !store;
  $('decision-mode').value = state.decisionMode ?? 'baseline';
  $('chart-statusbar').querySelector('[data-sheet=strategy-sheet] span').textContent =
    $('decision-mode').selectedOptions[0]?.textContent.split(' · ')[0] ?? 'Strategia';
  if (liveTab === 'catalog') {
    for (const button of $('catalog-strategies').children) button.setAttribute('aria-pressed', String(button.dataset.strategy === $('decision-mode').value));
    const radar = state.radar?.[id];
    const options = radar?.observedAt <= Date.now() && Date.now() - radar.observedAt <= ENTRY_AGE ?
      radar.candidates?.length ? radar.candidates : radar.setup ? [radar.setup] : [] : [];
    $('strategy-candidates').replaceChildren(node('p', id + ' · ' + (options.length ?
      'Compatibilità tecnica · validazione indipendente pendente' : 'NO TRADE · nessuna raccomandazione recente')),
      ...options.slice(0, 5).map(setup => node('p', [strategyLabel(setup.strategyId, setup.name), setup.frame,
        setup.score != null ? 'Score tecnico ' + setup.score + '/100' : null,
        setup.classifiedRegime, strategyReason(setup.reason ?? setup.waiting)].filter(Boolean).join(' · '))));
  }
  $('risk-button').hidden = !isExperimental(state);
  $('fusion-button').hidden = !isExperimental(state);
  $('fusion-info').hidden = !usesFusion(state);
  if (usesFusion(state)) {
    const fusion = state.decisions?.[id]?.fusion ?? state.decisions?.[id] ?? state.radar?.[id]?.fusion ?? state.radar?.[id];
    const frame = triggerFor(state);
    const model = state.fusion?.[seriesKey(id, frame)];
    const rows = [node('p', 'Institutional Fusion · ' + (FUSION_MODES[state.fusionOptions?.mode ?? 'structure']) + ' · sperimentale')];
    for (const stage of fusion?.stages ?? []) rows.push(node('p', 'Livello ' + stage.level + ' · ' + stage.reason));
    for (const rating of fusion?.ratings ?? []) rows.push(node('p', [rating.setup,
      rating.score != null ? 'score ' + rating.score + '/100' : null, rating.missing].filter(Boolean).join(' · ')));
    if (fusion?.setup?.evidence) {
      rows.push(node('p', 'Soddisfatte · ' + fusion.setup.evidence.satisfied.join(', ')));
      if (fusion.setup.evidence.missing.length) rows.push(node('p', 'Mancanti · ' + fusion.setup.evidence.missing.join(', ')));
    }
    if (model) rows.push(node('p', 'Zone attive · ' + model.analysis.zones.filter(zone => zone.status === 'active').length));
    if (position?.profit) {
      const currentTrade = state.paperCapital?.book.open[position.id];
      rows.push(node('p', position.profit.targets.map((target, i) => 'TP' + (i + 1) + ' ' + formatPrice(target)).join(' · ')));
      if (currentTrade) rows.push(node('p', 'Lotto residuo ' + currentTrade.lots + ' · rischio iniziale residuo ' +
        eur.format(currentTrade.initialRisk) + ' · parziali realizzati ' +
        eur.format((currentTrade.partials ?? []).reduce((sum, fill) => sum + fill.net, 0))));
      rows.push(node('p', 'Breakeven stimato ' + formatPrice(position.profit.breakEven)));
    }
    const selectedBars = state.multiTimeframe?.[id]?.series[frame]?.intelligence?.history ?? [];
    const now = Date.now(), options = state.fusionOptions ?? {}, source = importedCalendarAt(options.calendar, now);
    const macro = macroAssessment(source, now, macroOptions(options, id));
    rows.push(node('p', 'Calendario macro · ' + (source.source ?? macro.reason)));
    for (const event of source.events.filter(row => row.scheduledAt >= now - 60 * MINUTE &&
        row.scheduledAt <= now + 24 * 60 * MINUTE).slice(0, 5)) {
      rows.push(node('div', [event.name, event.country, event.currency, event.importance, date(event.scheduledAt),
        'Precedente ' + (event.previous ?? '—'), 'Consensus ' + (event.consensus ?? '—'), 'Effettivo ' + (event.actual ?? '—'),
        event.revisions.length ? event.revisions.length + ' pubblicazioni/revisioni' : null].filter(Boolean).join(' · ')));
      if (options.mode === 'adaptive') {
        const reaction = reactionStudy(event, selectedBars, now);
        if (reaction) rows.push(node('span', 'Reazione osservata (ricerca) · ' + (100 * reaction.logReturn).toFixed(2) + '% log'));
      }
    }
    for (const item of Object.values(INTERMARKET)) {
      if (!item.symbol || item.symbol === id) continue;
      const peers = state.multiTimeframe?.[item.symbol]?.series[frame]?.intelligence?.history;
      if (!peers?.length) continue;
      const pair = compareReturns(selectedBars, peers, Date.now());
      rows.push(node('p', item.symbol + ' · ' + item.type + ' · correlazione ' + (pair.correlation?.toFixed(2) ?? 'dati insufficienti') +
        (pair.divergence ? ' · divergenza nell’ultimo intervallo' : '')));
    }
    $('fusion-details').replaceChildren(...rows);
  }
  $('tools').querySelector('[data-t="thr"]').textContent = isExperimental(state) ?
    'Soglia exp. ' + effectiveRisk(state).minimumScore : 'Soglia ' + state.config.threshold;
  $('tools').querySelector('[data-t="thr"]').disabled = !store;
  for (const button of $('tfs').children) {
    button.hidden = button.dataset.frame === 'M1' && marketSource !== 'ctrader';
    button.classList.toggle('on', button.dataset.frame === (showMinute ? 'M1' : frame));
  }


  const info = series?.info;
  const calendarIssue = marketSource === 'ctrader' && sourceReady() && !instrument.brokerCalendar ? brokerCalendarLabel(instrument) : null;
  const status = sourceError || storageError || calendarIssue || (!store ? 'Apertura archivio locale…' : !sourceReady() ? (marketSource === 'ctrader' ? (brokerStatus.error ?? 'Feed cTrader demo non disponibile · verifica Connessione broker') : 'Inserisci la chiave Twelve Data') :
    !platform.online() ? 'Offline · dati salvati' : !platform.visible() ? 'Pagina sospesa' : failures.get(selected()) ?? (pending.has(selected()) ? 'Aggiornamento…' :
      info?.message ?? 'In attesa del feed'));
  $('feed').textContent = status + ' · ultimo dato ricevuto ' + date(info?.updatedAt ?? display?.lastResponse?.at) +
    ' · ultima chiusura ' + date(info?.lastConfirmed) + (info?.lastConfirmed == null ? '' :
      ' · ' + Math.max(0, Math.floor((Date.now() - info.lastConfirmed) / MINUTE)) + ' min fa') + (last?.displayOnly ? ' · prezzo solo grafico' : last?.provisional ? ' · prezzo provvisorio' : '');
  $('chart-feed').textContent = showMinute ? 'M1 · Solo grafico' : status.split(' · ')[0];

  const study = studyFor(state, id, Date.now());
  const experimental = isExperimental(state), activeSeries = state.multiTimeframe?.[id];
  const decisionMode = usesDecision(state);
  const decisionFrame = activeTrigger(state) ?? frame;
  const result = decisionMode || study ? null : baseline.evaluate(history);
  const best = result && strongest(result);
  const mark = position && marks.find(item => item.positionId === position.id && item.type !== 'CLOSE');
  const decision = decisionMode ? state.decisions?.[id] : null;
  const evaluationTime = activeSeries && Math.max(Date.now(), activeSeries.asOf);
  const triggerInfo = decisionMode && activeSeries ? dataStatus(activeSeries, decisionFrame, evaluationTime) : null;
  const roles = usesTopDown(state) && activeSeries ? rolesFor(state) : {};
  const missingRoles = Object.values(roles).filter(role => role && dataStatus(activeSeries, role, evaluationTime).status !== 'ready');
  const usableDecision = (marketSource !== 'ctrader' || instrument.brokerCalendar) && triggerInfo?.status === 'ready' && !missingRoles.length && platform.online() && sourceReady() &&
    decision?.candleCloseAt === triggerInfo.lastCloseAt ? decision : null;
  const lastClose = !position && marks.at(-1)?.type === 'CLOSE' ? marks.at(-1) : null;
  const filterObservation = liveMomentumFilter(state.decisionMode) ? state.baselineScan?.[seriesKey(id, frame)] : null;
  const ticket = tradeTicket({ instrument: id, position, mark, setup: usableDecision?.setup, best, paper: state.paperCapital,
    fallbackName: position ? position.strategyId ?? 'baseline' : study?.id ?? (individual(state) ||
      liveMomentumFilter(state.decisionMode) || isMomentum(state.decisionMode) || state.decisionMode === ADAPTIVE_SELECTOR ||
      fusionOnly(state) ? state.decisionMode : experimental ? 'Multi-strategia sperimentale' : 'baseline') });
  const title = position ? (position.direction > 0 ? 'BUY' : 'SELL') :
    study ? 'Solo analisi' : !state.config.enabled ? 'Ingressi sospesi' :
      { forming: 'Setup in formazione', confirmed: 'Setup confermato', invalidated: 'Setup invalidato' }[usableDecision?.state] ?? 'NO TRADE';
  const fallbackReason = study ? 'Regole operative da definire e validare' : !state.config.enabled ? 'Paper trading · ingressi OFF' :
    !sourceReady() || !platform.online() || !info?.healthy ? status :
      decisionMode ? state.series[seriesKey(id, decisionFrame)]?.info?.cycle?.reason ?? 'In attesa del trigger multi-timeframe' :
      filterObservation?.reason ?? (best?.score < state.config.threshold ? 'Score tecnico sotto la soglia ' + state.config.threshold :
        'In attesa di una nuova candela confermata');
  const explanation = position?.exitIntent ? (reason[position.exitIntent.reason] ?? 'Uscita teorica') + ' · apertura in attesa' :
    position?.capitalReason ?? position?.setup?.reason ?? mark?.reason ?? strategyReason(usableDecision?.reason) ??
    (missingRoles.length ? 'Dati insufficienti: ' + missingRoles.join(', ') : fallbackReason);
  const latestIntelligence = state.intelligenceDecisions?.[id];
  const chartSignal = $('chart-signal');
  chartSignal.textContent = showMinute ? 'Trigger operativo · ' + decisionFrame : position ? title : state.config.enabled ? title : 'Ingressi sospesi';
  chartSignal.className = position ? (position.direction > 0 ? 'up' : 'dn') : '';
  const badge = $('badge'), heading = node('b', title);
  if (position) heading.className = position.direction > 0 ? 'ticket-buy' : 'ticket-sell';
  const compact = [heading, node('span', ticket.name), ...(ticket.score != null ? [node('span', 'Score tecnico ' + ticket.score + '/100' + (!mark && !info?.healthy ? ' · ultimo dato valido' : ''))] : [])];
  const regime = position?.setup?.classifiedRegime ?? mark?.regime ?? usableDecision?.market?.regime ?? position?.setup?.regime;
  if (latestIntelligence?.mode===intelligenceSettings(state).mode && latestIntelligence?.blocked) compact.push(node('span',latestIntelligence.reason));
  if (regime) compact.push(node('span', 'Regime ' + regime));
  if (position?.setup?.researchMode || position?.strategyId && liveMomentumFilter(position.strategyId) ||
      !position && (state.decisionMode === ADAPTIVE_SELECTOR || liveMomentumFilter(state.decisionMode))) {
    compact.push(node('span', 'Paper · validazione indipendente pendente'));
  }
  if (position?.setup?.setupName) compact.push(node('span', position.setup.setupName));
  if (position) compact.push(node('span', position.capitalStatus === 'denied' ? 'Segnale tecnico' :
    position.entry ? 'Posizione virtuale' : 'Attesa esecuzione'));
  if (ticket.reference != null) compact.push(node('span', 'Rif. ' + formatPrice(ticket.reference) + ' · SL ' +
    formatPrice(ticket.stop) + ' · TP ' + formatPrice(ticket.target)));
  if (lastClose) {
    const lastExitLabel = node('span', 'CLOSE · ' + date(lastClose.observedAt));
    lastExitLabel.className = 'ticket-close';
    compact.push(lastExitLabel);
  }
  badge.replaceChildren(...compact);
  badge.setAttribute('aria-expanded', String(expanded));
  $('ticket-reason').textContent = explanation;
  $('ticket-reason').hidden = expanded;
  const detail = $('ticket-details');
  detail.hidden = !expanded;
  if (expanded) {
    const metrics = node('div', '');
    metrics.id = 'ticket-metrics';
    const money = value => value == null ? '—' : eur.format(value);
    const rows = [
      ['Riferimento', formatPrice(ticket.reference)], ['Entrata teorica', formatPrice(ticket.entry)],
      ['Stop loss', formatPrice(ticket.stop)], ['Take profit', formatPrice(ticket.target)],
      ['Lotto teorico', ticket.lots ?? '—'], ['Rischio iniziale', money(ticket.risk)],
      ['Netto teorico al target', money(ticket.projected)], ['Rapporto R/R', ticket.ratio?.toFixed(2) ?? '—']
    ];
    metrics.append(...rows.map(([label, value]) => node('span', label + ' · ' + value)));
    detail.replaceChildren(node('p', explanation), metrics);
    if(latestIntelligence && latestIntelligence.mode===intelligenceSettings(state).mode)detail.append(node('p',Object.entries(latestIntelligence.scores).map(([label,value])=>label+' '+(value??'—')).join(' · ')+' · score di contesto'));
    if (ticket.projected != null) detail.append(node('p', (ticket.estimated ? 'Stima al riferimento' : 'Stima al target') +
      ' · spread, slippage e commissioni inclusi · overnight escluso'));
    const plan = position?.setup ?? usableDecision?.setup;
    detail.append(node('p', id + ' · Timeframe ' + (position?.frame ?? plan?.frame ?? decisionFrame) +
      (regime ? ' · Regime ' + regime : '') + ' · Validazione indipendente pendente'));
    if (plan?.invalidation && !plan.expiresAt) detail.append(node('p', 'Invalidazione · ' + plan.invalidation));
    if (plan?.expiresAt) detail.append(node('p', 'Valido fino a ' + date(plan.expiresAt) + ' · ' + plan.invalidation));
    if (!position?.profit && plan?.targets?.length > 1) {
      detail.append(node('p', plan.targets.map((target, i) => 'TP' + (i + 1) + ' ' + formatPrice(target)).join(' · ')));
    }
    if (position?.profit) {
      const currentTrade = state.paperCapital?.book.open[position.id];
      detail.append(node('p', position.profit.targets.map((target, i) => 'TP' + (i + 1) + ' ' + formatPrice(target)).join(' · ')));
      if (currentTrade) {
        const atStop = valueCapitalTrade(currentTrade, position.stop, Date.now()).net;
        detail.append(node('p', 'Lotto residuo ' + currentTrade.lots + ' · perdita residua stimata allo stop ' +
          money(Math.max(0, -atStop)) + ' · parziali realizzati ' +
          money((currentTrade.partials ?? []).reduce((sum, fill) => sum + fill.net, 0))));
      }
      if (position.profit.breakEven != null) detail.append(node('p', 'Breakeven stimato ' +
        formatPrice(position.profit.breakEven) + ' · gap e costi variabili possono aumentare la perdita'));
    }
    if (ticket.issue && ticket.issue !== explanation) detail.append(node('p', ticket.issue));
    if (lastClose) detail.append(node('p', 'Ultima chiusura · ' + (reason[lastClose.reason] ?? lastClose.reason) +
      ' · ' + formatPrice(lastClose.execution)));
    details(detail, mark ?? usableDecision?.setup ?? best);
  }
  const { open, profile, layers } = intelligence.selection();
  const archive = state.marketIntelligence?.[selected()];
  const context = archive && (open || Object.values(layers).some(Boolean)) ? marketContext(archive, {
    asOf: Math.max(Date.now(), archive.observedAt ?? 0, archive.cursor?.end ?? 0), profile,
    feed: { healthy: Boolean(info?.healthy && sourceReady() && platform.online() && !failures.has(selected())), message: status }
  }) : null;
  intelligence.render(context, formatPrice);
  $('price-study').hidden = !study;
  $('opening-settings').hidden = study?.id !== 'opening-pulse';
  if ($('price-study').open && study) renderPriceStudy($('price-study-content'), study, formatPrice);
  if (liveTab === 'chart') chart.render({ key: showMinute ? seriesKey(id, 'M1') : selected(), frame: showMinute ? 'M1' : frame, bars,
    position: showMinute ? null : position?.setup?.executionMode === 'quote' && position.capitalPlan ?
      { ...position, entry: { ...position.entry, price: position.capitalPlan.entryPrice } } : position, marks: showMinute ? [] : marks, format: formatPrice, context: showMinute ? null : context, layers,
    studyLines: showMinute ? [] : [...studyLines(study), ...(position?.profit?.targets ?? []).map((price, i) => ({
      price, title: 'TP' + (i + 1), from: position.entry.at
    }))] });
  renderDiagnostics($('diagnostics'), {
    monitor: state.multiTimeframe?.[id], selected: frame, operational: series, apiBudget: state.apiBudget,
    hasKey: sourceReady(), provider: marketSource === 'ctrader' ? 'cTrader demo' : 'Twelve Data', online: platform.online(), pending: pending.has(selected()),
    brokerBudget: marketSource === 'ctrader' ? brokerBudget() : null,
    calendar: marketSource === 'ctrader' ? brokerCalendarLabel(currentInstrument(id)) : null,
    failure: failures.get(selected()) ?? (marketSource === 'ctrader' ? sourceError || brokerStatus.error : null), isolated: isolatedPreview
  });
  if ($('decision-diagnostics').open) {
    const trigger = decisionFrame;
    const series = state.series[seriesKey(id, trigger)];
    const now = Math.max(Date.now(), activeSeries?.asOf ?? 0);
    renderDecisionDiagnostics($('decision-diagnostics-content'), {
      frame: trigger, active: decisionMode, selected: frame, study: study?.id,
      threshold: experimental ? effectiveRisk(state).minimumScore : state.config.threshold,
      cycle: series?.info?.cycle, decision,
      next: expectedTrigger(instrument, trigger, series?.history.at(-1)?.end, now),
      error: storageError || failures.get(seriesKey(id, trigger)) || activeSeries?.series[trigger]?.error?.message
    });
  }
  const panel = $('multi-timeframe');
  if (panel.open) {
    const multi = state.multiTimeframe?.[id], now = Math.max(Date.now(), multi?.asOf ?? 0);
    const profile = state.multiProfile ?? 'intraday';
    const roles = state.multiRoles?.[profile];
    renderMultiPanel(panel, multi ? multiTimeframeContext(multi, now, { profile, roles }) : null,
      marketSource === 'ctrader' ? { provider: 'cTrader demo', ...brokerBudget() } :
        { provider: 'Twelve Data', ...budgetStatus(state.apiBudget ?? createBudget(), now) }, profile, formatPrice,
      !sourceReady() ? 'Fonte dati non collegata.' : !platform.online() ? 'Offline · contesto dalla cache.' : '',
      multi && marketSource === 'ctrader' ? dataStatus(multi, 'M1', now) : null);
  }
}

async function change(mutator) {
  if (!store) { storageError = 'Archivio locale non disponibile'; return; }
  try {
    const activeStore = store;
    const updated = await activeStore.update(mutator);
    if (activeStore !== store) return;
    state = updated;
    storageError = '';
  } catch {
    storageError = 'Errore archivio locale: decisione non salvata';
  }
  render();
}

function emitLocalAlerts() {
  if (!store || !localAlerts.available() || !state.alertPreferences?.local || !platform.visible()) return;
  if (alertDispatch || !state.liveAlerts?.events.some(event => event.local && Date.now() - event.at <= 360_000 && !state.liveAlerts.delivered.includes(event.id))) return;
  const storage = store;
  alertDispatch = (async () => {
    let events;
    await storage.update(current => { events = claimLocalAlerts(current, Date.now()); });
    for (const event of events) {
      try { await localAlerts.send(event); } catch { $('alert-feedback').textContent = 'Consegna locale non riuscita; avviso nel registro'; }
    }
  })().catch(() => { $('alert-feedback').textContent = 'Archivio avvisi locale non disponibile'; })
    .finally(() => { alertDispatch = null; });
}

function observedFeedFrame(root, symbol) {
  return root.positions[symbol]?.frame ?? activeTrigger(root) ?? (symbol === id ? frame : root.scanner?.frame ?? 'M15');
}

function checkFeedAge(root, now, historical) {
  const symbols = new Set([...Object.keys(root.positions), ...(historical ? [] : [id, ...(root.scanner?.watch ?? [])])]);
  for (const symbol of symbols) {
    const archive = root.multiTimeframe?.[symbol];
    if (!archive) continue;
    const interval = observedFeedFrame(root, symbol);
    const data = dataStatus(archive, interval, Math.max(now, archive.asOf));
    if (data.status === 'degraded' || data.status === 'ready') feedAlert(root, symbol, interval, data.status, data.message, now);
  }
}

function storeStructureObservation(current, symbol, archive, at) {
  if (!archive || current.decisionMode !== 'structure-flow') return;
  const studies = current.priceStudies ??= {};
  const study = studies[symbol] ??= createPriceStudy();
  const { operating, guide } = moduleOptions(current);
  observeStructureStudy(study, archive, operating, guide, Math.max(at, archive.asOf));
}
function macroOptions(options, symbol) {
  return { required: options.requireCalendar, before: options.macroBefore ?? 15, after: options.macroAfter ?? 15,
    currencies: symbol === 'EUR/USD' ? ['USD', 'EUR'] : ['USD'] };
}
function macroAlerts(current, now) {
  if (!usesFusion(current)) return;
  const options = current.fusionOptions ?? {}, source = importedCalendarAt(options.calendar, now);
  const assessment = macroAssessment(source, now, macroOptions(options, id));
  for (const event of assessment.alert ?? []) recordAlert(current, {
    id: 'macro|' + event.id + '|' + event.scheduledAt, types: ['macro'], at: now,
    reason: [event.name, event.country, event.currency, date(event.scheduledAt)].filter(Boolean).join(' · ')
  });
}

function decideMarket(current, instrument, snapshot, at, archive, previous) {
  const decide = current.decisionMode === ADAPTIVE_SELECTOR ? evaluateAdaptiveSelector : evaluateDecision;
  const ordinary = fusionOnly(current) ? null : decide(snapshot, {
    at, settings: effectiveRisk(current), enabledStrategies: enabledFor(current), previous
  });
  if (!usesFusion(current)) return ordinary;
  const trigger = snapshot.roles.trigger ?? snapshot.roles.setup;
  const row = snapshot.frames[trigger];
  const options = current.fusionOptions ?? {};
  const models = current.fusion ??= {};
  const model = models[seriesKey(instrument.id, trigger)] ??= createFusion(options.price);
  const known = archive.series[trigger].intelligence?.history ?? [];
  const isolated = fusionVariantSetup(current.decisionMode);
  const setups = isolated ? { ...options.setups, enabled: [isolated] } : options.setups;
  if (row?.data.status === 'ready') observeFusion(model, instrument, known, at, row.context, setups);
  const broker = current.paperCapital?.settings.brokers[instrument.id];
  const fusion = evaluateFusion(model, snapshot, {
    mode: options.mode, at, settings: effectiveRisk(current), adaptive: options.adaptive, enabledSetups: setups?.enabled,
    account: current.paperCapital, guard: current.riskGuard, requireAccount: true,
    macro: importedCalendarAt(options.calendar, at), macroRules: macroOptions(options, instrument.id), spreadTicks: broker?.spreadTicks, tickSize: broker?.tickSize
  });
  return ordinary ? mergeFusion(ordinary, fusion) : fusion;
}

function updateScanner(current, archive, interval, at, symbol, snapshot) {
  if (!platform.visible() || appMode !== 'live') return;
  const watched = current.scanner?.watch.includes(symbol) ?? false;
  if (!watched && symbol !== id) return;
  if (isPriceStudy(current.decisionMode)) {
    storeStructureObservation(current, symbol, archive, at);
    return;
  }
  if (isMomentum(current.decisionMode)) {
    const trigger = activeTrigger(current) ?? (symbol === id ? frame : current.scanner?.frame ?? 'M15');
    if (interval !== trigger) return;
    const info = dataStatus(archive, trigger, at), previous = current.radar?.[symbol];
    feedAlert(current, symbol, interval, info.status, info.message, at);
    if (info.status !== 'ready' || at - info.lastCloseAt > ENTRY_AGE ||
        previous?.frame === trigger && previous.candleCloseAt >= info.lastCloseAt) return;
    const history = archive.series[trigger].intelligence.history, bar = history.at(-1);
    if (!bar || bar.end <= (current.decisionSince ?? 0)) return;
    const assessment = momentumAssessment(current, archive, trigger, bar, at, snapshot, history);
    const observation = { ...assessment, frame: trigger, score: assessment.strategies[0]?.score,
      regime: assessment.strategies[0]?.regime };
    (current.radar ??= {})[symbol] = observation;
    return;
  }
  const radarFrame = triggerFor(current);
  const baselineFrame = symbol === id ? frame : current.scanner?.frame ?? 'M15';
  const info = dataStatus(archive, interval, at);
  if (interval === observedFeedFrame(current, symbol)) feedAlert(current, symbol, interval, info.status, info.message, at);
  if (interval === baselineFrame && info.status === 'ready' && at - info.lastCloseAt <= ENTRY_AGE) {
    const key = seriesKey(symbol, interval);
    if (current.baselineScan?.[key]?.candleCloseAt !== info.lastCloseAt) {
      const technical = archive.series[interval].intelligence;
      const mode = current.decisionMode;
      const result = baselineObservation(technical.history, current.config.threshold, liveMomentumFilter(mode) ? (choice, baselineResult) => {
        const context = marketContext(technical, { asOf: at });
        const issue = momentumFilterIssue(mode, context, choice.direction, at);
        if (issue) return issue;
        const preset = current.paperManagement;
        if (['atr-stop', 'structural-target'].includes(preset) && !researchRisk(preset, {
          bar: context.lastBar, result: baselineResult, choice, context, settings: effectiveRisk(current)
        })) return 'Piano di stop e target non idoneo';
        return null;
      } : undefined);
      if (result) (current.baselineScan ??= {})[key] = { ...result, candleCloseAt: info.lastCloseAt, at };
    }
  }
  const triggerInfo = dataStatus(archive, radarFrame, at);
  if (triggerInfo.status !== 'ready' || at - triggerInfo.lastCloseAt > ENTRY_AGE) return;
  const previous = current.radar?.[symbol];
  if (previous?.frame === radarFrame && previous.candleCloseAt >= triggerInfo.lastCloseAt) return;
  const roles = Object.values(rolesFor(current)).filter(Boolean);
  if (roles.some(role => dataStatus(archive, role, at).status !== 'ready')) return;
  const context = snapshot(profileFor(current));
  let observation;
  if (usesFusion(current) || current.decisionMode === ADAPTIVE_SELECTOR) {
    const decision = decideMarket(current, archive.instrument, context, at, archive, previous);
    observation = { ...decision, frame: radarFrame, observedAt: at, candleCloseAt: triggerInfo.lastCloseAt, direction: context.direction,
      regime: decision.market?.regime ?? context.frames[context.roles.structure]?.context?.regime };
  } else observation = radarObservation(context, previous, {
    settings: effectiveRisk(current), enabledStrategies: enabledFor(current)
  });
  if (!observation) return;
  (current.radar ??= {})[symbol] = observation;
  radarAlerts(current, symbol, observation);
}


async function refreshSeries(instrument, interval, priority, process, requestedMinimum = 0) {
  const series = seriesKey(instrument.id, interval);
  const version = credentialVersion, startedAt = Date.now();
  let minimumBars = 0;
  if (pending.has(series)) return;
  const job = {};
  pending.set(series, job);
  render();
  try {
    const monitor = state.multiTimeframe?.[instrument.id];
    const nativeAnchor = monitor && requestAnchor(monitor, interval);
    minimumBars = monitor ? warmupRequest(monitor, interval, Math.max(startedAt, monitor.asOf)) : 0;
    const customRequirements = Object.fromEntries([...Object.keys(frames)].map(name => [name, Math.max(0,
      ...(state.terminal?.assignments ?? []).filter(row => row.instrument === instrument.id)
      .map(row => lookup(state, row.key)?.requirements[name] ?? 0),
      state.positions[instrument.id]?.setup?.custom?.requirements[name] ??
        state.positions[instrument.id]?.setup?.catalogue?.requirements[name] ?? 0)]));
    if ((monitor?.series[interval]?.intelligence?.history.length ?? 0) < customRequirements[interval]) {
      minimumBars = Math.max(minimumBars, requestedMinimum, customRequirements[interval] + 8);
    }
    const recoveringCalendar = instrument.brokerSource && monitor?.series[interval]?.brokerCalendarStamp !== calendarStamp(instrument);
    const coreAnchor = process && state.series[series]?.history.at(-1);
    const anchor = [nativeAnchor, coreAnchor].filter(Boolean).sort((a, b) => a.t - b.t)[0];
    const bootstrap = recoveringCalendar || !nativeAnchor || process && !coreAnchor;
    const batch = await feed.read(instrument, interval, anchor, { priority, bootstrap, minBars: minimumBars });
    if (!batch || version !== credentialVersion) return;
    await change(current => {
      if (version !== credentialVersion) return;
      const symbol = instrument.id, historical = appMode !== 'live';
      const archive = multiDataFor(current, instrument, batch.requestedAt - 1);
      if (instrument.brokerSource) archive.instrument = instrument;
      const asOf = Math.max(archive.asOf, batch.observedAt);
      ingestNative(archive, interval, batch, { asOf, warmups: customRequirements });
      if (instrument.brokerSource) {
        archive.series[interval].brokerCalendarStamp = calendarStamp(instrument);
        archive.series[interval].brokerCalendarAttempt = null;
      }
      if (batch.recoveryError && archive.series[interval].requestedAt === batch.requestedAt) {
        recordFeedFailure(archive, interval, batch.recoveryError, batch.observedAt, priority);
      }
      if (interval === 'M1') return;
      if (minimumBars && archive.series[interval].requestedAt === batch.requestedAt) {
        archive.series[interval].warmupAttemptAt = batch.observedAt;
      }
      const snapshot = options => multiTimeframeContext(archive, asOf, options);
      const verifiedBrokerFrames = options => !instrument.brokerSource || Boolean(instrument.brokerCalendar) &&
        Object.values(resolveRoles(options.profile ?? 'intraday', options.roles)).filter(Boolean).every(name =>
          archive.series[name].brokerCalendarStamp === calendarStamp(instrument));
      const experimental = isExperimental(current);
      const effectiveTrigger = operationalTrigger(current, symbol, id, frame, activeTrigger(current),
        !historical && platform.visible());
      const terminalEnabled = current.terminal?.active;
      const bindings = terminalEnabled ? (current.terminal.assignments ?? []).filter(row => row.instrument === symbol) : [];
      const terminalPair = bindings.length > 0;
      const builtin = bindings.find(row => row.key === BUILT_IN);
      const catalogue = builtin && assistantCatalogue(current,builtin);
      const custom = bindings.some(row => lookup(current, row.key)?.definition.frame === interval);
      const assigned = custom || catalogue?.definition.frame === interval;
      const isTrigger = terminalEnabled ? assigned && !historical && platform.visible() :
        !isPriceStudy(current.decisionMode) && effectiveTrigger === interval;
      const activePosition = current.positions[symbol]?.frame === interval;
      const cooldown = current.cooldown[symbol]?.frame === interval;
      if (!historical) updateScanner(current, archive, interval, asOf, symbol, snapshot);
      if (!(activePosition || !historical && (process || isTrigger || cooldown))) return;
      const core = intelligenceSeries(current, instrument, interval);
      if (instrument.brokerSource && isBrokerCoarse(interval) && !batch.validation?.blocked) {
        const verified = new Map(archive.series[interval].native.map(bar => [bar.t, bar]));
        for (const bar of current.series[series]?.history ?? []) {
          const native = verified.get(bar.t);
          if (native && ['o', 'h', 'l', 'c'].every(key => native[key] === bar[key])) bar.end = native.end;
        }
      }
      const reliable = trade => reliableMark(current, trade, batch.observedAt);
      const paper = paperCapitalHooks(current, instrument, interval, () => {
        const intelligence = archive.series[interval]?.intelligence;
        return intelligence?.cursor && intelligence.observedAt <= batch.observedAt ?
          marketContext(intelligence, { asOf: batch.observedAt }) : null;
      }, reliable);
      const filterMode = current.decisionMode;
      const filtered = liveMomentumFilter(filterMode);
      const preset = filtered ? current.paperManagement ?? 'original' : null;
      let contextBar = null, technicalContext = null;
      const technicalAt = bar => {
        if (contextBar === bar.end) return technicalContext;
        contextBar = bar.end;
        technicalContext = null;
        const intelligence = archive.series[interval]?.intelligence;
        if (instrument.brokerSource && archive.series[interval]?.brokerCalendarStamp !== calendarStamp(instrument) ||
            intelligence?.cursor?.end !== bar.end || intelligence.observedAt > asOf) return null;
        technicalContext = marketContext(intelligence, { asOf });
        return technicalContext;
      };
      const scopeAt = terminalPair ? Math.max(current.terminal.activatedAt ?? 0, builtin?.at ?? 0) : symbol === id ? (experimental ? instrumentSince : viewSince) : current.scanner?.enabledAt ?? 0;
      processBatch(current, {
        instrument, frame: interval, ...batch,
        entryAfter: Math.max(scopeAt, resumeAt, usesDecision(current) ? current.decisionSince ?? 0 : 0),
        allowEntries: !current.monitoring?.paused && isTrigger && asOf === batch.observedAt &&
          (!paperHalted(current) || modeOf(current)==='signals') &&
          (!assigned || modeOf(current)==='signals' || (instrument.brokerSource && current.paperCapital?.enabled &&
            Boolean(current.paperCapital.settings.brokers[symbol]))),
        signalOnly: modeOf(current)==='signals',
        entryGate: custom || intelligenceSettings(current).mode === 'technical' ? undefined : (bar,at,choice) => {
          const assessment=selectedIntelligence(current,symbol,interval,at,choice.score);
          (current.intelligenceDecisions ??= {})[symbol]=assessment;
          return assessment;
        },
        ...(filtered ? { strategy: { ...baseline, id: filterMode, managementPreset: preset,
          version: baseline.version + '+' + filterMode + (preset === 'original' ? '' : '+' + preset) + '/1' },
          entryFilter: (bar, _result, choice) => !momentumFilterIssue(filterMode, technicalAt(bar), choice.direction, asOf),
          entryPlan: ['atr-stop', 'structural-target'].includes(preset) ? (bar, result, choice) => {
            const risk = researchRisk(preset, { bar, result, choice, context: technicalAt(bar), settings: effectiveRisk(current) });
            return risk ? { strategyId: filterMode, name: strategyLabel(filterMode), risk, reason: 'Piano di rischio sperimentale' } : null;
          } : undefined } : {}),
        onHold: (position, bar, at) => {
          if (position.setup?.executionMode === 'quote') {
            if (position.setup.custom) observeCustomExit(position, archive, bar, at);
            else {
              const last = technicalAt(bar);
              if (!last) return;
              position.quoteATR = last.volatility.atr;
              const policy = position.setup.catalogue;
              if (policy.originalRisk) {
                const options = { profile:position.setup.profile, roles:position.setup.roles };
                updateRiskAtClose(position, bar, at, verifiedBrokerFrames(options) ? snapshot(options) : null,
                  { timely:true, reliable:true });
                if (Object.hasOwn(RESEARCH_MANAGEMENT, position.managementPreset)) {
                  observeResearchExit(position, bar, at, last, position.managementPreset);
                }
              } else if (!position.exitIntent) {
                const score = baseline.evaluate(current.series[series].history)?.[position.direction > 0 ? 'sell' : 'buy'];
                if (score?.score >= position.setup.catalogue.threshold) {
                  position.exitIntent = { ...score, reason:'SCORE_OPPOSTO', observedAt:at, reference:bar.c };
                }
              }
              position.ruleStatus = position.exitIntent ? 'Uscita da strategia in attesa di quotazione' : 'Protezioni attive';
            }
            return;
          }
          if (Object.hasOwn(RESEARCH_MANAGEMENT, position.managementPreset)) {
            observeResearchExit(position, bar, at, technicalAt(bar), position.managementPreset);
          }
        },
        entryDecision: custom ? (bar, at) => {
          const candidates = customCandidates(current, symbol, interval, bar.end);
          return decideCustom(candidates, archive, bar, at, interval);
        } : isMomentum(current.decisionMode) ? (bar, at) => {
          if (requiresMomentumGuide(current.decisionMode) && !verifiedBrokerFrames(profileFor(current))) {
            return { state: 'noTrade', candleCloseAt: bar.end, observedAt: at,
              reason: 'In attesa di storico verificato con il calendario cTrader corrente' };
          }
          return momentumAssessment(current, archive, interval, bar, at, snapshot, current.series[series].history);
        } :
          experimental ? (bar, at) => {
          try {
            const profile = profileFor(current);
            if (!verifiedBrokerFrames(profile)) return { state: 'noTrade', candleCloseAt: bar.end, observedAt: at,
              reason: 'In attesa di storico verificato con il calendario cTrader corrente' };
            const assessment = snapshot(profile);
            const trigger = assessment.frames[interval]?.data;
            if (trigger?.lastCloseAt !== bar.end || trigger.lastPrice !== bar.c) {
              return { state: 'noTrade', candleCloseAt: bar.end, observedAt: at,
                reason: 'Candela trigger diretta non allineata al contesto confermato' };
            }
            return { ...decideMarket(current, instrument, assessment, at, archive, current.decisions?.[symbol]),
              candleCloseAt: bar.end, observedAt: at };
          } catch (error) {
            return { state: 'noTrade', candleCloseAt: bar.end, observedAt: at, reason: 'Errore del decisore: ' + error.message };
          }
        } : undefined,
        onEntryCheck: builtin ? (code, bar) => {
          const decisions = current.terminal.decisions ??= {};
          if (decisions[series]?.candleCloseAt === bar.end) return;
          const values = { entered:'Condizioni del catalogo soddisfatte', threshold:'Soglia tecnica non raggiunta',
            feed:'Candela non utilizzabile al momento della valutazione', initial:'Warm-up in corso',
            inactive:'Assistente o ingressi in pausa', position:'Posizione o ingresso già registrato',
            cooldown:'Pausa tra operazioni', filter:'Filtro della strategia non soddisfatto',
            warmup:'Storico non sufficiente', intelligence:'Contesto macro o intermarket non idoneo' };
          decisions[series] = { state:code === 'entered' ? 'confirmed' : 'noTrade',
            reason: values[code] ?? 'Nessun ingresso valutabile', at:asOf, candleCloseAt:bar.end };
        } : undefined,
        onDecision: decision => {
          if (assigned) {
            (current.terminal.decisions ??= {})[series] = {
              state: decision.state, reason: decision.reason || 'Nessuna regola attiva', at: decision.observedAt, candleCloseAt:decision.candleCloseAt,
              strategies: decision.strategies
            };
          }
          if (!custom) (current.decisions ??= {})[symbol] = decision;
        },
        contextForExit: position => {
          const options = { profile: position.setup.profile, roles: position.setup.roles };
          return asOf === batch.observedAt && verifiedBrokerFrames(options) ? snapshot(options) : null;
        },
        ...paper,
        scheduledExit: momentumScheduledExit,
        onFill: (position, bar, at) => {
          if ((position.setup?.profitMode || position.setup?.strategyId === 'momentum-scalping') && !current.paperCapital?.enabled) {
            position.cancelReason = 'Capitale avanzato disattivato prima dell’ingresso';
            return false;
          }
          const accepted=paper.onFill?.(position, bar, at);
          if(accepted!==false && position.capitalStatus!=='denied') recordAlert(current,{
            id:position.id+'|entry',types:['entry'],at,positionId:position.id,direction:position.direction>0?'BUY':'SELL',instrument:position.instrument,frame:position.frame,
            strategy:position.setup?.name??position.strategyId,reference:position.entry.price,stop:position.stop,target:position.target,
            risk:position.capitalPlan?.initialRisk,reason:'Posizione paper aperta'
          });
          return accepted;
        },
        onSignal: (signal, position, bar) => {
          if (builtin) {
            const originalRisk = Boolean(position.risk);
            if (!originalRisk) {
              const stop = bar.c - position.direction * 1.5 * position.atr;
              const target = bar.c + position.direction * 3 * position.atr;
              position.risk = { stop, target, rr:2, minimumRR:1, anchor:stop };
            }
            position.setup = { ...position.setup, executionMode:'quote', catalogue:{ ...catalogue, originalRisk,
              threshold:current.config.threshold }, strategyId:position.setup?.strategyId ?? position.strategyId ?? 'baseline',
              name:position.setup?.name ?? catalogue.name, expiresAt:Math.min(position.setup?.expiresAt ?? Infinity, signal.observedAt + 120_000),
              risk:position.risk };
            signal.strategyName = position.setup.name;
          }
          const regime = position.setup?.classifiedRegime ?? technicalAt(bar)?.regime;
          if (regime) signal.regime = regime;
          const model = position.setup ?? {};
          const estimate = estimatePaperTrade(current.paperCapital, position);
          const preview = tradeTicket({ instrument: symbol, position, mark: signal, paper: current.paperCapital });
          const brokerSpec = marketSource === 'ctrader' ? brokerStatus.symbols?.[symbol] : null;
          const quote = liveQuotes()[symbol];
          const balance = current.paperCapital?.book?.balance;
          signal.manual = {
            stop: preview.stop, target: preview.target, ratio: preview.ratio, lots: preview.lots,
            risk: preview.risk, riskPercent: balance > 0 && preview.risk != null ? preview.risk / balance * 100 : null,
            projected: preview.projected, margin: estimate.margin, gross: estimate.lots && preview.target ?
              valueCapitalTrade(estimate, preview.target, estimate.entryAt).gross : null,
            commission: estimate.spec?.commissionQuotePerLot != null ? estimate.spec.commissionQuotePerLot * estimate.spec.quoteToEur : estimate.spec?.commissionPerLot, issue: preview.issue,
            expiresAt: model.expiresAt, invalidation: model.invalidation, targets: model.targets,
            spread: quote?.at <= signal.observedAt && signal.observedAt - quote.at <= 15_000 ? quote.spread : null,
            brokerName: brokerSpec?.brokerName
          };
          if (current.demoAssistant && ['manual','automatic'].includes(current.demoAssistant.mode) && terminalPair &&
              modeOf(current)==='signals' && marketSource==='ctrader' && sourceReady() &&
              Number.isFinite(preview.stop) && Number.isFinite(preview.target)) {
            signal.demo={ account:brokerAccount, riskPercent:Math.min(current.demoAssistant.risk, current.demoAssistant.risk * (model.riskFactor ?? 1)),
              expiresAt:Math.min(model.expiresAt ?? Infinity,signal.observedAt+120000),
              custom:model.custom, catalogue:model.catalogue, policy:model.catalogue?.originalRisk ?
                { profile:model.profile,roles:model.roles,risk:{...position.risk,trailingATR:0},atr:position.atr,
                  managementPreset:position.managementPreset } : null };
          }
          if(modeOf(current)!=='signals')paper.onSignal?.(signal, position, bar);
          tradeAlert(current, signal, position, estimate);
        },
        onPositionClosed: (position, bar, at) => {
          paper.onPositionClosed?.(position, bar, at);
          tradeAlert(current, current.signals.at(-1), position);
        },
        onConfirmed: (bars, observedAt) => {
          updateMarketIntelligence(core, bars, observedAt);
          if (!bars.length) return;
          observePaperDay(current, observedAt);
          queueStopOut(current, observedAt, reliable);
          dailyAlerts(current, observedAt);
          sampleJournal(current, observedAt, reliable);
          const assistant=current.demoAssistant, last=bars.at(-1);
          if (assistant?.mode==='automatic' && marketSource==='ctrader' && sourceReady() && platform.visible() &&
            current.config.enabled && !current.monitoring?.paused && last.end > assistant.at &&
            observedAt-last.end<=ENTRY_AGE && !batch.validation?.blocked &&
            dataStatus(archive,interval,Math.max(observedAt,archive.asOf)).status==='ready') {
            for(const position of Object.values(current.demoPositions ?? {})) {
              if(position.account!==brokerAccount || position.symbol!==symbol || position.frame!==interval ||
                  last.end<=position.openedAt) continue;
              if(position.exit && observedAt-position.exit.at<=120000) continue;
              if(position.exit) { position.exit=null; position.exitIntent=null; }
              if(position.custom) {
                const inputs=availableInputs(archive,position.custom.requirements,observedAt,interval,last.end);
                if(Object.keys(position.custom.requirements).every(name=>inputs[name]) &&
                    ruleValue(position.custom.definition.exit[position.side==='BUY'?'buy':'sell'],inputs)===true) {
                  position.exit={positionId:position.id,at:observedAt};
                }
              } else if (position.catalogue && !position.catalogue.originalRisk) {
                const choice=baseline.evaluate(current.series[series].history)?.[position.side==='BUY'?'sell':'buy'];
                if(choice?.score>=position.catalogue.threshold) position.exit={positionId:position.id,at:observedAt};
              } else if(position.policy?.risk) {
                const { profile,roles }=position.policy;
                updateRiskAtClose(position,last,observedAt,verifiedBrokerFrames({profile,roles}) ? snapshot({profile,roles}) : null,
                  {timely:true,reliable:true});
                if(Object.hasOwn(RESEARCH_MANAGEMENT,position.policy.managementPreset)) {
                  observeResearchExit(position,last,observedAt,technicalAt(last),position.policy.managementPreset);
                }
                if(position.exitIntent) position.exit={positionId:position.id,at:observedAt,reason:position.exitIntent.reason};
              }
            }
          }
        }
      });
      if (activePosition && (historical || !platform.visible())) {
        const info = dataStatus(archive, interval, asOf);
        feedAlert(current, symbol, interval, info.status, info.message, batch.observedAt);
      }
    });
    failures.delete(series);
    emitLocalAlerts();
  } catch (error) {
    if (version !== credentialVersion) return;
    if (instrument.brokerSource && error.status === 429) scheduleBrokerResume();
    if (process || selected() === series) failures.set(series, error.message);
    await change(current => {
      if (version !== credentialVersion) return;
      const monitor = multiDataFor(current, instrument, startedAt - 1);
      if ((monitor.series[interval]?.requestedAt ?? -1) <= startedAt) {
        recordFeedFailure(monitor, interval, error, Date.now(), priority);
        if (instrument.brokerSource) monitor.series[interval].brokerCalendarAttempt = calendarStamp(instrument);
        if (error.kind !== 'budget' && minimumBars) monitor.series[interval].warmupAttemptAt = startedAt;
        if (error.kind !== 'budget' && interval === observedFeedFrame(current, instrument.id)) feedAlert(current, instrument.id, interval, 'unavailable', error.message, Date.now());
      }
    });
    emitLocalAlerts();
  } finally {
    if (pending.get(series) === job) { pending.delete(series); render(); }
  }
}

async function refreshOpening() {
  if (appMode !== 'live' || state.decisionMode !== 'opening-pulse' || !platform.visible() || !platform.online() || !sourceReady()) return;
  const now = Date.now();
  const usage = budgetStatus(state.apiBudget ?? createBudget(), now);
  if (marketSource === 'ctrader' && brokerRetryAt() > now) return;
  if (marketSource === 'twelve' && (usage.blockedUntil > now || usage.usedMinute >= usage.perMinute || usage.usedDay >= usage.perDay - usage.reserve)) return;
  const symbols = [...new Set([id, ...(state.scanner?.watch ?? [])])];
  let selectedWindow, symbol;
  for (let attempt = 0; attempt < symbols.length; attempt++) {
    symbol = symbols[openingCursor++ % symbols.length];
    if (!supported(symbol)) continue;
    selectedWindow = nextOpeningRequest(state.priceStudies?.[symbol]?.opening, currentInstrument(symbol), now);
    if (selectedWindow) break;
  }
  if (!selectedWindow) return;
  const instrument = currentInstrument(symbol), version = credentialVersion;
  let admitted = false;
  await change(current => {
    if (current.decisionMode !== 'opening-pulse' || version !== credentialVersion || inBacktest()) return;
    const studies = current.priceStudies ??= {};
    const book = (studies[symbol] ??= createPriceStudy()).opening;
    if (nextOpeningRequest(book, instrument, now)?.key !== selectedWindow.key) return;
    book.lastRequestAt = now;
    const attempts = book.attempts ??= {};
    for (const key of Object.keys(attempts)) if (+key.split('|').at(-1) < selectedWindow.day - 3 * frames.D1.ms) delete attempts[key];
    attempts[selectedWindow.key] = (attempts[selectedWindow.key] ?? 0) + 1;
    admitted = true;
  });
  if (!admitted || storageError || inBacktest()) return;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  let rows, error;
  try {
    const batch = await (marketSource === 'ctrader' ? brokerApi : budgetedAdapter).read({ instrument, frame: 'M1', limit: 6,
      before: selectedWindow.open, now: Date.now, priority: 'analysis', signal: controller.signal });
    if (marketSource === 'ctrader' && batch.validation?.blocked) {
      throw new Error(Object.keys(batch.validation.reasons).join(' · ') || 'Barre M1 non idonee');
    }
    rows = batch.bars;
  } catch (failure) {
    const access = [401, 403, 404].includes(failure.status);
    error = { message: failure.message, retryAt: failure.retryAt ?? Date.now() + (access ? 15 : 3) * MINUTE };
  } finally { clearTimeout(timeout); }
  if (version !== credentialVersion || inBacktest()) return;
  await change(current => {
    const book = current.priceStudies?.[symbol]?.opening;
    if (!book || book.lastRequestAt !== now || version !== credentialVersion) return;
    book.error = error ?? null;
    const at = Date.now();
    if (rows) ingestOpeningMinutes(book, rows.filter(bar => bar.t >= selectedWindow.start && bar.t < selectedWindow.open), at);
    const study = priceStudyContext(current.priceStudies[symbol], 'opening-pulse', instrument, at, moduleOptions(current));
    if (error || study.window?.key === selectedWindow.key && ['insufficient', 'invalidated'].includes(study.window.status)) {
      feedAlert(current, symbol, 'M1', 'unavailable', error?.message ?? study.window.reason, at);
    } else if (study.window?.range) feedAlert(current, symbol, 'M1', 'ready', 'Range M1 confermato', at);
  });
}

// The visible cTrader chart must not wait for historical requests for other series.
async function refreshChart({ reconnect = false } = {}) {
  if (marketSource !== 'ctrader' || !store || !sourceReady() || !marketInstrument(id) ||
      !platform.visible() || !platform.online() || appMode !== 'live' || liveTab !== 'chart' || brokerRetryAt() > Date.now()) return;
  const archive = state.multiTimeframe?.[id], now = Math.max(Date.now(), archive?.asOf ?? 0);
  const process = state.positions[id]?.frame === frame || state.cooldown[id]?.frame === frame ||
    (!isPriceStudy(state.decisionMode) && (!isExperimental(state) || triggerFor(state) === frame));
  const task = { instrument: id, frame, process };
  const error = archive?.series[frame].error;
  const calendarChanged = archive && calendarRequested(archive.series[frame]) !== calendarStamp(currentInstrument(id));
  if (!calendarChanged && error?.retryAt > now && (!reconnect || !['network', 'access', 'timeout'].includes(error.kind))) return;
  const last = archive?.series[frame].intelligence?.history.at(-1);
  const closeDue = last && tradingSession(currentInstrument(id), now) &&
    now - archive.series[frame].requestedAt >= 12_000 && inspectBars(currentInstrument(id), frame, [last], now).stale;
  if (!calendarChanged && !reconnect && !closeDue && !requestIsDue(state, task, now, true)) return;
  if (!calendarChanged && !reconnect && archive?.series[frame].requestedAt > now - 12_000) return;
  await refreshSeries(currentInstrument(id), frame, state.positions[id]?.frame === frame ? 'operational' : 'analysis', process);
}

async function refreshBrokerMinutes() {
  if (marketSource !== 'ctrader' || appMode !== 'live' || !store || !sourceReady() ||
      !platform.visible() || !platform.online() || brokerRetryAt() > Date.now()) return;
  const instrument = marketInstrument(id), archive = state.multiTimeframe?.[id];
  const now = Math.max(Date.now(), archive?.asOf ?? 0);
  if (!instrument || !archive || !archive.series.M1 || now - archive.series.M1.requestedAt < 30_000 ||
      !refreshDue(archive, 'M1', now)) return;
  await refreshSeries(instrument, 'M1', 'analysis', false);
}

async function refresh() {
  if (!store) return;
  if (running) { rerun = true; return; }
  running = true;
  try {
    do {
      rerun = false;
      const activeStore = store;
      const snapshot = await activeStore.read();
      if (activeStore !== store) { rerun = true; continue; }
      state = snapshot;
      render();
      if (!sourceReady() || !platform.online() || inBacktest()) break;
      const historical = appMode !== 'live';
      if(!historical && platform.visible() && ['macro','full'].includes(intelligenceSettings(state).mode)) void refreshMacro();
      const plans = planLiveRequests({ root: state, selected: id, frame, trigger: activeTrigger(state),
        roles: state.decisionMode === 'momentum-scalping' ? { setup: 'M5' } : rolesFor(state), visible: platform.visible(), historical, cursor: scannerCursor });
      scannerCursor = plans.next;
      if (!historical && platform.visible()) {
        const terminal = terminalTasks(state, id, terminalCursor, row => assistantCatalogue(state,row));
        terminalCursor = terminal.next;
        const tasks = new Map();
        for (const task of [...plans.rows.filter(row => row.priority === 'operational'), ...terminal.rows, ...plans.rows]) {
          const key = seriesKey(task.instrument, task.frame), previous = tasks.get(key);
          if (previous) {
            previous.minBars = Math.max(previous.minBars ?? 0, task.minBars ?? 0);
            previous.process ||= task.process;
          } else tasks.set(key, task);
        }
        plans.rows = [...tasks.values()];
      }
      if (marketSource === 'ctrader' && !historical && platform.visible()) {
        plans.rows.push({ instrument: id, frame: 'M1', priority: 'analysis', process: false });
      }
      if (platform.visible() && plans.rows.length) await change(current => {
        const now = Date.now(), monitoring = current.monitoring ??= {};
        const previous = monitoring.lastCycle && now - monitoring.lastCycle > 360_000 ? monitoring.lastCycle : null;
        const recovered = monitorRecovery(previous, now, lastPause);
        if (recovered) monitoring.recovery = recovered;
        monitoring.lastCycle = now;
        checkFeedAge(current, now, historical);
        if (!historical) recordManualStates(current, now);
        if (!historical) {
          macroAlerts(current, now);
          const config=intelligenceSettings(current);
          if(['macro','full'].includes(config.mode)) for(const event of selectedIntelligence(current,id,frame,now).calendar?.alert??[]) {
            recordAlert(current,{id:'official-macro|'+event.id+'|'+event.scheduledAt,types:['macro'],at:now,reason:event.name+' · '+italy.format(event.scheduledAt)});
          }
        }
      });
      if (!storageError && platform.visible() && plans.rows.length) lastPause = null;
      emitLocalAlerts();
      let openingChecked = false;
      for (const task of plans.rows) {
        const { instrument, frame: interval, priority, process } = task;
        if (activeStore !== store || !platform.online() || !sourceReady() || inBacktest()) break;
        if (marketSource === 'ctrader' ? !marketInstrument(instrument) : !supported(instrument)) continue;
        // A screen transition can happen while a request is in flight.
        if (historical !== (appMode !== 'live')) { rerun = true; break; }
        if (!platform.visible() && state.positions[instrument]?.frame !== interval) continue;
        if (!openingChecked && priority === 'analysis') {
          openingChecked = true;
          await refreshOpening();
          if (inBacktest()) break;
        }
        const monitor = state.multiTimeframe?.[instrument];
        const now = Math.max(Date.now(), monitor?.asOf ?? 0);
        const operational = priority === 'operational';
        const activeChart = !historical && liveTab === 'chart' && instrument === id && frame === interval;
        const newCalendar = marketSource === 'ctrader' && monitor &&
          calendarRequested(monitor.series[interval]) !== calendarStamp(currentInstrument(instrument));
        const needsWarmup = (task.minBars ?? 0) > (monitor?.series[interval]?.intelligence?.history.length ?? 0) &&
          now - (monitor?.series[interval]?.warmupAttemptAt ?? 0) >= 300_000;
        if (!newCalendar && !needsWarmup && !requestIsDue(state, task, now, activeChart)) continue;
        const error = monitor?.series[interval]?.error;
        const canUseReserve = operational && error?.kind === 'budget' && error.priority === 'analysis';
        if (!newCalendar && error?.retryAt > now && !canUseReserve) continue;
        if (marketSource === 'ctrader' && brokerRetryAt() > now) break;
        const usage = budgetStatus(state.apiBudget ?? createBudget(), now);
        if (marketSource === 'twelve' && (usage.blockedUntil > now || usage.usedMinute >= usage.perMinute || usage.usedDay >= usage.perDay)) break;
        if (marketSource === 'twelve' && !operational && usage.usedDay >= usage.perDay - usage.reserve) continue;
        await refreshSeries(currentInstrument(instrument), interval, priority, process, task.minBars);
      }
      if (!openingChecked && !inBacktest()) await refreshOpening();
      emitLocalAlerts();
    } while (rerun);
  } catch {
    storageError = 'Archivio locale non disponibile';
    render();
  } finally {
    running = false;
  }
}

for (const [mode, label] of [['baseline-no-range', 'Momentum No Range'], ...Object.entries(MOMENTUM_FILTERS),
  [ADAPTIVE_SELECTOR, 'Selettore di regime'], ...FUSION_VARIANTS]) $('decision-mode').add(new Option(label + ' · sperimentale', mode));
for (const [mode, label] of Object.entries(MOMENTUM)) $('decision-mode').add(new Option(label + ' · sperimentale', mode));
for (const entry of strategies) $('decision-mode').add(new Option(strategyLabel(entry.id, entry.name) + ' · individuale', entry.id));
for (const interval of ['M1', ...frameList]) {
  const button = node('button', interval);
  button.dataset.frame = interval;
  $('tfs').append(button);
}

function select(instrument, interval) {
  if (instrument !== id && !supported(instrument)) return;
  const wasMinute = minuteView;
  minuteView = false;
  if (id === instrument && frame === interval) {
    if (wasMinute) render();
    return;
  }
  $('lot-result').textContent = '';
  if (instrument !== id) instrumentSince = Date.now();
  id = instrument;
  frame = interval;
  viewSince = Date.now();
  render();
  const viewInstrument = currentInstrument(instrument);
  void change(current => {
    current.view = { instrument, frame: interval };
    storeStructureObservation(current, instrument, current.multiTimeframe?.[instrument], Date.now());
    if (current.series[seriesKey(instrument, interval)]) intelligenceSeries(current, viewInstrument, interval);
  });
  void refreshChart();
  void refresh();
}

$('tfs').onclick = event => {
  const button = event.target.closest('button');
  if (!button) return;
  if (button.dataset.frame === 'M1') {
    if (marketSource !== 'ctrader') return;
    minuteView = true;
    render();
    void refreshBrokerMinutes();
  } else select(id, button.dataset.frame);
};
$('tools').onclick = async event => {
  const tool = event.target.closest('button')?.dataset.t;
  if (tool === 'on' || tool === 'thr') {
    await change(current => {
      if (tool === 'on') { configure(current, { enabled: !current.config.enabled }, Date.now()); return; }
      const previous = isExperimental(current) ? effectiveRisk(current).minimumScore : current.config.threshold;
      const threshold = previous === 80 ? 90 : previous === 90 ? 70 : 80;
      if (isExperimental(current)) {
        current.experimentalRisk = { ...effectiveRisk(current), minimumScore: threshold };
        clearExperimentalSetups(current);
      } else configure(current, { threshold }, Date.now());
    });
  } else if (tool === 'key') {
    $('key-form').reset();
    $('key-feedback').textContent = key ? 'Chiave memorizzata su questo dispositivo' : '';
    $('key-settings').showModal();
  } else if (tool === 'ledger') {
    drawLedger();
    $('ledger').showModal();
  } else if (tool === 'clear') {
    chart.clear();
  } else if (['line', 'dot', 'level', 'crosshair'].includes(tool)) {
    drawing = drawing === tool ? '' : tool;
    chart.setTool(drawing);
    for (const button of $('tools').querySelectorAll('[data-t="line"], [data-t="dot"], [data-t="level"], [data-t="crosshair"]')) {
      button.classList.toggle('on', button.dataset.t === drawing);
    }
  }
};
$('key-close').onclick = () => $('key-settings').close();
$('key-form').onsubmit = async event => {
  event.preventDefault();
  const next = event.submitter?.value === 'remove' ? '' : event.target.elements.credential.value.trim();
  if (!next && event.submitter?.value !== 'remove') {
    $('key-feedback').textContent = 'Inserisci una chiave o scegli Rimuovi chiave';
    return;
  }
  try { platform.writeKey(next); }
  catch { $('key-feedback').textContent = 'Memoria locale della chiave non disponibile'; return; }
  key = next;
  event.target.reset();
  $('key-settings').close();
  credentialVersion++;
  feed.invalidate();
  failures.clear();
  await change(current => {
    for (const study of Object.values(current.priceStudies ?? {})) {
      study.opening.error = null;
      study.opening.attempts = {};
      study.opening.lastRequestAt = null;
    }
    for (const monitor of Object.values(current.multiTimeframe ?? {})) {
      for (const entry of Object.values(monitor.series)) if (entry.error?.kind === 'access') entry.error = null;
    }
  });
  viewSince = instrumentSince = resumeAt = Date.now();
  void refresh();
};

const fusionForm = $('fusion-form');
const fusionSetups = createSetupControls($('fusion-setups'));
$('fusion-button').onclick = () => {
  const options = state.fusionOptions ?? {}, fields = fusionForm.elements;
  const adaptive = adaptiveSettings(options.adaptive), profit = profitSettings(options.profit);
  fields.mode.value = options.mode ?? 'structure';
  fields.multi.checked = Boolean(options.multi);
  fusionSetups.load(options.setups?.enabled);
  fields.calendar.checked = Boolean(options.requireCalendar);
  fields.calendarFile.value = '';
  fields.removeCalendar.checked = false;
  fields.macroBefore.value = options.macroBefore ?? 15;
  fields.macroAfter.value = options.macroAfter ?? 15;
  fields.adaptive.checked = adaptive.enabled;
  fields.preset.value = adaptive.preset;
  fields.maxSpread.value = adaptive.maxSpreadTicks;
  for (const id of ['drawdownAt', 'abnormal', 'drawdown', 'countertrend']) fields[id].value = adaptive[id];
  fields.partials.checked = profit.enabled;
  fields.targetFractions.value = profit.targets.join(',');
  fields.lotFractions.value = profit.fractions.join(',');
  fields.breakEven.checked = profit.breakEven;
  fields.trailingATR.value = profit.trailingATR;
  fields.trailingStructure.checked = profit.trailingStructure;
  fields.reduceOnAbnormal.value = profit.reduceOnAbnormal;
  const price = institutionalSettings(options.price);
  for (const key of ['equalATR', 'gapATR', 'displacementATR', 'zoneLifetime']) fields[key].value = price[key];
  $('fusion-feedback').textContent = options.calendar ? 'Calendario caricato · ' + options.calendar.source :
    'Nessun calendario caricato. cTrader richiede un adattatore dati.';
  $('fusion-settings').showModal();
};
$('fusion-close').onclick = () => $('fusion-settings').close();
fusionForm.onsubmit = async event => {
  event.preventDefault();
  const fields = fusionForm.elements;
  try {
    const numbers = input => input.value.split(',').map(value => Number(value.trim()));
    const file = fields.calendarFile.files[0];
    if (file?.size > 2_000_000) throw new RangeError('Calendario troppo grande');
    const calendar = file ? importCalendar(await file.text()) : fields.removeCalendar.checked ? null : state.fusionOptions?.calendar;
    if (![fields.macroBefore, fields.macroAfter].every(field => Number.isFinite(Number(field.value)) && Number(field.value) >= 0)) {
      throw new RangeError('Finestra macro non valida');
    }
    const options = {
      mode: fields.mode.value, multi: fields.multi.checked, calendar,
      setups: { ...state.fusionOptions?.setups, enabled: fusionSetups.read() },
      macroBefore: Number(fields.macroBefore.value), macroAfter: Number(fields.macroAfter.value),
      price: institutionalSettings(Object.fromEntries(['equalATR', 'gapATR', 'displacementATR', 'zoneLifetime']
        .map(key => [key, Number(fields[key].value)]))), requireCalendar: fields.calendar.checked,
      adaptive: adaptiveSettings({ preset: fields.preset.value, enabled: fields.adaptive.checked, maxSpreadTicks: Number(fields.maxSpread.value),
        drawdownAt: Number(fields.drawdownAt.value), ...(fields.preset.value === 'custom' ?
          Object.fromEntries(['abnormal', 'drawdown', 'countertrend'].map(key => [key, Number(fields[key].value)])) : {}) }),
      profit: profitSettings({ enabled: fields.partials.checked, targets: numbers(fields.targetFractions), fractions: numbers(fields.lotFractions),
        breakEven: fields.breakEven.checked, trailingATR: Number(fields.trailingATR.value), trailingStructure: fields.trailingStructure.checked, reduceOnAbnormal: Number(fields.reduceOnAbnormal.value) })
    };
    await change(current => {
      if (JSON.stringify(current.fusionOptions?.price) !== JSON.stringify(options.price)) current.fusion = {};
      const enabled = enabledFusionSetups(options.setups.enabled);
      for (const model of Object.values(current.fusion ?? {})) {
        pruneFusionSetups(model.setups, enabled);
        model.confirmed = model.confirmed.filter(item => enabled.has(item.key));
      }
      current.fusionOptions = options;
      clearExperimentalSetups(current);
    });
    if (storageError) $('fusion-feedback').textContent = storageError;
    else $('fusion-settings').close();
  } catch (error) { $('fusion-feedback').textContent = error.message; }
};

const profileForm = $('profile-form');
for (const [id, value] of Object.entries(OPERATING_PROFILES)) profileForm.elements.preset.add(new Option(value.name, id));
for (const [id, value] of Object.entries(PROFILES)) profileForm.elements.risk.add(new Option(value.name, id));
function loadOperatingProfile() {
  const fields = profileForm.elements, id = fields.preset.value;
  const value = operatingProfile(id, state.operatingProfiles?.[id]);
  fields.timeframes.value = value.timeframes;
  fields.risk.value = value.risk;
  $('profile-summary').textContent = 'L’applicazione usa le impostazioni selezionate sui cicli futuri. ' +
    'I parametri di dimensionamento delle posizioni aperte sono conservati.';
}
profileForm.elements.preset.onchange = loadOperatingProfile;
$('profile-button').onclick = () => {
  profileForm.elements.preset.value = state.operatingProfile ?? 'custom';
  loadOperatingProfile();
  if (!state.operatingProfile) {
    profileForm.elements.timeframes.value = state.multiProfile ?? 'intraday';
    profileForm.elements.risk.value = state.paperCapital?.settings.profile ?? 'moderate';
  }
  $('profile-settings').showModal();
};
$('profile-close').onclick = () => $('profile-settings').close();
profileForm.onsubmit = async event => {
  event.preventDefault();
  const { preset, timeframes, risk } = profileForm.elements;
  const value = operatingProfile(preset.value, { timeframes: timeframes.value, risk: risk.value });
  await change(current => applyOperatingProfile(current, value.id, value, Date.now()));
  if (storageError) $('profile-summary').textContent = storageError;
  else $('profile-settings').close();
  void refresh();
};

$('badge').onclick = () => { expanded = !expanded; render(); };
const panels = ['intelligence', 'multi-timeframe', 'diagnostics', 'decision-diagnostics', 'price-study'];
for (const name of panels) $(name).addEventListener('toggle', () => {
  if ($(name).open) {
    for (const other of panels) if (other !== name) $(other).open = false;
    if (name === 'price-study') $('opening-settings').elements.dailyLimit.value = openingSettings(state.openingSettings).dailyLimit;
    if (name === 'multi-timeframe') {
      showRoleInputs();
      const config = (state.apiBudget ?? createBudget()).config;
      for (const [key, value] of Object.entries(config)) $('mtf-budget').elements[key].value = value;
    }
  }
  render();
});
function changeView(next) {
  const mode = ['backtest', 'replay'].includes(next) ? next : 'live';
  if (mode === appMode && next === liveTab) return;
  const previous = appMode;
  appMode = mode;
  liveTab = next;
  if (mode !== previous) {
    budgetedAdapter.setLivePaused(mode === 'backtest');
    if (mode === 'backtest') { credentialVersion++; feed.invalidate(); pending.clear(); }
  }
  $('live-workspace').hidden = next !== 'chart';
  for (const route of mobileRoutes) {
    const section = $('view-' + route);
    if (section) section.hidden = next !== route;
  }
  $('sim-screen-title').textContent = mode === 'replay' ? 'Replay' : 'Strategy Lab';
  if (previous !== mode || $('simulation').hidden === (mode !== 'live')) simulator.select(mode, { preserveBacktest: true });
  if (mode === 'live') livePanels.load(state, next === 'notifications' ? 'signals' : next);
  if (next === 'home' || next === 'macro') void refreshMacro();
  if (next === 'home') void demoPanel.sync();
  if (next === 'connection') { $('broker-panel').open = true; void brokerPanel.refresh(); }
  if (next === 'analysis') $('intelligence').open = true;
  if (next === 'macro') $('macro-center').open = true;
  if (next === 'research') $('research-center').open = true;
  if (next === 'diagnostics') $('diagnostics').open = true;
  if (next === 'decisions') $('decision-diagnostics').open = true;
  if (next === 'execution') $('execution-settings').open = true;
  if (next === 'notifications') $('alerts-form').closest('details').open = true;
  if (previous !== mode) {
    if (mode === 'live') viewSince = instrumentSince = resumeAt = Date.now();
    void refresh();
  } else if (next === 'scanner') void refresh();
  render();
  if (next !== 'signals') noticePosition = undefined;
  if (next === 'chart') void refreshChart();
  if (next === 'terminal') terminalPanel.load(state);
  if (next === 'monitor') void refreshPortfolio();
  else if (portfolioTask) { portfolioTask.abort(); portfolioAttempt = 0; }
}

$('diagnostics-slot').append($('feed'), $('diagnostics'));
$('decision-slot').append($('decision-diagnostics'));
$('execution-slot').append($('execution-settings'));
document.body.append($('ledger'), $('risk-settings'));
$('broker-refresh').onclick = async event => {
  const button = event.currentTarget;
  button.disabled = true;
  button.textContent = 'Verifica in corso…';
  try { await brokerPanel.refresh(); }
  finally { button.textContent = 'Verifica connessione'; button.disabled = false; }
};
for (const option of $('decision-mode').options) {
  const button = node('button', option.textContent);
  button.type = 'button';
  button.dataset.strategy = option.value;
  if (option.value === 'institutional-fusion') button.id = 'strategy-fusion';
  button.onclick = () => {
    $('decision-mode').value = option.value;
    $('decision-mode').dispatchEvent(new Event('change'));
  };
  $('catalog-strategies').append(button);
}
document.documentElement.classList.toggle('android-shell', androidShell);
const mobileMoney = value => Number.isFinite(value) ? eur.format(value) : '—';
$('connection-open-app').onclick = async () => {
  try { await androidAction('openCtrader'); }
  catch (error) { $('connection-session').textContent = error.message; }
};
const mobile = createOperationalMobile({ page: document, format, money: mobileMoney, date,
  getMarket: () => ({ source: marketSource, symbol: id, rows: instruments.filter(item =>
    marketSource !== 'ctrader' ? !item.brokerOnly : sourceReady() && Boolean(brokerStatus.symbols?.[item.id]))
    .map(item => ({ ...item, brokerName: marketSource === 'ctrader' ? brokerStatus.symbols?.[item.id]?.brokerName : null })) }),
  currentSignal: mark => {
    const archive = state.multiTimeframe?.[mark.instrument], now = Date.now();
    const current = sourceReady() && platform.online() && archive?.series?.[mark.frame]?.intelligence?.history.length ?
      dataStatus(archive, mark.frame, Math.max(now, archive.asOf)) : null;
    const position = state.positions[mark.instrument]?.id === mark.positionId ? state.positions[mark.instrument] :
      state.operations.findLast(row => row.id === mark.positionId);
    return manualSignal(mark, position, current?.status === 'ready' && !current.stale ? liveQuotes()[mark.instrument] : null, now).status;
  },
  switchInstrument: symbol => { select(symbol, frame); shell.navigate('chart'); },
  copy: async value => {
    try {
      if (androidShell) await androidAction('copyTrade', value);
      else await navigator.clipboard.writeText(value);
      $('signal-copy-status').textContent = 'Copiato negli appunti.';
    } catch (error) { $('signal-copy-status').textContent = error.message; }
  },
  openBroker: async () => {
    if (!androidShell) { $('signal-copy-status').textContent = 'Apri cTrader sul dispositivo e copia i livelli dalla scheda.'; return; }
    try { await androidAction('openCtrader'); }
    catch (error) { $('signal-copy-status').textContent = error.message; }
  }
});
$('guide-watchlist').onclick = async () => {
  const values = ['XAU/USD', 'USA500', 'US100', 'US30', 'GER40'].filter(symbol =>
    marketSource === 'ctrader' ? sourceReady() && Boolean(brokerStatus.symbols?.[symbol]) : supported(symbol));
  if (!values.length) { $('guide-watchlist-status').textContent = 'Collega il conto prima di importare i mercati disponibili.'; return; }
  await change(current => {
    const scanner = current.scanner ?? {};
    current.scanner = { ...scanner, watch: [...new Set([...(scanner.watch ?? []), ...values])] };
  });
  $('guide-watchlist-status').textContent = storageError || 'Aggiunti · ' + values.join(', ');
  void refresh();
};
$('monitor-start').onclick = async () => {
  await change(current => { (current.monitoring ??= {}).paused = false; });
  void refresh();
};
$('monitor-stop').onclick = () => change(current => { (current.monitoring ??= {}).paused = true; });
$('android-notification-settings').hidden=!androidShell;
$('android-notification-settings').onclick=async()=>{
  try{ await androidAction('notificationSettings'); }
  catch(error){ $('test-notification-status').textContent=error.message; }
};
$('test-notification').onclick = async () => {
  const button = $('test-notification');
  button.disabled = true;
  try {
    if (!localAlerts.available() && await localAlerts.requestPermission() !== 'granted') throw Error('Permesso notifiche non concesso.');
    await localAlerts.send({ id: 'test|' + Date.now(), type: 'test', at: Date.now() });
    $('test-notification-status').textContent = 'Notifica di prova inviata.';
  } catch (error) { $('test-notification-status').textContent = error.message; }
  finally { button.disabled = false; }
};
$('strategy-auto').onclick = () => {
  $('decision-mode').value = ADAPTIVE_SELECTOR;
  $('decision-mode').dispatchEvent(new Event('change'));
};
$('lot-form').onsubmit = event => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.currentTarget));
  const reference = Number(data.reference), stop = Number(data.stop), target = Number(data.target);
  const direction = Math.sign(reference - stop);
  const result = $('lot-result');
  if (!direction || (target - reference) * direction <= 0) {
    result.textContent = 'Stop e target devono trovarsi sui lati opposti del prezzo di entrata.';
    return;
  }
  const ticket = tradeTicket({ instrument: id, paper: state.paperCapital,
    setup: { score: 0, reference, direction, observedAt: Date.now(), risk: { stop, target } } });
  result.textContent = ticket.lots != null ? id + ' · Lotto ' + ticket.lots + ' · rischio ' + mobileMoney(ticket.risk) +
    ' · netto teorico ' + mobileMoney(ticket.projected) + ' · R/R ' + (ticket.ratio?.toFixed(2) ?? '—') :
    ticket.issue ?? 'Volume non calcolabile con le specifiche disponibili.';
};
async function observeTerminalQuotes() {
  if (quoteDispatch || !store || !platform.visible() || !platform.online() || inBacktest()) return;
  const quotes = liveQuotes(), now = Date.now(), chosenStore = store, chosenUser = brokerAccount, generation = credentialVersion;
  const items = Object.values(state.positions).filter(position => position.setup?.executionMode === 'quote' &&
    (executionTime(quotes[position.instrument]) > (position.lastQuoteAt ?? position.signalAt) ||
      position.status === 'pending' && (now >= position.setup.expiresAt || !state.terminal?.active || paperHalted(state))));
  if (!items.length) return;
  quoteDispatch = change(current => {
    if (chosenStore !== store || generation !== credentialVersion || chosenUser !== brokerAccount || !sourceReady() ||
        marketSource !== 'ctrader' || !platform.visible()) return;
    const reliable = trade => reliableMark(current, trade, now);
    let changed = false;
    for (const item of items) {
      if (current.positions[item.instrument]?.id !== item.id) continue;
      const instrument = marketInstrument(item.instrument) ?? currentInstrument(item.instrument);
      const archive = current.multiTimeframe?.[item.instrument];
      const ready = Boolean(marketInstrument(item.instrument) && archive &&
        Object.keys(item.setup.custom?.requirements ?? item.setup.catalogue?.requirements ?? {}).every(interval =>
          archive.series[interval]?.brokerCalendarStamp === calendarStamp(instrument) &&
          dataStatus(archive, interval, Math.max(now, archive.asOf)).status === 'ready'));
      changed = processTerminalQuote(current, instrument, quotes[item.instrument], brokerStatus.fx?.[instrument.quoteCurrency], now,
        { ready, reliable }) || changed;
    }
    if (changed) {
      queueStopOut(current, now, reliable);
      dailyAlerts(current, now);
      sampleJournal(current, now, reliable);
    }
  });
  try { await quoteDispatch; emitLocalAlerts(); }
  finally { quoteDispatch = null; }
}

const terminalPanel = createTerminalPanel({
  page: document, market: () => ({ connected: sourceReady(), source: marketSource, supported, selected: id }),
  allowPaper: () => marketSource === 'ctrader' && sourceReady(),
  async apply(mutation) {
    if (!store) throw new Error('Archivio locale non disponibile');
    let failure;
    await change(current => { try { mutation(current); } catch (error) { failure = error; throw error; } });
    if (failure || storageError) throw failure ?? new Error(storageError);
  },
  begin: () => void refresh(),
  refreshQuote: () => void observeTerminalQuotes(),
  reliable: (trade, now) => reliableMark(state, trade, now), catalogue: assistantCatalogue,
  openChart: (symbol, interval) => { select(symbol, interval); shell.navigate('chart'); }, date
});
const demoMarket=$('demo-market'), demoStrategy=$('demo-strategy');
for(const option of $('decision-mode').options) demoStrategy.add(new Option(option.textContent,option.value));
demoStrategy.onchange=()=>{
  $('decision-mode').value=demoStrategy.value;
  $('decision-mode').dispatchEvent(new Event('change'));
};
const demoBindings = root => root.terminal?.assignments ?? [];
function demoCanUse(symbol) {
  return marketSource==='ctrader' && sourceReady() && Boolean(marketInstrument(symbol));
}
async function configureDemo(mutation) {
  if(!store) throw Error('Archivio locale non disponibile');
  let error;
  await change(current=>{ try{mutation(current);}catch(failure){error=failure;throw failure;} });
  if(error || storageError) throw error ?? Error(storageError);
}
function defaultDemoAssignment(current,{ add=false }={}) {
  if (!add && demoBindings(current).some(row=>demoCanUse(row.instrument))) return;
  const symbol=demoMarket.value || id;
  if (!demoCanUse(symbol)) throw Error('Seleziona un mercato realmente disponibile sul conto demo.');
  const interval=$('demo-frame').value || 'M5';
  assignStrategy(current,{ key:BUILT_IN,instrument:symbol,frame:interval==='auto'?'M5':interval },Date.now());
}
$('demo-add-market').onclick=async()=>{
  try {
    await configureDemo(current=>defaultDemoAssignment(current,{add:true}));
    $('demo-notice').textContent='Mercato assegnato alla strategia di catalogo.';
  } catch(error) { $('demo-notice').textContent=error.message; }
};
let marketOptions='';
const demoPanel=createDemoPanel({
  page:document, get(){
    const available=instruments.filter(item=>demoCanUse(item.id));
    const key=available.map(item=>item.id).join('|');
    if(key!==marketOptions) {
      const current=demoMarket.value || id;
      demoMarket.replaceChildren(...available.map(item=>new Option(item.id,item.id)));
      if(available.some(item=>item.id===current)) demoMarket.value=current;
      marketOptions=key;
    }
    demoStrategy.value=state.decisionMode ?? 'baseline';
    const bindings=demoBindings(state).filter(row=>demoCanUse(row.instrument));
    const plan=bindings.map(row=>{
      const compiled=row.key===BUILT_IN?assistantCatalogue(state,row):lookup(state,row.key);
      return row.instrument+' '+(compiled?.definition.frame ?? '')+' · '+(compiled?.name ?? compiled?.definition.name ?? 'Osservazione');
    }).join(' / ');
    return {account:brokerAccount,ready:marketSource==='ctrader' && sourceReady(), summary:brokerStatus.account,
      demoSymbols:available.map(item=>item.id),
      visible:platform.visible() && platform.online() && !inBacktest(), plan,
      assistant:state.config.enabled && !state.monitoring?.paused && modeOf(state)==='signals' ? state.demoAssistant : null,
      signals:state.signals,exits:Object.values(state.demoPositions??{}).map(row=>row.exit).filter(Boolean)};
  },
  async choose(mode,risk) {
    if(marketSource!=='ctrader' || !sourceReady()) throw Error('Collega cTrader demo.');
    const generation=credentialVersion, at=Date.now();
    await configureDemo(current=>{
      if(generation!==credentialVersion) throw Error('Fonte o conto cambiati.');
      defaultDemoAssignment(current);
      if(!demoBindings(current).some(row=>demoCanUse(row.instrument) &&
          (row.key===BUILT_IN ? assistantCatalogue(current,row) : lookup(current,row.key)))) {
        throw Error('Seleziona almeno una strategia operativa per i mercati assegnati.');
      }
      if(mode==='prepare') return;
      current.terminal.active=true;
      current.terminal.activatedAt=at;
      (current.monitoring ??= {}).paused=false;
      updateExecution(current,{mode:'signals',halted:paperHalted(current)},at);
      configure(current,{enabled:true},at);
      current.demoAssistant={mode,risk,at};
    });
    if(mode!=='prepare') void refresh();
  },
  async stop() { await configureDemo(current=>{
    current.demoAssistant=null;
    if(current.terminal) current.terminal.active=false;
    configure(current,{enabled:false},Date.now());
  }); },
  async record(event,trade) {
    const generation=credentialVersion;
    await configureDemo(current=>{
      if(generation!==credentialVersion) return;
      if(trade && trade.account===brokerAccount) {
        const {result,signal,account}=trade;
        (current.demoPositions ??= {})[result.positionId] ??= { id:result.positionId, account,
          openedAt:result.openedAt ?? result.sentAt, symbol:signal.instrument, side:signal.type, frame:signal.frame,
          custom:signal.demo.custom,catalogue:signal.demo.catalogue,policy:signal.demo.policy,
          direction:signal.type==='BUY'?1:-1, risk:signal.demo.policy?.risk, atr:signal.demo.policy?.atr,
          stop:result.stop,target:result.target,entry:{price:result.entry,at:result.openedAt ?? result.sentAt} };
      }
      recordAlert(current,{...event,types:[event.type]});
    });
    emitLocalAlerts();
  }
});
setInterval(()=>{
  if(!store || marketSource!=='ctrader' || !sourceReady() || !platform.visible() || inBacktest()) return;
  if(liveTab==='home' || liveTab==='monitor' || state.demoAssistant) void demoPanel.sync().then(()=>demoPanel.tick());
},6000);

let portfolioAccount, portfolioTask, portfolioAttempt = 0;
async function refreshPortfolio() {
  const panel = $('broker-portfolio');
  const account = sourceReady() && marketSource === 'ctrader' ? brokerAccount : null;
  if (account !== portfolioAccount) {
    portfolioTask?.abort();
    portfolioTask = null;
    portfolioAccount = account;
    portfolioAttempt = 0;
    panel.replaceChildren();
  }
  if (!account) {
    panel.textContent = 'Collega e seleziona cTrader demo come fonte per consultare le posizioni broker.';
    return;
  }
  if (portfolioTask || !platform.visible() || !platform.online() || inBacktest() ||
      Date.now() - portfolioAttempt < 30_000 || brokerRetryAt() > Date.now()) return;
  const controller = new AbortController();
  portfolioTask = controller;
  portfolioAttempt = Date.now();
  if (!panel.children.length) panel.textContent = 'Lettura del portafoglio cTrader…';
  try {
    const data = await brokerApi.portfolio(account, controller.signal);
    if (controller.signal.aborted || account !== brokerAccount || marketSource !== 'ctrader' || !sourceReady()) return;
    const equity = brokerStatus.account?.equity;
    const free = Number.isFinite(equity) && Number.isFinite(data.usedMargin) &&
      brokerStatus.account?.currency === data.currency ? equity - data.usedMargin : null;
    const money = value => Number.isFinite(value) && data.currency ? value.toLocaleString('it-IT') + ' ' + data.currency : '—';
    const duration = row => row.openedAt > 0 ? Math.max(0, Math.floor((data.at - row.openedAt) / MINUTE)) + ' min' : '—';
    const price = value => Number.isFinite(value) ? String(value) : '—';
    const items = [node('h2', brokerStatus.tradingAuthorized ? 'Pepperstone demo · dati broker' : 'cTrader demo · sola lettura'),
      node('p', 'Letto ' + date(data.at) + ' · Margine usato ' + money(data.usedMargin) + ' · Margine residuo derivato ' + money(free))];
    for (const [label, rows] of [['Posizioni aperte', data.positions], ['Ordini pendenti', data.orders], ['Esecuzioni di chiusura · ultimi 7 giorni', data.exits]]) {
      items.push(node('h3', label + (label.startsWith('Esecuzioni') && data.historyTruncated ? ' · storico parziale' : '')));
      if (!rows?.length) items.push(node('p', rows ? 'Nessuna registrazione.' : 'Storico non disponibile.'));
      else for (const row of rows) {
        const element = node('p', [row.symbol, row.side, row.units == null ? null : row.units + ' unità',
          'Ingresso ' + price(row.price), row.closedAt ?
            'Uscita ' + price(row.exit) + ' · ' + date(row.closedAt) + ' · Lordo ' + money(row.gross) + ' · Commissioni ' + money(row.commission) :
            'SL ' + price(row.stop) + ' · TP ' + price(row.target) + ' · P&L ' + money(row.pnl) +
            ' · Margine ' + money(row.margin) + ' · Durata ' + duration(row)].filter(Boolean).join(' · '));
        const associationKey = account + ':' + (row.brokerPositionId ?? row.id);
        const association = state.terminal?.demoLinks?.[associationKey];
        if (association && row.side === association.side && row.symbol === association.symbol &&
            (row.brokerPositionId || label === 'Posizioni aperte')) {
          const linked = node('button', 'Apri segnale associato');
          linked.type = 'button';
          linked.onclick = () => {
            noticePosition = state.signals.find(mark => mark.id === association.signalId)?.positionId;
            shell.navigate('signals');
          };
          element.append(linked);
        } else if (label === 'Posizioni aperte' && row.openedAt && row.side) {
          const candidates = state.signals.slice().reverse().filter(mark => {
            const brokerName = mark.manual?.brokerName ?? brokerStatus.symbols?.[mark.instrument]?.brokerName;
            return mark.type === row.side && brokerName === row.symbol && row.openedAt >= mark.observedAt &&
              row.openedAt <= (mark.manual?.expiresAt ?? mark.observedAt + ENTRY_AGE);
          }).slice(0, 20);
          if (candidates.length) {
            const list = node('select', '');
            list.setAttribute('aria-label', 'Segnale compatibile con posizione ' + row.id);
            for (const mark of candidates) list.add(new Option(strategyLabel(mark.strategyName) + ' · ' + date(mark.observedAt), mark.id));
            const assign = node('button', 'Associa segnale');
            assign.type = 'button';
            assign.onclick = async () => {
              if (brokerAccount !== account || !sourceReady() || Date.now() - data.at > 60_000) {
                assign.textContent = 'Posizione da verificare di nuovo'; return;
              }
              let error;
              await change(current => {
                const mark = current.signals.find(signal => signal.id === list.value);
                try { linkDemoSignal(current, { position:row, account, signalId:list.value, verifiedAt:data.at,
                  brokerName:mark?.manual?.brokerName ?? brokerStatus.symbols?.[mark?.instrument]?.brokerName }); }
                catch (failure) { error = failure; throw failure; }
              });
              assign.textContent = error?.message ?? (storageError || 'Segnale associato');
              if (!error && !storageError) assign.disabled = true;
            };
            element.append(list, assign, node('small', 'Associazione manuale su conto, simbolo, direzione e orario verificati.'));
          }
        }
        items.push(element);
      }
    }
    panel.replaceChildren(...items);
  } catch (error) {
    if (!controller.signal.aborted) panel.textContent = error.status === 404 ?
      'Il gateway in uso non espone ancora il portafoglio demo. È necessaria la versione server compatibile con Trading Brain 4.0.2.' : error.message;
  } finally { if (portfolioTask === controller) portfolioTask = null; }
}
function recordManualStates(root, now) {
  const seen = new Set();
  for (let i = root.signals.length - 1; i >= 0 && seen.size < instruments.length; i--) {
    const mark = root.signals[i];
    if (seen.has(mark.instrument) || !['BUY', 'SELL'].includes(mark.type)) continue;
    seen.add(mark.instrument);
    if (!mark.manual || now - mark.observedAt > ENTRY_AGE + 60_000 || root.monitoring?.paused) continue;
    const position = root.positions[mark.instrument]?.id === mark.positionId ? root.positions[mark.instrument] :
      root.operations.findLast(item => item.id === mark.positionId);
    const archive = root.multiTimeframe?.[mark.instrument];
    const current = archive && dataStatus(archive, mark.frame, Math.max(now, archive.asOf));
    const { status, name, stop, target } = manualSignal(mark, position,
      current?.status === 'ready' && !current.stale ? liveQuotes()[mark.instrument] : null, now);
    if (status === 'invalid' && mark.manual.invalidatedAt == null) mark.manual.invalidatedAt = now;
    if (['available', 'outside', 'expired', 'invalid'].includes(status)) recordAlert(root, {
      id: mark.id + '|manual|' + status, positionId:mark.positionId, types: [status === 'invalid' ? 'invalidated' : status],
      at: now, instrument: mark.instrument, frame: mark.frame, strategy: name, direction: mark.type,
      reference: mark.reference, stop, target, risk: mark.manual.risk, score: mark.score
    });
  }
}
const shell = createMobileShell({ document, browser: globalThis, show: changeView });
globalThis.addEventListener('trading-brain-notice', event => {
  noticePosition = event.detail;
  if (liveTab === 'signals') render();
});

const setTheme = theme => {
  $('theme-choice').value = theme;
  document.documentElement.dataset.theme = theme;
};
const themes = ['dark', 'light', 'system'];
try {
  const savedTheme = localStorage.getItem('trading-brain-theme');
  setTheme(themes.includes(savedTheme) ? savedTheme : 'dark');
} catch { setTheme('dark'); }
$('theme-choice').onchange = event => {
  const theme = event.target.value;
  setTheme(theme);
  try { localStorage.setItem('trading-brain-theme', theme); } catch { }
};
$('system-version').textContent = 'Trading Brain ' + APP_VERSION;
$('system-update-copy').textContent = androidShell ? 'Installa un nuovo APK firmato per aggiornare l’applicazione.' :
  'La versione web verifica gli aggiornamenti quando torni online.';
shell.start();

function showRoleInputs() {
  const profile = state.multiProfile ?? 'intraday';
  const roles = resolveRoles(profile, state.multiRoles?.[profile]);
  for (const [role, input] of Object.entries(roleInputs)) input.value = roles[role] ?? '';
  $('mtf-role-error').textContent = '';
}
$('mtf-profile').onchange = async event => {
  const profile = event.target.value;
  await change(current => { current.multiProfile = profile; clearExperimentalSetups(current); });
  showRoleInputs();
};
$('mtf-roles').onsubmit = async event => {
  event.preventDefault();
  const profile = state.multiProfile ?? 'intraday';
  const overrides = Object.fromEntries([...new FormData(event.currentTarget)].map(([key, value]) => [key, value || null]));
  const message = $('mtf-role-error');
  if (!store) { message.textContent = 'Archivio locale non disponibile'; return; }
  try {
    const roles = resolveRoles(profile, overrides);
    await change(current => { (current.multiRoles ??= {})[profile] = roles; clearExperimentalSetups(current); });
    message.textContent = storageError || 'Ruoli salvati';
  } catch (error) {
    message.textContent = error.message;
  }
};
$('mtf-budget').onsubmit = async event => {
  event.preventDefault();
  const config = Object.fromEntries([...new FormData(event.currentTarget)].map(([key, value]) => [key, Number(value)]));
  const error = $('mtf-budget-error');
  if (!store) { error.textContent = 'Archivio locale non disponibile'; return; }
  try {
    configureBudget(createBudget(), config);
    await change(current => {
      configureBudget(current.apiBudget ??= createBudget(), config);
      for (const monitor of Object.values(current.multiTimeframe ?? {})) {
        for (const entry of Object.values(monitor.series)) if (entry.error?.kind === 'budget') entry.error = null;
      }
    });
    error.textContent = storageError || 'Budget salvato';
  } catch (failure) {
    error.textContent = failure.message;
  }
};

$('decision-mode').onchange = async event => {
  const mode = event.target.value;
  await change(current => {
    current.decisionMode = mode;
    clearExperimentalSetups(current);
    if (mode === 'structure-flow') for (const symbol of new Set([id, ...(current.scanner?.watch ?? [])])) {
      storeStructureObservation(current, symbol, current.multiTimeframe?.[symbol], Date.now());
    }
  });
  if (isPriceStudy(mode)) {
    $('opening-settings').elements.dailyLimit.value = openingSettings(state.openingSettings).dailyLimit;
    $('price-study').open = true;
  }
  void refresh();
};
$('opening-settings').onsubmit = async event => {
  event.preventDefault();
  try {
    const settings = openingSettings({ dailyLimit: Number(event.currentTarget.elements.dailyLimit.value) });
    await change(current => { current.openingSettings = settings; });
    $('opening-feedback').textContent = storageError || 'Limite salvato';
  } catch (error) { $('opening-feedback').textContent = error.message; }
};
for (const strategy of strategies) {
  const label = node('label', '');
  label.className = 'strategy-option';
  const input = node('input', '');
  input.type = 'checkbox';
  input.name = 'strategy';
  input.value = strategy.id;
  label.append(input, strategyLabel(strategy.id, strategy.name));
  $('strategy-options').append(label);
}
$('risk-button').onclick = () => {
  const form = $('risk-form');
  for (const [name, value] of Object.entries(effectiveRisk(state))) form.elements[name].value = value;
  for (const input of form.querySelectorAll('[name=strategy]')) {
    input.checked = state.enabledStrategies?.includes(input.value) ?? true;
  }
  $('risk-error').textContent = '';
  $('risk-settings').showModal();
};
$('risk-close').onclick = () => $('risk-settings').close();
$('risk-form').onsubmit = async event => {
  event.preventDefault();
  const values = new FormData(event.currentTarget);
  try {
    const risk = riskSettings(Object.fromEntries(Object.keys(riskSettings()).map(name => [name, Number(values.get(name))])));
    await change(current => {
      current.experimentalRisk = risk;
      current.enabledStrategies = values.getAll('strategy');
      clearExperimentalSetups(current);
    });
    if (storageError) $('risk-error').textContent = storageError;
    else $('risk-settings').close();
  } catch (error) {
    $('risk-error').textContent = error.message;
  }
};

function suspendMonitoring() {
  lastPause ??= Date.now();
  render();
}
function resumeMonitoring() {
  viewSince = instrumentSince = resumeAt = Date.now();
  if (brokerStatus.configured || marketSource === 'ctrader') void brokerPanel.refresh();
  void refreshChart();
  void refresh();
}
platform.lifecycle({ pause: suspendMonitoring, resume: resumeMonitoring, offline() {
  suspendMonitoring();
  if (sourceReady()) void change(current => {
    const now = Date.now();
    for (const symbol of new Set([id, ...(current.scanner?.watch ?? []), ...Object.keys(current.positions)])) {
      feedAlert(current, symbol, current.positions[symbol]?.frame ?? (isExperimental(current) ? triggerFor(current) : frame),
        'unavailable', 'Connessione del dispositivo assente', now);
    }
  });
} });
try {
  twelveStore = store = await platform.openState();
  state = await store.read();
  const previousSessionError = entry => entry.error?.message === 'Candela fuori dalla sessione supportata';
  const cachedSeries = current => Object.values(current.multiTimeframe ?? {}).flatMap(item => Object.values(item.series));
  if (cachedSeries(state).some(previousSessionError)) {
    state = await store.update(current => {
      for (const entry of cachedSeries(current).filter(previousSessionError)) entry.error = null;
    });
  }
  if (instrumentFor(state.view?.instrument) && supported(state.view.instrument) && frames[state.view.frame]) {
    id = state.view.instrument;
    frame = state.view.frame;
  }
  if (marketSource === 'twelve' && state.series[selected()] && !state.marketIntelligence?.[selected()]) {
    state = await store.update(current => intelligenceSeries(current, instrumentFor(id), frame));
  }
  if (marketSource === 'twelve' && !state.multiTimeframe?.[id] && frameList.some(frame => state.series[seriesKey(id, frame)])) {
    state = await store.update(current => multiDataFor(current, instrumentFor(id), Date.now()));
  }
  viewSince = instrumentSince = Date.now();
  if (savedMarket.source === 'ctrader') {
    brokerPanel.setSource('ctrader');
    try { await activateMarket('ctrader', { restore: true }); }
    catch {
      store = null;
      state = initialState();
      sourceError = 'Archivio cTrader non disponibile su questo dispositivo';
    }
    void brokerPanel.refresh();
  }
  if (savedMarket.source !== 'ctrader') void brokerPanel.refresh();
  if (returnedFromBroker) shell.navigate('connection');
  setInterval(refresh, 180_000);
  setInterval(() => {
    if (platform.visible() && appMode === 'live' && !inBacktest() && !running && state.terminal?.active &&
        !state.monitoring?.paused && state.terminal.assignments?.length) void refresh();
  }, 24_000);
  void refresh();
} catch {
  store = null;
  storageError = 'Archivio locale non disponibile: segnali sospesi';
}
render();

function drawPaperCapital() {
  const account = state.paperCapital;
  const status = $('paper-status'), days = $('paper-days');
  if (!account) {
    status.textContent = 'Dimensionamento avanzato da configurare.';
    days.replaceChildren(node('li', 'Nessun giorno registrato'));
    return;
  }
  const { book, settings } = account;
  const snapshot = capitalStatus(book, settings.brokers[id], undefined, undefined, settings.marginLimitPercent);
  const current = book.days[dayKey(Date.now())];
  const restricted = account.enabled && dailyBlock(current, settings.daily);
  status.textContent = (account.enabled ? 'Dimensionamento attivo' : 'Dimensionamento sospeso') +
    ' · saldo ' + eur.format(snapshot.balance) + ' · equity ' + eur.format(snapshot.equity) +
    ' · margine usato ' + eur.format(snapshot.used) + ' · disponibile ' + eur.format(snapshot.free) +
    (current ? ' · netto oggi ' + eur.format(current.net) : '') + (restricted ? ' · ' + restricted : '');
  const daily = dailySummary(book, settings.daily);
  days.replaceChildren(...daily.days.slice(-31).reverse().map(day => node('li',
    day.day + ' · ' + eur.format(day.net) + ' · ' + day.entries + ' ingressi / ' + day.exits + ' uscite' +
    (day.targetHit ? ' · obiettivo raggiunto' : '') + (day.lossHit ? ' · limite di perdita raggiunto' : ''))));
  if (!days.children.length) days.append(node('li', 'Nessun giorno registrato'));
}

for (const [mode, label] of Object.entries({ ...MANAGEMENT, ...RESEARCH_MANAGEMENT })) {
  $('paper-optimization-management').add(new Option(label, mode));
}

$('paper-capital-button').onclick = () => {
  const account = state.paperCapital;
  $('paper-instrument').textContent = id;
  $('paper-error').textContent = '';
  $('paper-enabled').checked = Boolean(account?.enabled);
  $('paper-momentum-partials').checked = Boolean(state.momentumPartials);
  $('paper-optimization-management').value = state.paperManagement ?? 'original';
  const preferred = state.operatingProfiles?.[state.operatingProfile]?.risk;
  paperFields.load(account?.settings ?? capitalSettings({ profile: preferred }), id, Boolean(account?.book.trades.length || Object.keys(account?.book.open ?? {}).length));
  $('paper-use-broker').hidden = marketSource !== 'ctrader';
  drawPaperCapital();
  $('paper-capital').showModal();
  if (marketSource === 'ctrader' && !account?.settings.brokers[id]) void $('paper-use-broker').onclick();
};
$('paper-use-broker').onclick = async () => {
  const button = $('paper-use-broker'), account = brokerAccount, instrument = id;
  button.disabled = true;
  try {
    if (!sourceReady() || marketSource !== 'ctrader') throw new Error('Collega e seleziona un conto demo');
    const spec = await brokerApi.specification(instrument);
    if (marketSource !== 'ctrader' || brokerStatus.selected !== account || id !== instrument) throw new Error('Fonte o strumento cambiato');
    if (!$('paper-capital').open) return;
    const loaded = paperFields.applyBroker(spec, liveQuotes()[instrument], brokerStatus.fx?.[spec.quoteCurrency]);
    $('paper-error').textContent = [...loaded.notes, ...loaded.missing].join(' ');
  } catch (error) { $('paper-error').textContent = error.message; }
  finally { button.disabled = false; }
};
$('paper-close').onclick = () => $('paper-capital').close();
$('paper-form').onsubmit = async event => {
  event.preventDefault();
  const enabled = $('paper-enabled').checked;
  const instrument = id;
  try {
    if (!store) throw new Error('Archivio locale non disponibile');
    const proposed = enabled ? paperFields.read(instrument) : null;
    await change(current => {
      configurePaperCapital(current, enabled, proposed && {
        ...proposed, brokers: { ...current.paperCapital?.settings.brokers, ...proposed.brokers }
      });
      const partials = $('paper-momentum-partials').checked;
      if (Boolean(current.momentumPartials) !== partials) clearExperimentalSetups(current);
      current.momentumPartials = partials;
      const management = $('paper-optimization-management').value;
      if (management !== (current.paperManagement ?? 'original')) clearExperimentalSetups(current);
      current.paperManagement = management;
    });
    if (storageError) $('paper-error').textContent = storageError;
    else $('paper-capital').close();
  } catch (error) { $('paper-error').textContent = error.message; }
};

const updateButton = $('app-update');
const updateRegistration = platform.registerUpdates(() => {
  updateButton.dataset.ready = 'true';
  updateButton.title = 'Nuova versione disponibile';
  $('app-update-status').textContent = 'Aggiornamento disponibile';
}).catch(() => {
  $('app-update-status').textContent = 'Cache locale PWA non disponibile';
  return null;
});
updateButton.hidden = androidShell || !('serviceWorker' in navigator) || !globalThis.isSecureContext;
updateButton.onclick = async () => {
  if (simulator.busy()) {
    $('app-update-status').textContent = 'Aggiornamento disponibile al termine del test.';
    return;
  }
  updateButton.disabled = true;
  $('app-update-status').textContent = 'Verifica aggiornamento…';
  let reloading = false;
  try {
    const registration = await updateRegistration;
    if (!registration) throw new Error('Aggiornamento non disponibile su questo dispositivo');
    reloading = await platform.applyUpdate(registration);
    if (!reloading) $('app-update-status').textContent = 'Applicazione già aggiornata';
  } catch {
    $('app-update-status').textContent = 'Aggiornamento non completato. Riprova quando sei online.';
  } finally { if (!reloading) updateButton.disabled = false; }
};
