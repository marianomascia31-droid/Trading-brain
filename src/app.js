import { frames, instrumentFor, instruments, seriesKey } from './market.js';
import { createFeed, createTwelveDataAdapter } from './feed.js';
import { configure, initialState, processBatch } from './engine.js';
import { baseline, strongest } from './strategy.js';
import { openStore } from './storage.js';
import { createChart, chartBars } from './chart.js';
import { marketContext, updateMarketIntelligence } from './intelligence/context.js';
import { intelligenceSeries } from './intelligence/integration.js';
import { createIntelligencePanel } from './intelligence/panel.js';
import { dataStatus, FRAME_ORDER, ingestNative, recordFeedFailure, refreshDue, requestAnchor, warmupRequest } from './multi-timeframe/data.js';
import { multiTimeframeContext, resolveRoles } from './multi-timeframe/analysis.js';
import { multiDataFor } from './multi-timeframe/integration.js';
import { budgetStatus, configureBudget, createBudget, createBudgetedAdapter } from './multi-timeframe/budget.js';
import { createRoleInputs, renderMultiPanel } from './multi-timeframe/panel.js';
import { renderDiagnostics } from './diagnostics.js';
import { evaluateDecision } from './strategies/decision.js';
import { strategies } from './strategies/registry.js';
import { riskSettings } from './strategies/risk.js';
import { expectedTrigger, renderDecisionDiagnostics } from './decision-diagnostics.js';
import { createSimulationPanel } from './simulation/panel.js';
import { createCapitalFields } from './capital/panel.js';
import { configurePaperCapital, observePaperDay, paperCapitalHooks } from './capital/paper.js';
import { capitalStatus } from './capital/engine.js';
import { dailyBlock, dailySummary, dayKey } from './capital/daily.js';

const $ = id => document.getElementById(id);
const isolatedPreview = document.querySelector('meta[name=trading-brain-storage]')?.content === 'preview';
const keyStorage = isolatedPreview ? 'td_key_preview' : 'td_key';
const chart = createChart($('cv'), $('wrap'));
const intelligence = createIntelligencePanel($('intelligence'), render);
const failures = new Map(), pending = new Set();
const frameList = Object.keys(frames);
const roleInputs = createRoleInputs($('mtf-role-fields'));
const date = time => time == null ? '—' : new Date(time).toLocaleString('it-IT');
const reason = {
  STOP: 'Stop loss', STOP_GAP: 'Stop con gap al prezzo di apertura',
  STOP_AMBIGUO: 'Stop prioritario: entrambi i livelli toccati',
  TARGET: 'Take profit', TARGET_GAP: 'Gap favorevole: fill al target',
  SCORE_OPPOSTO: 'Score opposto: fill all’apertura successiva',
  INVALIDAZIONE_STRUTTURALE: 'Invalidazione strutturale',
  CAMBIO_SCENARIO: 'Cambio di scenario confermato'
};
let state = initialState(), store, id = instruments[0].id, frame = 'M15';
let key = '', storageError = '', viewSince = Date.now(), instrumentSince = viewSince, expanded = false, drawing = '';
let running = false, rerun = false, credentialVersion = 0;
try { key = localStorage.getItem(keyStorage) ?? ''; } catch {}
const budgetedAdapter = createBudgetedAdapter(createTwelveDataAdapter(() => key), () => store);
const feed = createFeed(budgetedAdapter);
const paperFields = createCapitalFields($('paper-fields'));
const eur = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
const simulator = createSimulationPanel($('simulation'), { adapter: budgetedAdapter, hasKey: () => Boolean(key && store) });
let appMode = 'live';
const selected = () => seriesKey(id, frame);
const isExperimental = root => root.decisionMode === 'experimental';
const effectiveRisk = root => riskSettings({ minimumScore: root.config.threshold, ...(root.experimentalRisk ?? {}) });
const profileFor = root => ({ profile: root.multiProfile ?? 'intraday', roles: root.multiRoles?.[root.multiProfile ?? 'intraday'] });
const triggerFor = root => {
  const { profile, roles } = profileFor(root);
  const resolved = resolveRoles(profile, roles);
  return resolved.trigger ?? resolved.setup;
};
function clearExperimentalSetups(root) {
  root.decisionSince = Date.now();
  root.decisions = {};
}

