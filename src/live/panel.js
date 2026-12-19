import { strategyLabel, strategyReason } from '../strategies/names.js';
import { isPriceStudy } from '../price-action/modules.js';
import { describeStudy } from '../price-action/panel.js';
import { budgetStatus, createBudget } from '../multi-timeframe/budget.js';
import { frames, instruments, instrumentFor } from '../market.js';
import { ALERT_TYPES, alertSettings, alertText } from './alerts.js';
import { dailyDashboard } from './dashboard.js';
import { describeScanner } from './scanner.js';
import { scannerSettings } from './scheduler.js';
import { riskGuardSettings } from './risk-guard.js';

const make = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
const date = value => value == null ? '—' : new Date(value).toLocaleString('it-IT');
const euro = value => value == null ? '—' : new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(value);
const price = (id, value) => value == null ? '—' : value.toFixed(instrumentFor(id)?.digits ?? 2);
const minutes = value => value == null ? '—' : Math.floor(value / 60_000) + ' min';
const translated = { up: 'Rialzista', down: 'Ribassista', neutral: 'Neutro', range: 'Laterale',
  compression: 'Compressione', expansion: 'Espansione', unknown: 'Indeterminato' };
const marginLabel = { unused: 'Regole broker non attive', unverified: 'Valutazioni non abbastanza recenti',
  normal: 'Regolare', marginCall: 'Margin call simulata · nuovi ingressi bloccati', stopOut: 'Stop-out simulato' };
const monitorLabel = { active: 'Ciclo live disponibile', key: 'Chiave Twelve Data assente',
  hidden: 'Pagina nascosta · ingressi e scanner sospesi', offline: 'Offline', storage: 'Archivio locale non disponibile' };

function description(node, heading, pairs) {
  const values = make('dl', '');
  for (const [label, value] of pairs) values.append(make('dt', label), make('dd', value ?? '—'));
  node.replaceChildren(make('h2', heading), values);
}

function checkbox(id, text) {
  const label = make('label', ''), input = document.createElement('input');
  input.type = 'checkbox';
  input.value = id;
  label.append(input, document.createTextNode(' ' + text));
  return { label, input };
}

