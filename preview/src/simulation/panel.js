import { createChart } from '../chart.js';
import { frames, instrumentFor, instruments } from '../market.js';
import { VARIANTS, fetchHistory, importCsv, simulationFrames } from './data.js';
import { createSimulation } from './replay.js';
import { DEFAULT_COSTS, resultsCsv, simulationCosts } from './performance.js';
import { riskSettings } from '../strategies/risk.js';

const DAY = frames.D1.ms;
const title = Object.fromEntries(VARIANTS);
const number = (value, digits = 2) => value == null ? '—' :
  value.toLocaleString('it-IT', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const when = time => new Date(time).toLocaleString('it-IT');
const element = (tag, text) => {
  const item = document.createElement(tag);
  item.textContent = text;
  return item;
};
const dateValue = time => new Date(time).toISOString().slice(0, 10);

function download(name, body) {
  const url = URL.createObjectURL(new Blob(['\uFEFF', body], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function summaryCsv(results) {
  const cols = ['initial', 'final', 'profit', 'returnPercent', 'winRate', 'profitFactor', 'maxDrawdown',
    'maxDrawdownPercent', 'expectancy', 'count', 'maxWins', 'maxLosses', 'meanR', 'openPositions', 'insufficient'];
  return ['variant,instrument,frame,processed,decisionChecks,gaps,' + cols.join(','), ...results.map(result =>
    [result.variant, result.instrument, result.frame, result.processed, result.decisionChecks, result.gaps,
      ...cols.map(key => result.stats[key] ?? '')].join(','))].join('\r\n') + '\r\n';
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
  const table = element('table', ''), head = element('tr', '');
  for (const title of ['Strategia', 'Operazioni', 'Netto', 'Drawdown', 'Copertura']) head.append(element('th', title));
  table.append(head);
  for (const report of results) {
    const s = report.stats;
    const availability = report.gapLocked ? 'Percorso incompleto' : !report.decisionChecks ? 'Nessuna valutazione con dati sufficienti' : s.insufficient ? 'Campione < 30' : 'Da validare';
    const row = element('tr', '');
    for (const value of [title[report.variant], String(s.count), number(s.profit), number(s.maxDrawdownPercent) + '%', availability]) {
      row.append(element('td', value));
    }
    table.append(row);
  }
  return table;
}

export function createSimulationPanel(panel, { adapter, hasKey }) {
  const $ = id => panel.querySelector('#' + id);
  const form = $('simulation-form'), inputs = form.elements;
  function options(select, choices) {
    for (const [value, label] of choices) {
      const option = element('option', label);
      option.value = value;
      select.append(option);
    }
  }
  options(inputs.instrument, instruments.map(item => [item.id, item.label]));
  options(inputs.frame, Object.keys(frames).map(frame => [frame, frame]));
  options(inputs.variant, VARIANTS);
  inputs.start.value = dateValue(Date.now() - 14 * DAY);
  inputs.end.value = dateValue(Date.now());
  inputs.frame.value = 'M15';
  for (const [name, value] of Object.entries(DEFAULT_COSTS)) inputs[name].value = value;

  const chart = createChart($('replay-canvas'), $('replay-chart'));
  let mode = 'replay', replay = null, reports = [], chosen = 0, running = null, timer = null, worker = null;
  let controller = null, generation = 0, lastReportAt = 0, chartKey = '', config = null;
  const status = text => { $('simulation-status').textContent = text; };
  function pause() {
    clearInterval(timer);
    timer = null;
    $('sim-play').disabled = !replay;
    $('sim-pause').disabled = true;
  }
  function stopTask() {
    generation++;
    controller?.abort();
    worker?.terminate();
    controller = worker = null;
    $('sim-start').disabled = false;
    $('sim-cancel').hidden = true;
  }
  function selectedReport() {
    return mode === 'backtest' ? reports[chosen] : replay?.report({ lightweight: true });
  }
  function showReport(report) {
    const stats = $('sim-stats'), ledger = $('sim-trades');
    if (!report) {
      stats.replaceChildren();
      ledger.replaceChildren();
      drawEquity($('sim-equity'), []);
      return;
    }
    const s = report.stats;
    const values = [
      ['Capitale iniziale', number(s.initial)], ['Capitale finale', number(s.final)], ['Profitto netto', number(s.profit)],
      ['Rendimento', number(s.returnPercent) + '%'], ['Operazioni chiuse', s.count], ['Win rate', s.winRate == null ? '—' : number(s.winRate) + '%'],
      ['Profit factor', s.grossLoss ? number(s.profitFactor) : s.grossWin ? 'n.d. · nessuna perdita' : '—'],
      ['Drawdown massimo', number(s.maxDrawdownPercent) + '% · ' + number(s.maxDrawdown)],
      ['Expectancy', number(s.expectancy)], ['R medio', number(s.meanR)],
      ['Serie max vincite / perdite', s.maxWins + ' / ' + s.maxLosses], ['Posizioni aperte a fine periodo', s.openPositions]
    ];
    stats.replaceChildren(...values.map(([label, value]) => element('div', label + ' · ' + value)));
    if (!report.decisionChecks) stats.append(element('p', 'Dati insufficienti per una valutazione operativa.'));
    else if (s.insufficient) stats.append(element('p', 'Campione sotto 30 operazioni chiuse.'));
    if (report.gaps) stats.append(element('div', 'Lacune trigger osservate · ' + report.gaps));
    if (report.cancellations) stats.append(element('div', 'Ingressi teorici annullati · ' + report.cancellations));
    if (report.gapLocked) stats.append(element('p', 'Valutazione sospesa all’ultimo prezzo noto prima della lacuna.'));
    else if (s.openPositions) stats.append(element('div', 'Il capitale finale include la valutazione della posizione ancora aperta.'));
    const groups = $('sim-groups');
    groups.replaceChildren();
    for (const [kind, list] of Object.entries(s.grouped)) for (const [key, metrics] of Object.entries(list)) {
      const group = { strategy: 'Strategia', instrument: 'Strumento', regime: 'Regime' }[kind];
      groups.append(element('li', group + ' ' + (kind === 'strategy' ? title[key] ?? key : key) + ' · ' +
        metrics.count + ' trade · netto ' + number(metrics.net) + ' · R medio ' + number(metrics.meanR) +
        (metrics.insufficient ? ' · campione < 30' : '')));
    }
    ledger.replaceChildren(...report.trades.slice(-100).reverse().map(trade =>
      element('li', when(trade.entryAt) + ' → ' + when(trade.exitAt) + ' · ' +
        (trade.direction > 0 ? 'BUY' : 'SELL') + ' · ' + (title[trade.strategy] ?? trade.strategy) +
        ' · ' + number(trade.entryPrice) + ' → ' + number(trade.exitPrice) + ' · ' + trade.reason +
        ' · netto ' + number(trade.net) + ' · ' + number(trade.r) + ' R')));
    drawEquity($('sim-equity'), report.equity);
  }
  new ResizeObserver(() => drawEquity($('sim-equity'), selectedReport()?.equity ?? [])).observe($('sim-equity'));
  function updateReplay(force = false) {
    const view = replay?.view() ?? { bars: [], marks: [], position: null, progress: 0, total: 0 };
    chart.render({ key: chartKey, frame: config?.frame, bars: view.bars, marks: view.marks, position: view.position,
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
  $('sim-cancel').onclick = () => { stopTask(); status('Elaborazione annullata'); };
  $('sim-result-select').onchange = event => { chosen = Number(event.target.value); showReport(selectedReport()); };
  $('sim-export').onclick = () => {
    const items = mode === 'backtest' ? reports : replay ? [replay.report()] : [];
    if (!items.length) return;
    download('trading-brain-operazioni.csv', resultsCsv(items));
  };
  $('sim-export-summary').onclick = () => {
    const items = mode === 'backtest' ? reports : replay ? [replay.report()] : [];
    if (items.length) download('trading-brain-riepilogo.csv', summaryCsv(items));
  };
  inputs.source.onchange = () => { $('simulation-csv-label').hidden = inputs.source.value !== 'csv'; };

  function renderComparison() {
    $('sim-comparison').replaceChildren(comparisonTable(reports));
    const select = $('sim-result-select');
    select.replaceChildren();
    options(select, reports.map((result, i) => [i, title[result.variant]]));
    select.value = String(chosen);
    showReport(selectedReport());
  }

  form.onsubmit = async event => {
    event.preventDefault();
    if (running) return;
    const from = Date.parse(inputs.start.value + 'T00:00Z');
    const end = Date.parse(inputs.end.value + 'T00:00Z') + DAY;
    const instrument = instrumentFor(inputs.instrument.value);
    const variants = mode === 'backtest' && inputs.compare.checked ? VARIANTS.map(([id]) => id) : [inputs.variant.value];
    let costs, risk;
    try {
      costs = simulationCosts(Object.fromEntries(Object.keys(DEFAULT_COSTS).map(key => [key, Number(inputs[key].value)])));
      risk = riskSettings(Object.fromEntries(['atrMargin', 'minimumRR', 'trailingATR'].map(key => [key, Number(inputs[key].value)])));
      if (!instrument || !(from < end)) throw new Error('Intervallo date non valido');
    } catch (error) { status(error.message); return; }
    stopTask();
    const current = generation;
    const options = { start: from, end, frame: inputs.frame.value, profile: inputs.profile.value, costs, risk,
      threshold: Number(inputs.threshold.value), variant: variants[0], variants };
    config = { instrument, frame: options.frame };
    const source = inputs.source.value;
    running = true;
    replay = null;
    reports = [];
    chosen = 0;
    pause();
    $('sim-start').disabled = true;
    $('sim-cancel').hidden = false;
    $('sim-output').hidden = true;
    controller = new AbortController();
    try {
      let dataset;
      if (source === 'csv') {
        const file = inputs.csv.files[0];
        if (!file || file.size > 12_000_000) throw new Error('Scegli un CSV fino a 12 MB');
        dataset = importCsv(await file.text(), instrument, options.frame);
      } else {
        if (!hasKey()) throw new Error('Configura la chiave Twelve Data nella vista Mercato live');
        dataset = await fetchHistory(adapter, instrument, simulationFrames(options), { start: from, end,
          signal: controller.signal, onProgress: (frame, page) => status('Twelve Data · ' + frame + ' · pagina ' + page) });
      }
      if (current !== generation) return;
      if (!dataset.series[options.frame]?.some(bar => bar.end >= from && bar.end < end)) {
        throw new Error('Nessuna candela idonea del timeframe nel periodo' +
          (dataset.warnings.length ? ' · ' + dataset.warnings.join(' · ') : ''));
      }
      status(dataset.source + (dataset.warnings.length ? ' · ' + dataset.warnings.join(' · ') : ''));
      if (mode === 'replay') {
        replay = createSimulation(dataset, options);
        chartKey = instrument.id + '|' + options.frame + '|' + from;
        $('sim-output').hidden = false;
        $('sim-play').disabled = false;
        updateReplay(true);
      } else {
        worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
        worker.onerror = () => { stopTask(); status('Errore di avvio del backtester'); };
        worker.onmessage = ({ data }) => {
          if (current !== generation) return;
          if (data.progress) status('Backtest · ' + title[data.progress.variant] + ' · ' + data.progress.count + ' candele');
          else {
            stopTask();
            if (data.error) { status(data.error); return; }
            reports = data.results;
            $('sim-output').hidden = false;
            const warnings = [...new Set(reports.flatMap(report => report.warnings))];
            status(dataset.source + (warnings.length ? ' · ' + warnings.join(' · ') : ''));
            renderComparison();
          }
        };
        worker.postMessage({ dataset, options });
      }
    } catch (error) {
      if (current === generation) status(error.message);
    } finally {
      running = false;
      if (!worker && current === generation) {
        $('sim-start').disabled = false;
        $('sim-cancel').hidden = true;
        controller = null;
      }
    }
  };
  return {
    select(next) {
      if (mode !== next) {
        pause();
        stopTask();
      }
      panel.hidden = next === 'live';
      if (next === 'live') return;
      if (mode !== next) $('sim-output').hidden = true;
      mode = next;
      $('sim-replay').hidden = mode !== 'replay';
      $('sim-comparison').hidden = mode !== 'backtest';
      $('sim-result-select').hidden = mode !== 'backtest';
      $('sim-compare-label').hidden = mode !== 'backtest';
      $('sim-start').textContent = mode === 'backtest' ? 'Calcola backtest' : 'Prepara replay';
      if (mode === 'replay' && replay) updateReplay(true);
    }
  };
}