function node(tag, value) {
  const element = document.createElement(tag);
  element.textContent = value;
  return element;
}
function format(instrument, value) {
  return value == null ? '—' : value.toFixed(instrumentFor(instrument).digits);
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
    if (mark.strategyName) item.append(node('div', mark.strategyName + ' · ' + mark.reason));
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

function render() {
  if (appMode !== 'live') return;
  const instrument = instrumentFor(id), series = state.series[selected()], position = state.positions[id];
  const formatPrice = value => format(id, value);
  const history = series?.history ?? [];
  const provisional = series?.provisional;
  const display = state.multiTimeframe?.[id]?.series[frame];
  const bars = chartBars(history, provisional, display?.display, display?.lastResponse?.requestedAt);
  const last = bars.at(-1), previous = bars.at(-2);
  const marks = state.signals.filter(item => item.instrument === id);
  $('name').textContent = instrument.name;
  $('sub').textContent = instrument.label + ' · ' + frame;
  $('last').textContent = last ? formatPrice(last.c) : '—';
  const change = previous ? (last.c / previous.c - 1) * 100 : null;
  $('chg').textContent = change === null ? '' : (change >= 0 ? '+' : '') + change.toFixed(2) + '%';
  $('chg').className = change >= 0 ? 'up' : 'dn';
  $('onb').textContent = state.config.enabled ? 'ON' : 'OFF';
  $('onb').classList.toggle('on', state.config.enabled);
  $('onb').setAttribute('aria-pressed', String(state.config.enabled));
  $('onb').disabled = !store;
  $('decision-mode').disabled = !store;
  $('decision-mode').value = isExperimental(state) ? 'experimental' : 'baseline';
  $('risk-button').hidden = !isExperimental(state);
  $('tools').querySelector('[data-t="thr"]').textContent = isExperimental(state) ?
    'Soglia exp. ' + effectiveRisk(state).minimumScore : 'Soglia ' + state.config.threshold;
  $('tools').querySelector('[data-t="thr"]').disabled = !store;
  for (const button of $('dd').children) button.classList.toggle('on', button.dataset.id === id);
  for (const button of $('tfs').children) button.classList.toggle('on', button.dataset.frame === frame);

  const info = series?.info;
  const status = storageError || (!store ? 'Apertura archivio locale…' : !key ? 'Inserisci la chiave Twelve Data' :
    !navigator.onLine ? 'Offline · dati salvati' : document.hidden ? 'Pagina sospesa' : failures.get(selected()) ?? (pending.has(selected()) ? 'Aggiornamento…' :
      info?.message ?? 'In attesa del feed'));
  $('feed').textContent = status + ' · ultimo dato ricevuto ' + date(info?.updatedAt) +
    ' · ultima chiusura ' + date(info?.lastConfirmed) + (last?.displayOnly ? ' · prezzo solo grafico' : last?.provisional ? ' · prezzo provvisorio' : '');

  const badge = $('badge');
  badge.setAttribute('aria-expanded', String(expanded));
  const experimental = isExperimental(state), activeSeries = state.multiTimeframe?.[id];
  const result = experimental ? null : baseline.evaluate(history);
  const best = result && strongest(result);
  const side = direction => direction > 0 ? 'BUY' : 'SELL';
  const mark = position && marks.find(item => item.id === position.id + ':' + side(position.direction));
  const decision = experimental ? state.decisions?.[id] : null;
  const triggerInfo = experimental && activeSeries ? dataStatus(activeSeries, triggerFor(state),
    Math.max(Date.now(), activeSeries.asOf)) : null;
  const evaluationTime = activeSeries && Math.max(Date.now(), activeSeries.asOf);
  const roles = experimental && activeSeries ? resolveRoles(profileFor(state).profile, profileFor(state).roles) : {};
  const missingRoles = Object.values(roles).filter(role => role && dataStatus(activeSeries, role, evaluationTime).status !== 'ready');
  const usableDecision = triggerInfo?.status === 'ready' && !missingRoles.length && navigator.onLine && key &&
    decision?.candleCloseAt === triggerInfo.lastCloseAt ? decision : null;
  const decisionLabel = { noTrade: 'NO TRADE', forming: 'Setup in formazione', confirmed: 'Setup confermato', invalidated: 'Setup invalidato' };
  const title = position ? side(position.direction) + ' · ' + position.frame +
    (position.entry ? ' · posizione virtuale' : ' · ingresso teorico in attesa') :
    experimental ? decisionLabel[usableDecision?.state] ?? 'NO TRADE' :
      state.config.enabled ? 'Nessuna posizione' : 'Ingressi sospesi';
  badge.replaceChildren(node('b', title));
  if (position?.capitalStatus === 'denied') badge.append(node('span', 'Solo segnale tecnico · ' + position.capitalReason));
  if (position?.capitalPlan) badge.append(node('span', 'Paper · ' + position.capitalPlan.lots +
    ' lotti · esecuzione ' + formatPrice(position.capitalPlan.entryPrice) + ' · margine ' + eur.format(position.capitalPlan.margin)));
  if (position?.entry) {
    badge.append(node('span', 'Entrata ' + formatPrice(position.entry.price) + ' · SL ' +
      formatPrice(position.stop) + ' · TP ' + formatPrice(position.target)));
  }
  const score = mark ?? usableDecision?.setup ?? best;
  if (score?.score != null) badge.append(node('span', side(score.direction) + ' · score tecnico ' + score.score + '/100' +
    (!mark && !experimental && (!info?.healthy || !key || failures.has(selected()) || !navigator.onLine) ? ' · ultimo dato valido' : '')));
  if (experimental || position?.setup) {
    const setup = position?.setup ?? usableDecision?.setup;
    if (setup) badge.append(node('span', setup.name + ' · riferimento ' + formatPrice(setup.reference)));
    const risk = position?.risk ?? setup?.risk;
    if (risk) badge.append(node('span', 'SL ' + formatPrice(position?.stop ?? risk.stop) + ' · TP ' +
      formatPrice(risk.target) + ' · R/R ' + (position?.executionRR ?? risk.rr).toFixed(2)));
    if (!position || expanded) badge.append(node('span', position ?
      position.exitIntent ? reason[position.exitIntent.reason] ?? reason.SCORE_OPPOSTO : setup?.reason ?? '' :
      usableDecision?.reason ?? (missingRoles.length ? 'Dati insufficienti: ' + missingRoles.join(', ') :
        state.series[seriesKey(id, triggerFor(state))]?.info?.cycle?.reason ?? 'In attesa della prossima chiusura del trigger')));
    if (!state.config.enabled && !position) badge.append(node('span', 'Paper trading · ingressi OFF'));
  }
  if (position && position.frame !== frame) {
    const origin = seriesKey(id, position.frame);
    badge.append(node('span', 'Uscite ' + position.frame + ' · ' +
      (failures.get(origin) ?? state.series[origin]?.info?.message ?? 'in attesa del feed')));
  }
  if (position?.exitIntent) badge.append(node('span',
    (reason[position.exitIntent.reason] ?? 'Score opposto') + ' · uscita in attesa di apertura'));
  if (expanded) details(badge, score);
  const { open, profile, layers } = intelligence.selection();
  const archive = state.marketIntelligence?.[selected()];
  const context = archive && (open || Object.values(layers).some(Boolean)) ? marketContext(archive, {
    asOf: Math.max(Date.now(), archive.observedAt ?? 0, archive.cursor?.end ?? 0), profile,
    feed: { healthy: Boolean(info?.healthy && key && navigator.onLine && !failures.has(selected())), message: status }
  }) : null;
  intelligence.render(context, formatPrice);
  chart.render({ key: selected(), frame, bars, position, marks, format: formatPrice, context, layers });
  if ($('ledger').open) drawLedger();
  if ($('paper-capital').open) drawPaperCapital();
  renderDiagnostics($('diagnostics'), {
    monitor: state.multiTimeframe?.[id], selected: frame, operational: series, apiBudget: state.apiBudget,
    hasKey: Boolean(key), online: navigator.onLine, pending: pending.has(selected()),
    failure: failures.get(selected()), isolated: isolatedPreview
  });
  if ($('decision-diagnostics').open) {
    const trigger = experimental ? triggerFor(state) : frame;
    const series = state.series[seriesKey(id, trigger)];
    const now = Math.max(Date.now(), activeSeries?.asOf ?? 0);
    renderDecisionDiagnostics($('decision-diagnostics-content'), {
      frame: trigger, active: experimental, selected: frame,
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
      budgetStatus(state.apiBudget ?? createBudget(), now), profile, formatPrice,
      !key ? 'Inserisci la chiave Twelve Data.' : !navigator.onLine ? 'Offline · contesto dalla cache.' : '');
  }
}

async function change(mutator) {
  if (!store) return;
  try {
    state = await store.update(mutator);
    storageError = '';
  } catch {
    storageError = 'Errore archivio locale: decisione non salvata';
  }
  render();
}

async function refreshSeries(instrument, interval, operational) {
  const series = seriesKey(instrument.id, interval);
  const version = credentialVersion, startedAt = Date.now();
  let minimumBars = 0;
  pending.add(series);
  render();
  try {
    const monitor = state.multiTimeframe?.[instrument.id];
    const nativeAnchor = monitor && requestAnchor(monitor, interval);
    minimumBars = monitor ? warmupRequest(monitor, interval, Math.max(startedAt, monitor.asOf)) : 0;
    const coreAnchor = operational && state.series[series]?.history.at(-1);
    const anchor = [nativeAnchor, coreAnchor].filter(Boolean).sort((a, b) => a.t - b.t)[0];
    const bootstrap = !nativeAnchor || operational && !coreAnchor;
    const batch = await feed.read(instrument, interval, anchor, { priority: operational ? 'operational' : 'analysis', bootstrap, minBars: minimumBars });
    if (!batch || version !== credentialVersion || appMode !== 'live') return;
    await change(current => {
      if (version !== credentialVersion || appMode !== 'live') return;
      const archive = multiDataFor(current, instrument, batch.requestedAt - 1);
      ingestNative(archive, interval, batch, { asOf: Math.max(archive.asOf, batch.observedAt) });
      if (batch.recoveryError && archive.series[interval].requestedAt === batch.requestedAt) {
        recordFeedFailure(archive, interval, batch.recoveryError, batch.observedAt, operational ? 'operational' : 'analysis');
      }
      if (minimumBars && archive.series[interval].requestedAt === batch.requestedAt) {
        archive.series[interval].warmupAttemptAt = batch.observedAt;
      }
      const experimental = isExperimental(current);
      const isTrigger = experimental && triggerFor(current) === interval && id === instrument.id;
      if (!operational && !isTrigger && (selected() !== series || document.hidden)) return;
      const core = intelligenceSeries(current, instrument, interval);
      const snapshot = options => multiTimeframeContext(archive, Math.max(archive.asOf, batch.observedAt), options);
      const contextForExit = position => snapshot({ profile: position.setup.profile, roles: position.setup.roles });
      processBatch(current, {
        instrument, frame: interval, ...batch,
        entryAfter: experimental ? Math.max(instrumentSince, current.decisionSince ?? 0) : viewSince,
        allowEntries: (experimental ? isTrigger : selected() === series) && !document.hidden,
        entryDecision: experimental ? (bar, at) => {
          try {
            const assessment = snapshot(profileFor(current));
            const trigger = assessment.frames[interval]?.data;
            if (trigger?.lastCloseAt !== bar.end || trigger.lastPrice !== bar.c) {
              return { state: 'noTrade', candleCloseAt: bar.end, observedAt: at,
                reason: 'Candela trigger diretta non allineata al contesto confermato' };
            }
            return { ...evaluateDecision(assessment, {
              at, settings: effectiveRisk(current), enabledStrategies: current.enabledStrategies,
              previous: current.decisions?.[instrument.id]
            }), candleCloseAt: bar.end, observedAt: at };
          } catch (error) {
            return { state: 'noTrade', candleCloseAt: bar.end, observedAt: at, reason: 'Errore del decisore: ' + error.message };
          }
        } : undefined,
        onDecision: decision => { (current.decisions ??= {})[instrument.id] = decision; },
        contextForExit, ...paperCapitalHooks(current, instrument, interval, () => {
          const intelligence = archive.series[interval]?.intelligence;
          return intelligence?.cursor && intelligence.observedAt <= batch.observedAt ?
            marketContext(intelligence, { asOf: batch.observedAt }) : null;
        }),
        onConfirmed: (bars, observedAt) => {
          updateMarketIntelligence(core, bars, observedAt);
          if (bars.length) observePaperDay(current, observedAt);
        }
      });
    });
    failures.delete(series);
  } catch (error) {
    if (version !== credentialVersion || appMode !== 'live') return;
    if (operational || selected() === series) failures.set(series, error.message);
    await change(current => {
      if (version !== credentialVersion) return;
      const monitor = multiDataFor(current, instrument, startedAt - 1);
      if (monitor.series[interval].requestedAt <= startedAt) {
        recordFeedFailure(monitor, interval, error, Date.now(), operational ? 'operational' : 'analysis');
        if (error.kind !== 'budget' && minimumBars) {
          monitor.series[interval].warmupAttemptAt = startedAt;
        }
      }
    });
  } finally {
    pending.delete(series);
    render();
  }
}

async function refresh() {
  if (!store || appMode !== 'live') return;
  if (running) { rerun = true; return; }
  running = true;
  try {
    do {
      rerun = false;
      state = await store.read();
      render();
      if (!key || !navigator.onLine || appMode !== 'live') break;
      const targets = new Map(), analysisInstrument = id;
      // The direct operational request is reused by context analysis if both need the same series.
      for (const [instrument, position] of Object.entries(state.positions)) {
        targets.set(seriesKey(instrument, position.frame), [instrument, position.frame, true]);
      }
      if (!document.hidden) targets.set(selected(), [id, frame, true]);
      for (const [instrument, cooldown] of Object.entries(state.cooldown)) {
        targets.set(seriesKey(instrument, cooldown.frame), [instrument, cooldown.frame, true]);
      }
      if (!document.hidden) {
        const analysisSymbols = new Set([analysisInstrument]);
        for (const position of Object.values(state.positions)) if (position.risk) analysisSymbols.add(position.instrument);
        for (const symbol of analysisSymbols) {
          for (const interval of FRAME_ORDER) {
            const series = seriesKey(symbol, interval);
            if (!targets.has(series)) targets.set(series, [symbol, interval, false]);
          }
        }
        if (isExperimental(state)) {
          const trigger = triggerFor(state), series = seriesKey(analysisInstrument, trigger);
          const { profile, roles } = profileFor(state);
          const required = new Set(Object.values(resolveRoles(profile, roles)));
          const deferred = [];
          // Keep exits first. In Scalping, D1/H4 must not consume the trigger's slot before M5.
          for (const [key, tuple] of targets) {
            if (!tuple[2] && (tuple[0] !== analysisInstrument || !required.has(tuple[1]))) {
              deferred.push([key, tuple]);
              targets.delete(key);
            }
          }
          if (!state.positions[analysisInstrument]) targets.delete(series);
          targets.set(series, [analysisInstrument, trigger, true]);
          for (const [key, tuple] of deferred) targets.set(key, tuple);
        }
      }
      for (const [instrument, interval, operational] of targets.values()) {
        if (!navigator.onLine || !key || appMode !== 'live') break;
        if (document.hidden && state.positions[instrument]?.frame !== interval) continue;
        const monitor = state.multiTimeframe?.[instrument];
        const now = Math.max(Date.now(), monitor?.asOf ?? 0);
        if (!operational && (instrument !== id && !state.positions[instrument]?.risk ||
            monitor && !refreshDue(monitor, interval, now))) continue;
        const error = monitor?.series[interval].error;
        const canUseReserve = operational && error?.kind === 'budget' && error.priority === 'analysis';
        if (error?.retryAt > now && !canUseReserve) continue;
        if ((state.apiBudget?.blockedUntil ?? 0) > now) break;
        await refreshSeries(instrumentFor(instrument), interval, operational);
      }
    } while (rerun);
  } catch {
    storageError = 'Archivio locale non disponibile';
    render();
  } finally {
    running = false;
  }
}

for (const item of instruments) {
  const button = node('button', '');
  button.dataset.id = item.id;
  button.append(node('b', item.name), node('span', item.label));
  $('dd').append(button);
}
for (const interval of frameList) {
  const button = node('button', interval);
  button.dataset.frame = interval;
  $('tfs').append(button);
}

function select(instrument, interval) {
  if (id === instrument && frame === interval) return;
  if (instrument !== id) instrumentSince = Date.now();
  id = instrument;
  frame = interval;
  viewSince = Date.now();
  render();
  void change(current => {
    current.view = { instrument, frame: interval };
    if (current.series[seriesKey(instrument, interval)]) intelligenceSeries(current, instrumentFor(instrument), interval);
  });
  void refresh();
}

$('menu').onclick = event => {
  event.stopPropagation();
  $('dd').hidden = !$('dd').hidden;
};
document.addEventListener('click', () => { $('dd').hidden = true; });
$('dd').onclick = event => {
  const button = event.target.closest('button');
  if (button) select(button.dataset.id, frame);
};
$('tfs').onclick = event => {
  const button = event.target.closest('button');
  if (button) select(id, button.dataset.frame);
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
    const value = prompt('Chiave Twelve Data. Lascia vuoto per rimuoverla.');
    if (value === null) return;
    key = value.trim();
    credentialVersion++;
    feed.invalidate();
    failures.clear();
    await change(current => {
      for (const monitor of Object.values(current.multiTimeframe ?? {})) {
        for (const entry of Object.values(monitor.series)) {
          if (entry.error?.kind === 'access') entry.error = null;
        }
      }
    });
    try {
      if (key) localStorage.setItem(keyStorage, key);
      else localStorage.removeItem(keyStorage);
    } catch {}
    viewSince = instrumentSince = Date.now();
    render();
    void refresh();
  } else if (tool === 'ledger') {
    drawLedger();
    $('ledger').showModal();
  } else if (tool === 'clear') {
    chart.clear();
  } else if (tool === 'line' || tool === 'dot') {
    drawing = drawing === tool ? '' : tool;
    chart.setTool(drawing);
    for (const button of $('tools').querySelectorAll('[data-t="line"], [data-t="dot"]')) {
      button.classList.toggle('on', button.dataset.t === drawing);
    }
  }
};
$('badge').onclick = () => { expanded = !expanded; render(); };
const panels = ['intelligence', 'multi-timeframe', 'diagnostics', 'decision-diagnostics'];
for (const name of panels) $(name).addEventListener('toggle', () => {
  if ($(name).open) {
    for (const other of panels) if (other !== name) $(other).open = false;
    if (name === 'multi-timeframe') {
      showRoleInputs();
      const config = (state.apiBudget ?? createBudget()).config;
      for (const [key, value] of Object.entries(config)) $('mtf-budget').elements[key].value = value;
    }
  }
  render();
});
$('app-mode').onclick = event => {
  const mode = event.target.closest('button')?.dataset.mode;
  if (!mode || mode === appMode) return;
  appMode = mode;
  feed.invalidate();
  for (const button of $('app-mode').children) {
    button.classList.toggle('on', button.dataset.mode === mode);
    button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  }
  $('live-workspace').hidden = mode !== 'live';
  simulator.select(mode);
  if (mode === 'live') {
    viewSince = instrumentSince = Date.now();
    render();
    void refresh();
  }
};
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
  await change(current => { current.decisionMode = mode; clearExperimentalSetups(current); });
  void refresh();
};
for (const strategy of strategies) {
  const label = node('label', '');
  label.className = 'strategy-option';
  const input = node('input', '');
  input.type = 'checkbox';
  input.name = 'strategy';
  input.value = strategy.id;
  label.append(input, strategy.name);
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

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    viewSince = instrumentSince = Date.now();
    void refresh();
  }
});
window.addEventListener('online', () => { viewSince = instrumentSince = Date.now(); void refresh(); });
window.addEventListener('offline', () => render());
try {
  store = await openStore(undefined, isolatedPreview ? 'trading-brain-v33-preview' : undefined);
  state = await store.read();
  const previousSessionError = entry => entry.error?.message === 'Candela fuori dalla sessione supportata';
  const cachedSeries = current => Object.values(current.multiTimeframe ?? {}).flatMap(item => Object.values(item.series));
  if (cachedSeries(state).some(previousSessionError)) {
    state = await store.update(current => {
      for (const entry of cachedSeries(current).filter(previousSessionError)) entry.error = null;
    });
  }
  if (instrumentFor(state.view?.instrument) && frames[state.view.frame]) {
    id = state.view.instrument;
    frame = state.view.frame;
  }
  if (state.series[selected()] && !state.marketIntelligence?.[selected()]) {
    state = await store.update(current => intelligenceSeries(current, instrumentFor(id), frame));
  }
  if (!state.multiTimeframe?.[id] && frameList.some(frame => state.series[seriesKey(id, frame)])) {
    state = await store.update(current => multiDataFor(current, instrumentFor(id), Date.now()));
  }
  viewSince = instrumentSince = Date.now();
  setInterval(refresh, 180_000);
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
  const snapshot = capitalStatus(book, settings.brokers[id]);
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

$('paper-capital-button').onclick = () => {
  const account = state.paperCapital;
  $('paper-instrument').textContent = id;
  $('paper-error').textContent = '';
  $('paper-enabled').checked = Boolean(account?.enabled);
  paperFields.load(account?.settings, id, Boolean(account?.book.trades.length || Object.keys(account?.book.open ?? {}).length));
  drawPaperCapital();
  $('paper-capital').showModal();
};
$('paper-close').onclick = () => $('paper-capital').close();
$('paper-form').onsubmit = async event => {
  event.preventDefault();
  const enabled = $('paper-enabled').checked;
  const instrument = id;
  try {
    if (!store) throw new Error('Archivio locale non disponibile');
    const proposed = enabled ? paperFields.read(instrument) : null;
    await change(current => configurePaperCapital(current, enabled, proposed && {
      ...proposed, brokers: { ...current.paperCapital?.settings.brokers, ...proposed.brokers }
    }));
    if (storageError) $('paper-error').textContent = storageError;
    else $('paper-capital').close();
  } catch (error) { $('paper-error').textContent = error.message; }
};