export function createLivePanels(documentRoot, handlers) {
  const $ = id => documentRoot.getElementById(id);
  const watchers = new Map(), priority = new Map(), alertInputs = new Map();
  for (const instrument of instruments) {
    const row = make('div', '');
    const watch = checkbox(instrument.id, instrument.label);
    const prefer = checkbox(instrument.id, 'Priorità');
    watchers.set(instrument.id, watch.input);
    priority.set(instrument.id, prefer.input);
    row.append(watch.label, prefer.label);
    $('scanner-symbols').append(row);
  }
  for (const [id, label] of Object.entries(ALERT_TYPES).filter(([id]) => id !== 'test')) {
    const field = checkbox(id, label);
    alertInputs.set(id, field.input);
    $('alert-types').append(field.label);
  }
  for (const frame of Object.keys(frames)) $('scanner-frame').add(new Option(frame, frame));
  const picked = entries => [...entries].filter(([, field]) => field.checked).map(([id]) => id);

  function riskGroup(group = {}) {
    const row = make('fieldset', '');
    row.append(make('legend', 'Gruppo di esposizione'));
    const name = document.createElement('input'), limit = document.createElement('input');
    name.value = group.name ?? '';
    limit.value = group.limit ?? '';
    limit.type = 'number';
    limit.step = 'any';
    name.placeholder = 'Nome gruppo';
    limit.placeholder = 'Rischio massimo in euro';
    name.setAttribute('aria-label', 'Nome gruppo');
    limit.setAttribute('aria-label', 'Rischio massimo in euro');
    row.append(name, limit);
    const fields = new Map();
    for (const instrument of instruments) {
      const field = checkbox(instrument.id, instrument.id);
      field.input.checked = group.instruments?.includes(instrument.id) ?? false;
      fields.set(instrument.id, field.input);
      row.append(field.label);
    }
    const remove = make('button', 'Rimuovi gruppo');
    remove.type = 'button';
    remove.onclick = () => row.remove();
    row.append(remove);
    row.readGroup = () => ({ name: name.value, limit: Number(limit.value), instruments: picked(fields) });
    return row;
  }

  $('add-risk-group').onclick = () => $('risk-groups').append(riskGroup());
  $('scanner-form').onsubmit = async event => {
    event.preventDefault();
    try {
      const options = scannerSettings({ watch: picked(watchers), priority: picked(priority), frame: $('scanner-frame').value,
        entries: $('scanner-entries').checked, enabledAt: Date.now() });
      $('scanner-feedback').textContent = await handlers.saveScanner(options) ?? 'Scanner salvato';
    } catch (error) { $('scanner-feedback').textContent = error.message; }
  };
  $('alerts-form').onsubmit = async event => {
    event.preventDefault();
    try {
      const options = alertSettings({ types: picked(alertInputs), local: $('alert-local').checked });
      $('alert-feedback').textContent = await handlers.saveAlerts(options) ?? 'Preferenze salvate';
    } catch (error) { $('alert-feedback').textContent = error.message; }
  };
  $('alert-permission').onclick = async () => {
    try {
      const status = handlers.requestPermission ? await handlers.requestPermission() :
        globalThis.Notification ? await Notification.requestPermission() : 'unavailable';
      $('alert-feedback').textContent = { granted: 'Permesso disponibile. Attiva e salva le notifiche locali.',
        denied: 'Permesso negato dal browser', default: 'Richiesta chiusa', unavailable: 'API notifiche non disponibile' }[status];
    } catch { $('alert-feedback').textContent = 'Permesso notifiche non disponibile in questo browser'; }
  };
  $('guard-form').onsubmit = async event => {
    event.preventDefault();
    const form = event.currentTarget.elements;
    try {
      const groups = [...$('risk-groups').children].map(row => row.readGroup());
      const guard = riskGuardSettings({
        ...Object.fromEntries(['maxRisk', 'marginCall', 'stopOut', 'maxMarkAgeMinutes'].map(key => [key, Number(form[key].value)])),
        enforceDailyLoss: form.enforceDailyLoss.checked, enforceDailyTrades: form.enforceDailyTrades.checked, groups
      });
      $('guard-feedback').textContent = await handlers.saveGuard(guard) ?? 'Limiti salvati';
    } catch (error) { $('guard-feedback').textContent = error.message; }
  };
  $('capital-edit').onclick = handlers.editCapital;

  function load(root, view) {
    if (view === 'scanner') {
      const options = scannerSettings(root.scanner);
      for (const [id, checkbox] of watchers) checkbox.checked = options.watch.includes(id);
      for (const [id, checkbox] of priority) checkbox.checked = options.priority.includes(id);
      $('scanner-entries').checked = options.entries;
      $('scanner-frame').value = options.frame;
    } else if (view === 'signals') {
      const options = alertSettings(root.alertPreferences);
      for (const [id, input] of alertInputs) input.checked = options.types.includes(id);
      $('alert-local').checked = options.local;
    } else if (view === 'capital') {
      const guard = riskGuardSettings(root.riskGuard);
      const form = $('guard-form').elements;
      for (const key of ['maxRisk', 'marginCall', 'stopOut', 'maxMarkAgeMinutes']) form[key].value = guard[key];
      form.enforceDailyLoss.checked = guard.enforceDailyLoss;
      form.enforceDailyTrades.checked = guard.enforceDailyTrades;
      $('risk-groups').replaceChildren(...guard.groups.map(riskGroup));
    }
  }

  function showSetup(symbol, idea, triggerAt, expanded) {
    const block = make('details', '');
    block.dataset.key = symbol + '|' + idea.strategyId + '|' + idea.frame + '|' + idea.direction;
    block.open = expanded.has(block.dataset.key);
    block.append(make('summary', 'In formazione · ' + strategyLabel(idea.strategyId, idea.name) + ' · ' + idea.frame),
      make('p', 'Soddisfatte · ' + idea.evidence.satisfied.join(' · ')),
      make('p', 'Mancanti · ' + idea.evidence.missing.join(' · ')),
      make('p', 'Riferimento di conferma · ' + price(symbol, idea.evidence.level) + ' · ' + idea.trigger),
      make('p', 'Invalidazione · ' + idea.invalidation + (idea.anchor == null ? '' : ' · ' + price(symbol, idea.anchor))),
      make('p', 'Prossimo trigger atteso · ' + date(triggerAt)));
    return block;
  }

  function renderScanner(root, options) {
    const { selected, frame, radarFrame, experimental, now, monitoring, temporary, studyFor, quotes = {}, supported = () => true, source } = options;
    const quota = budgetStatus(root.apiBudget ?? createBudget(), now);
    $('scanner-status').textContent = source === 'ctrader' ? monitorLabel[monitoring.status] + ' · cTrader demo, limiti gestiti dal backend' :
      monitorLabel[monitoring.status] + ' · ' + quota.usedMinute + '/' + quota.perMinute +
      ' al minuto · ' + quota.usedDay + '/' + quota.perDay + ' in 24 ore · riserva uscite ' + quota.reserve +
      (quota.blockedUntil > now ? ' · quota in pausa fino a ' + date(quota.blockedUntil) : '') +
      (monitoring.status === 'active' && monitoring.interrupted ? ' · ritardo di monitoraggio' : '');
    const box = $('scanner-cards'), open = new Set([...box.querySelectorAll('details[open]')].map(item => item.dataset.key));
    const scanner = scannerSettings(root.scanner);
    const symbols = new Set([selected, ...scanner.watch, ...Object.keys(root.positions)]);
    box.replaceChildren(...[...symbols].filter(supported).map(id => {
      const info = describeScanner(root, id, id === selected ? frame : scanner.frame, radarFrame, experimental, now,
        id === selected || scanner.entries && scanner.watch.includes(id));
      const item = make('article', '');
      const openChart = make('button', info.instrument.label);
      openChart.onclick = () => handlers.openChart(id);
      item.append(openChart, make('strong', info.state), make('p', price(id, info.price) + ' · ' +
        info.freshness + ' · età ' + minutes(info.ageMs) + (info.displayOnly ? ' · prezzo solo grafico' : '')),
      make('p', 'Struttura ' + (translated[info.direction] ?? '—') + ' · regime ' + (translated[info.regime] ?? '—')),
      make('p', 'Strategie compatibili · ' + (info.compatible.join(', ') || '—')),
      make('p', 'Score tecnico ' + (info.score == null ? '—' : info.score + '/100') + ' · ' + strategyReason(info.reason)));
      const quote = quotes[id];
      if (quote?.at) item.append(make('p', 'Bid ' + price(id, quote.bid) + ' · Ask ' + price(id, quote.ask) +
        ' · Spread ' + price(id, quote.spread) + (now - quote.at > 15_000 ? ' · obsoleto' : '')));
      if (info.position) item.append(make('p', 'Posizione ' + (info.position.entry ? 'aperta' : 'in attesa') +
        ' · ' + info.position.frame + (info.position.capitalStatus === 'denied' ? ' · simulazione tecnica senza allocazione' : '')));
      if (isPriceStudy(root.decisionMode)) {
        const module = studyFor(id);
        const analysis = make('details', '');
        analysis.dataset.key = id + '|price-study';
        analysis.open = open.has(analysis.dataset.key);
        analysis.append(make('summary', strategyLabel(root.decisionMode) + ' · solo analisi'),
          ...describeStudy(module, value => price(id, value)).map(row => make('p', row)));
        item.append(analysis);
        return item;
      }
      if (!temporary && info.analyticalSetup && !info.position) item.append(make('p',
        'Condizioni tecniche osservate · ' + strategyLabel(info.analyticalSetup.strategyId, info.analyticalSetup.name) + ' · ' + info.analyticalSetup.frame));
      if (!temporary && info.candidates.length) item.append(...info.candidates.map(idea => showSetup(id, idea, info.next, open)));
      if (info.trace.length) {
        const breakdown = make('details', ''), list = make('ul', '');
        breakdown.dataset.key = id + '|trace';
        breakdown.open = open.has(breakdown.dataset.key);
        for (const row of info.trace) list.append(make('li', strategyLabel(row.id, row.name) + ' · ' + strategyReason(row.reason)));
        breakdown.append(make('summary', 'Condizioni delle strategie'), list);
        item.append(breakdown);
      }
      return item;
    }));
  }

  function renderSignals(root, options) {
    const { now, monitoring, reliable } = options;
    const recovery = root.monitoring?.recovery;
    const label = monitoring.status === 'active' && monitoring.interrupted ? 'Ciclo live in ritardo' : monitorLabel[monitoring.status];
    $('trade-monitor-status').textContent = label + ' · ultimo ciclo ' + date(monitoring.lastCycle) +
      (recovery ? ' · ultima ripresa ' + date(recovery.resumedAt) + ' dopo ' + minutes(recovery.durationMs) : '');
    const list = $('trade-monitor');
    const operations = [...Object.values(root.positions), ...root.operations.slice(-12).reverse().filter(item => item.exit)];
    list.replaceChildren(...operations.map(item => {
      const row = make('li', '');
      const book = root.paperCapital?.book?.open[item.id];
      const isOpen = !item.exit;
      const duration = item.entry ? (item.exit?.at ?? item.exit?.observedAt ?? now) - item.entry.at : null;
      const entry = item.capitalPlan?.entryPrice ?? item.entry?.price;
      row.append(make('strong', item.instrument + ' · ' + (item.direction > 0 ? 'BUY' : 'SELL') + ' · ' + item.frame),
        make('p', strategyLabel(item.setup?.strategyId ?? 'baseline', item.setup?.name) + ' · ' + (isOpen ? (item.entry ? 'Aperta' : 'In attesa di esecuzione') :
          'Chiusa · ' + (options.reasons[item.exit.reason] ?? item.exit.reason))),
        make('p', 'Ingresso ' + price(item.instrument, entry) + ' · SL ' + price(item.instrument, item.stop) +
          ' · TP ' + price(item.instrument, item.target) + ' · durata ' + minutes(duration)),
        make('p', 'Lotto ' + (item.capitalPlan?.lots ?? '—') + ' · rischio iniziale ' + euro(item.capitalPlan?.initialRisk) +
          ' · ' + (isOpen ? 'P&L virtuale ' + euro(book?.markNet) : 'P&L realizzato ' + euro(item.capitalResult?.net))));
      if (isOpen && item.entry) {
        const observed = item.markQuote?.price ?? book?.markPrice;
        row.append(make('p', 'Prezzo osservato ' + price(item.instrument, observed) +
          (item.markQuote?.at ? ' · ' + date(item.markQuote.at) : '') +
          (item.profit?.targets.length ? ' · ' + item.profit.targets.map((value,i) =>
            'TP' + (i+1) + ' ' + price(item.instrument,value)).join(' · ') : '')));
        if (item.ruleStatus) row.append(make('p', item.ruleStatus));
      }
      if (isOpen && (!book || !reliable(book))) row.append(make('p', item.capitalReason ??
        root.multiTimeframe?.[item.instrument]?.series[item.frame]?.error?.message ??
        'Ultima valutazione non disponibile o da aggiornare'));
      if (isOpen && item.exitIntent) row.append(make('p', 'Uscita in attesa · ' +
        (options.reasons[item.exitIntent.reason] ?? item.exitIntent.reason)));
      return row;
    }));
    if (!list.children.length) list.append(make('li', 'Nessuna operazione registrata'));
    const inbox = $('alerts-inbox');
    inbox.replaceChildren(...(root.liveAlerts?.events ?? []).slice(0, 50).map(event => {
      const { title, body } = alertText(event);
      const row = make('li', '');
      const technical=['feed','connection','brokerConnection','test'].includes(event.type);
      if(technical) row.className='technical';
      row.append(make('strong', (technical?'Sistema · ':'')+title), make('p', body));
      return row;
    }));
    if (!inbox.children.length) inbox.append(make('li', 'Nessun avviso registrato'));
  }

  function renderCapital(root, { now, selected, reliable }) {
    const account = dailyDashboard(root.paperCapital, root.riskGuard, now, selected, reliable);
    $('capital-warning').textContent = !account || !account.configured ? 'Specifiche broker da configurare per ' + selected :
      account.enabled ? 'Dimensionamento paper attivo · ' + selected : 'Nuove allocazioni sospese';
    if (!account) { $('daily-dashboard').replaceChildren(); return; }
    description($('daily-dashboard'), 'Oggi · Europe/Rome', [
      ['Capitale a inizio giornata', euro(account.dayInitial)], ['Capitale corrente (equity)', euro(account.equity)],
      ['Risultato realizzato', euro(account.realized)], ['Risultato virtuale' + (account.unverifiedMarks ? ' · ultimo dato disponibile' : ''), euro(account.unrealized)],
      ['Obiettivo', account.target ? euro(account.target) : 'Disattivato'],
      ['Progresso verso l’obiettivo', account.targetProgress == null ? '—' : account.targetProgress.toFixed(1) + '%'],
      ['Massima perdita realizzata', euro(-account.worstRealized)],
      ['Limite di perdita', account.lossLimit ? euro(account.lossLimit) : 'Disattivato'],
      ['Operazioni finanziate', String(account.entries)], ['Rischio iniziale complessivo', euro(account.risk)],
      ['Margine utilizzato', euro(account.used)], ['Margine disponibile', euro(account.free)],
      ['Livello di margine', account.margin.level == null ? '—' : account.margin.level.toFixed(1) + '%'],
      ['Stato margine', marginLabel[account.margin.state]]
    ]);
  }

  return { load, render(root, view, options) {
    if (view === 'scanner') renderScanner(root, options);
    if (view === 'signals') renderSignals(root, options);
    if (view === 'capital') renderCapital(root, options);
  } };
}
