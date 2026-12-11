import { BUILT_IN, assignStrategy, lookup, parseStrategy, saveStrategy, SCHEMA } from './strategy.js';
import { terminalJournal } from './journal.js';
import { configure } from '../engine.js';
import { modeOf, paperHalted, updateExecution } from '../live/execution-control.js';
import { instrumentFor, instruments } from '../market.js';
import { resultsCsv } from '../simulation/performance.js';
import { androidShell, saveAndroidFile } from '../android-platform.js';

const currency = new Intl.NumberFormat('it-IT', { style:'currency', currency:'EUR' });
const euros = value => Number.isFinite(value) ? currency.format(value) : '—';
const pct = value => Number.isFinite(value) ? value.toFixed(2) + '%' : '—';
const initialDefinition = () => ({
  schema: SCHEMA, id:'mia-strategia', version:1, name:'La mia strategia', frame:'M5',
  entry: { buy:false, sell:false }, exit: { buy:false, sell:false },
  risk: { stopAtr:1.5, targetR:2, minimumRR:1 }
});

export function createTerminalPanel({ page, market, allowPaper, apply, begin, refreshQuote, reliable, openChart, date, catalogue }) {
  const $ = id => page.getElementById(id);
  const make = (tag, value) => Object.assign(page.createElement(tag), { textContent:value });
  const button = (label, action) => Object.assign(make('button',label), { type:'button', onclick:action });
  const editor = $('strategy-json'), version = $('builder-version'), status = $('terminal-status'), message = $('builder-status');
  const instrument = $('terminal-instrument');
  let root = null, pageNumber = 0, revisionsKey = '', instrumentsKey = '';
  async function action(run, target = message) {
    try { await run(); return true; }
    catch (error) { target.textContent = error.message; return false; }
  }
  async function download(name, body, type) {
    const blob = new Blob([body], { type });
    if (androidShell) return saveAndroidFile(name, blob);
    const url = URL.createObjectURL(blob);
    const link = Object.assign(page.createElement('a'), { href:url, download:name });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const pretty = definition => JSON.stringify(definition, null, 2);
  $('builder-new').onclick = () => { editor.value = pretty(initialDefinition()); message.textContent = 'Bozza pronta. Indica le condizioni BUY, SELL e di uscita.'; };
  $('builder-new').click();
  $('builder-starter').onsubmit = event => {
    event.preventDefault();
    const form = event.currentTarget.elements;
    const source = form.measure.value;
    const reference = Number(form.level.value);
    const definition = initialDefinition();
    definition.name = form.title.value.trim();
    definition.id = definition.name.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[^a-z0-9]+/g,'-')
      .replace(/^-|-$/g,'').slice(0,40) || 'mia-strategia';
    definition.frame = form.timeframe.value;
    definition.entry[form.side.value] = { op:form.operator.value, args:[{op:'field',field:source},reference] };
    editor.value = pretty(definition);
    message.textContent = 'Bozza inserita nell’editor. Puoi completarla e salvarla.';
  };
  $('builder-file').onchange = async event => {
    await action(async () => {
      const file = event.target.files[0];
      if (!file) return;
      if (file.size > 65_536) throw new Error('Il file supera 64 KiB.');
      editor.value = pretty(parseStrategy(await file.text()).definition);
      message.textContent = 'JSON validato. Scegli Salva come nuova o Salva revisione.';
    });
    event.target.value = '';
  };
  $('builder-load').onclick = () => {
    const saved = lookup(root, version.value);
    if (saved) editor.value = pretty(saved.definition);
  };
  for (const [id, mode] of [['builder-save','import'], ['builder-revise','edit'], ['builder-duplicate','duplicate']]) $(id).onclick = async () => {
    await action(async () => {
      const data = parseStrategy(editor.value);
      let key;
      await apply(current => {
        if (mode === 'edit' && lookup(current, version.value)?.definition.id !== data.definition.id) {
          throw new Error('Seleziona nella libreria una versione con lo stesso identificativo.');
        }
        key = saveStrategy(current, data, mode, $('builder-duplicate-id').value.trim());
      });
      version.value = key;
      version.onchange();
      editor.value = pretty(lookup(root,key).definition);
      message.textContent = 'Salvata ' + key + '. Le assegnazioni restano legate alla versione scelta.';
    });
  };
  $('builder-export').onclick = () => action(async () => {
    const data = lookup(root, version.value);
    if (!data) throw new Error('Seleziona una versione salvata.');
    await download(data.definition.id + '-v' + data.definition.version + '.json', pretty(data.definition), 'application/json');
  });
  $('terminal-assign').onclick = async () => {
    if (await action(async () => {
      const picked = instrument.value;
      if (!market().supported(picked)) throw new Error('Strumento indisponibile per questa fonte.');
      await apply(current => assignStrategy(current, { key:version.value, instrument:picked, frame:$('terminal-timeframe').value }, Date.now()));
      message.textContent = 'Assegnazione salvata.';
    })) begin();
  };
  $('terminal-start').onclick = () => action(async () => {
    const paper = $('terminal-mode').value === 'paper', now = Date.now();
    const available = market();
    if (!available.connected) throw new Error('Collega la fonte dati prima di avviare.');
    if (paper && !allowPaper()) throw new Error('Seleziona cTrader demo per ricevere Bid/Ask utilizzabili dal simulatore.');
    await apply(current => {
      const assignments = current.terminal?.assignments ?? [];
      if (!assignments.some(row => available.supported(row.instrument) && (row.key !== BUILT_IN || catalogue(current,row)))) throw new Error('Assegna una strategia a un mercato disponibile.');
      if (paper && (!current.paperCapital?.enabled || assignments.some(row => available.supported(row.instrument) &&
        !current.paperCapital.settings.brokers[row.instrument]))) {
        throw new Error('Configura il capitale paper e le specifiche per i mercati assegnati.');
      }
      if (paper && paperHalted(current)) throw new Error('Kill Switch attivo. Ripristina gli ingressi nella schermata Paper.');
      current.terminal.active = true;
      current.demoAssistant=null;
      current.terminal.activatedAt = now;
      (current.monitoring ??= {}).paused = false;
      configure(current, { enabled:true }, now);
      updateExecution(current, { mode:paper ? 'paper' : 'signals', halted:paperHalted(current) }, now);
    });
    begin();
  }, status);
  $('terminal-stop').onclick = () => action(async () => {
    await apply(current => {
      (current.terminal ??= {}).active = false;
      current.demoAssistant=null;
      configure(current, { enabled:false }, Date.now());
    });
    refreshQuote();
  }, status);
  $('journal-export').onclick = () => action(async () => {
    const book = root.paperCapital?.book;
    if (!book) throw new Error('Nessun conto paper configurato.');
    await download('trading-brain-paper.csv', resultsCsv([{ variant:'Paper live', currency:'EUR',
      trades:book.trades, openTrades:Object.values(book.open).map(trade => ({ ...trade, status:'open' })) }]), 'text/csv');
  }, $('journal-status'));
  $('journal-prev').onclick = () => { pageNumber = Math.max(0,pageNumber-1); renderJournal(); };
  $('journal-next').onclick = () => { pageNumber++; renderJournal(); };

  function load(current) {
    root = current;
    $('terminal-mode').value = modeOf(current) === 'paper' && current.paperCapital?.enabled ? 'paper' : 'signals';
  }
  function statusText() {
    if (!root.terminal?.active || !root.config.enabled) return 'Assistente fermo · le posizioni aperte mantengono le protezioni.';
    if (root.monitoring?.paused) return 'Assistente in pausa.';
    if (modeOf(root) === 'paper' && paperHalted(root)) return 'Nuovi ingressi paper sospesi dal Kill Switch.';
    if (!market().connected || !page.defaultView.navigator.onLine) return 'In attesa della connessione al feed.';
    if (modeOf(root) === 'paper' && !allowPaper()) return 'Paper in attesa di cTrader demo.';
    return modeOf(root) === 'paper' ? 'Monitoraggio disponibile · esecuzioni soltanto virtuali.' : 'Monitoraggio disponibile · solo segnali.';
  }
  function setup() {
    const choices = Object.values(root.terminal?.library ?? {}).flat();
    const signature = BUILT_IN + choices.map(item => item.definition.id + '@' + item.definition.version).join('|');
    if (signature !== revisionsKey) {
      const previous = version.value;
      version.replaceChildren(Object.assign(make('option','Strategia attiva nel catalogo'),{value:BUILT_IN}), ...choices.map(({definition: item}) => {
        const option = make('option', item.name + ' · v' + item.version);
        option.value = item.id + '@' + item.version;
        return option;
      }));
      if (previous === BUILT_IN || lookup(root,previous)) version.value = previous;
      revisionsKey = signature;
    }
    const available = instruments.filter(row => market().supported(row.id));
    const supportedIds = available.map(row => row.id).join('|');
    if (supportedIds !== instrumentsKey) {
      const previous = instrument.value || market().selected;
      instrument.replaceChildren(...available.map(row => Object.assign(make('option',row.id + ' · ' + row.name),{value:row.id})));
      if (available.some(row => row.id === previous)) instrument.value = previous;
      instrumentsKey = supportedIds;
    }
    $('terminal-assign').disabled = !available.length;
    $('terminal-timeframe').disabled = version.value !== BUILT_IN;
    version.onchange = () => { $('terminal-timeframe').disabled = version.value !== BUILT_IN; };
    const assignments = root.terminal?.assignments ?? [];
    const panel = $('terminal-assignments');
    const focused = page.activeElement;
    if (panel.contains(focused) && focused.tagName === 'BUTTON') return;
    panel.replaceChildren(...(assignments.length ? assignments.map(row => {
      const builtIn = row.key === BUILT_IN;
      const data = builtIn ? catalogue(root,row) : lookup(root,row.key), interval = data?.definition.frame ?? row.frame;
      const title = builtIn ? data?.name ?? 'Modulo osservativo' : data?.definition.name + ' v' + data?.definition.version;
      const decision = root.terminal.decisions?.[row.instrument + '|' + interval];
      const detail = decision?.strategies?.find(item => item.id === 'custom:' + row.key);
      const element = make('article','');
      element.className = 'prof-card';
      element.append(make('strong',row.instrument + ' · ' + interval + ' · ' + title),
        make('p', !market().supported(row.instrument) ? 'Mercato indisponibile dalla fonte attiva.' : decision ?
          (decision.state === 'confirmed' ? 'Condizioni confermate' : 'NO TRADE') + ' · ' +
          (detail?.reason ?? decision.reason) + ' · ' + date(decision.at) : 'In attesa di storico confermato e del prossimo trigger.'),
        button('Grafico', () => openChart(row.instrument,interval)),
        button('Rimuovi assegnazione', () => action(async () => {
          await apply(current => { current.terminal.assignments = current.terminal.assignments.filter(item =>
            item.key !== row.key || item.instrument !== row.instrument); });
          focused.blur();
          setup();
        })));
      return element;
    }) : [make('p','Nessun mercato assegnato.')]));
  }

  function renderJournal() {
    const now = Date.now();
    const values = terminalJournal(root, now, trade => reliable(trade, now));
    $('journal-status').textContent = values ? (values.estimated ? 'Equity indicativa · una o più quotazioni non sono fresche.' :
      'Giornata, settimana e mese calcolati in ora italiana.') : 'Configura il conto paper per visualizzare i risultati.';
    $('journal-export').disabled = !values;
    const list = $('journal-metrics');
    const table = $('journal-trades');
    const groups = $('journal-groups');
    const curve = $('journal-curve');
    if (!values) {
      for (const element of [list,table,groups,curve]) element.replaceChildren();
      $('journal-prev').disabled = $('journal-next').disabled = true;
      return;
    }
    const entries = [
      ['Capitale iniziale',euros(values.initial)], ['Saldo',euros(values.balance)], ['Equity',euros(values.equity)],
      ['Realizzato',euros(values.realized)], ['Flottante',euros(values.floating)], ['Oggi',euros(values.today)],
      ['Settimana',euros(values.week)], ['Mese',euros(values.month)], ['Drawdown osservato',values.points.length ? pct(values.maxDrawdownPercent) : '—'],
      ['Win rate',pct(values.winRate)], ['Profit factor',values.profitFactor?.toFixed(2) ?? '—'],
      ['Expectancy',euros(values.expectancy)], ['Operazioni chiuse',values.count]
    ];
    list.replaceChildren(...entries.map(([label,value]) => {
      const cell = make('div','');
      cell.append(make('dt',label),make('dd',value));
      return cell;
    }));
    if (values.points.length > 1) {
      const ns = 'http://www.w3.org/2000/svg', svg = page.createElementNS(ns,'svg'), path = page.createElementNS(ns,'polyline');
      const points = values.points;
      const time = points.at(-1).at - points[0].at || 1;
      const balances = points.map(item => item.capital);
      const low = Math.min(...balances), width = Math.max(...balances) - low || 1;
      svg.setAttribute('viewBox','0 0 300 88');
      svg.setAttribute('role','img');
      svg.setAttribute('aria-label','Curva equity paper da ' + date(points[0].at) + ' a ' + date(points.at(-1).at));
      path.setAttribute('points',points.map(item => ((item.at - points[0].at) * 298 / time + 1).toFixed(1) + ',' +
        (84 - (item.capital - low) * 80 / width).toFixed(1)).join(' '));
      path.setAttribute('fill','none');
      path.setAttribute('stroke','currentColor');
      path.setAttribute('stroke-width','2');
      svg.append(path);
      curve.replaceChildren(svg);
    } else curve.replaceChildren(make('p','La curva si aggiorna con le valutazioni affidabili del conto paper.'));
    groups.replaceChildren(...Object.entries(values.groups).map(([title,rows]) => {
      const group = make('section','');
      group.append(make('h3',title), ...rows.map(row => make('p',row.label + ' · ' + row.count + ' · ' + euros(row.net))));
      return group;
    }));
    const lastPage = Math.max(0, Math.ceil(values.trades.length / 20) - 1);
    pageNumber = Math.min(pageNumber,lastPage);
    $('journal-prev').disabled = pageNumber === 0;
    $('journal-next').disabled = pageNumber === lastPage;
    table.replaceChildren(...values.trades.slice().reverse().slice(pageNumber*20,(pageNumber+1)*20).map(trade =>
      make('li',[trade.instrument,trade.frame,trade.direction > 0 ? 'BUY' : 'SELL',trade.strategy, date(trade.exitAt),euros(trade.net)].join(' · '))));
  }

  return { load, render(current, route) {
    root = current;
    if (route === 'home') $('home-terminal-status').textContent = statusText();
    if (route === 'terminal') { status.textContent = statusText(); setup(); }
    if (route === 'journal') renderJournal();
  } };
}
