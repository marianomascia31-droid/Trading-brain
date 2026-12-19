import { manualSignal, searchInstruments, SIGNAL_LABELS, sparkline } from './professional.js';
import { strategyLabel, strategyReason } from '../strategies/names.js';

export function createOperationalMobile({ page, getMarket, switchInstrument, openBroker, copy, currentSignal, format, money, date }) {
  const $ = id => page.getElementById(id);
  const make = (tag, text) => Object.assign(page.createElement(tag), { textContent: text });
  const button = (text, action) => Object.assign(make('button', text), { type: 'button', onclick: action });
  const dialog = $('instrument-sheet');
  const storageKey = 'trading-brain-mobile-instruments';
  let preferences;
  try { preferences = JSON.parse(localStorage.getItem(storageKey)); } catch {}
  const ids = value => Array.isArray(value) ? value.filter(item => typeof item === 'string').slice(0, 20) : [];
  const lists = { favorites: ids(preferences?.favorites), recent: ids(preferences?.recent) };
  function save() { try { localStorage.setItem(storageKey, JSON.stringify(lists)); } catch {} }
  function choose(symbol) {
    lists.recent = [symbol, ...lists.recent.filter(item => item !== symbol)].slice(0, 12);
    save();
    if (dialog.open) dialog.close();
    switchInstrument(symbol);
  }
  function catalog(focusSymbol) {
    const { rows, symbol, source } = getMarket();
    const filtered = searchInstruments(rows, { query: $('instrument-search').value, category: $('instrument-category').value, ...lists });
    const children = filtered.map(row => {
      const item = make('div', '');
      item.className = 'instrument-row';
      const pick = button(row.id === row.name ? row.id : row.id + ' — ' + row.name, () => choose(row.id));
      pick.setAttribute('aria-pressed', String(row.id === symbol));
      const favorite = lists.favorites.includes(row.id);
      const star = button(favorite ? '★' : '☆', () => {
        lists.favorites = favorite ? lists.favorites.filter(item => item !== row.id) : [row.id, ...lists.favorites].slice(0, 20);
        save();
        catalog(row.id);
      });
      star.dataset.favorite = row.id;
      star.setAttribute('aria-label', (favorite ? 'Rimuovi dai preferiti ' : 'Aggiungi ai preferiti ') + row.id);
      star.setAttribute('aria-pressed', String(favorite));
      item.append(pick, star);
      return item;
    });
    $('instrument-list').replaceChildren(...(children.length ? children : [make('p', 'Nessuno strumento corrispondente.')]));
    if (focusSymbol) [...$('instrument-list').querySelectorAll('[data-favorite]')].find(item => item.dataset.favorite === focusSymbol)?.focus();
    $('instrument-note').textContent = source === 'ctrader' ? 'Catalogo disponibile sul conto demo connesso.' : 'Strumenti disponibili dalla fonte selezionata.';
  }
  $('instrument-search').oninput = () => catalog();
  $('instrument-category').onchange = () => catalog();
  $('menu').onclick = () => { catalog(); dialog.showModal(); };

  function account(target, account, now) {
    const label = account?.brokerName ?? 'Conto cTrader demo';
    const currency = account?.currency;
    const value = amount => Number.isFinite(amount) && currency ? amount.toLocaleString('it-IT') + ' ' + currency : '—';
    const metrics = make('p', account ? 'Saldo ' + value(account.balance) + ' · Equity ' + value(account.equity) +
      (account.at ? ' · ' + date(account.at) : '') + (now - account.at > 60_000 ? ' · dato da aggiornare' : '') :
      'Saldo ed equity disponibili dopo la connessione al conto demo.');
    if ($(target).tagName === 'P') {
      $(target).textContent = account ? metrics.textContent : '';
      return;
    }
    const card = make('div', '');
    card.className = 'prof-card';
    card.append(make('h2', label + ' · sola lettura'), metrics);
    $(target).replaceChildren(card);
  }

  function watchlist(state, quotes, now) {
    const rows = new Map(getMarket().rows.map(row => [row.id, row]));
    const items = (state.scanner?.watch ?? [getMarket().symbol]).filter(id => rows.has(id)).slice(0, 5).map(id => {
      const barSet = state.multiTimeframe?.[id]?.series;
      const bars = barSet?.M5?.display?.length ? barSet.M5.display : barSet?.M15?.display ?? [];
      const last = bars.at(-1), previous = bars.at(-2), quote = quotes[id];
      const freshQuote = quote?.at <= now && now - quote.at <= 15_000 && Number.isFinite(quote.bid) && Number.isFinite(quote.ask);
      const value = freshQuote ? (quote.bid + quote.ask) / 2 : last?.c;
      const variation = last && previous?.c > 0 ? ' · ' + ((last.c / previous.c - 1) * 100).toFixed(2) + '%' : '';
      const latest = state.radar?.[id];
      const card = button('', () => choose(id));
      const caption = make('span', id + ' · ' + rows.get(id).name);
      if (latest?.observedAt <= now && now - latest.observedAt <= 300_000) {
        caption.append(make('small', ' · ' + (latest.setup?.classifiedRegime ?? latest.regime ?? 'Analisi') +
          (latest.state === 'forming' ? ' · Setup' : latest.state === 'noTrade' ? ' · NO TRADE' : '')));
      }
      const points = sparkline(bars);
      const svg = page.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 52 24');
      svg.setAttribute('aria-hidden', 'true');
      if (points) {
        const line = page.createElementNS(svg.namespaceURI, 'polyline');
        for (const [key, val] of Object.entries({ points, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.4' })) line.setAttribute(key, val);
        svg.append(line);
      }
      card.append(caption, svg, make('span', format(id, value) + variation + (!freshQuote && last ? ' · candela' : '')));
      return card;
    });
    $('home-watchlist').replaceChildren(...(items.length ? items : [make('p', 'Watchlist senza strumenti disponibili. Configurala nello Scanner.')]));
  }

  function signals(root, quotes, now, isCurrent, notice) {
    const target = $('professional-signals');
    const active = page.activeElement;
    const focused = target.contains(active) && active.tagName === 'BUTTON' ? {
      signal: active.closest('article')?.dataset.signal, name: active.textContent
    } : null;
    const operations = new Map(root.operations.map(item => [item.id, item]));
    const latest = new Map(Object.values(root.positions).map(item => [item.id, item]));
    const seen = new Set();
    const cards = [];
    const requested = notice && root.signals.find(row => row.positionId === notice && ['BUY', 'SELL'].includes(row.type));
    const ordered = requested ? [requested, ...root.signals.slice().reverse()] : root.signals.slice().reverse();
    for (const mark of ordered) {
      if (cards.length >= 12) break;
      if (!['BUY', 'SELL'].includes(mark.type) || seen.has(mark.instrument)) continue;
      seen.add(mark.instrument);
      const lifecycle = manualSignal(mark, latest.get(mark.positionId) ?? operations.get(mark.positionId),
        isCurrent(mark) ? quotes[mark.instrument] : null, now);
      const { name, status, stop, target: take, expiry, range, brokerPrice } = lifecycle;
      const info = mark.manual ?? {};
      const spec = getMarket().rows.find(row => row.id === mark.instrument);
      const label = mark.type + ' · ' + mark.instrument + ' · ' + mark.frame;
      const card = make('article', '');
      card.className = 'prof-card';
      card.dataset.signal = mark.id;
      card.dataset.position = mark.positionId;
      const check = run => () => {
        if (currentSignal(mark) === 'available') run();
        else $('signal-copy-status').textContent = 'Ingresso non più valutabile. Controlla lo stato e la quotazione.';
      };
      const heading = make('h2', label);
      heading.className = mark.type === 'BUY' ? 'up' : 'dn';
      card.append(heading, make('p', SIGNAL_LABELS[status] + ' · ' + name), make('p', date(mark.observedAt) +
        ' · Score tecnico ' + (mark.score ?? '—') + '/100'));
      const price = value => format(mark.instrument, value);
      const rows = [['Riferimento', price(mark.reference)], ['Stop loss', price(stop)], ['Take profit', price(take)],
        ['R/R teorico', info.ratio?.toFixed(2) ?? '—'], ['Lotto teorico', info.lots ?? '—'],
        ['Rischio teorico', money(info.risk)], ['Netto teorico al target', money(info.projected)],
        ['Lordo teorico al target', money(info.gross)], ['Margine stimato', money(info.margin)],
        ['Simbolo broker', info.brokerName ?? spec?.brokerName ?? '—'],
        ['Strumento', spec?.name ?? mark.instrument], ['Tipo di ingresso', info.entryType ?? 'Riferimento del segnale'],
        ['Intervallo di ingresso', range ? range.map(price).join(' – ') : '—'],
        ['Quotazione eseguibile osservata', price(brokerPrice)], ['Spread al segnale', price(info.spread)],
        ['Commissione stimata per lotto/lato', money(info.commission)], [info.brokerSized?'Rischio stimato demo':'Rischio stimato paper', Number.isFinite(info.riskPercent) ? info.riskPercent.toFixed(2) + '%' : '—'],
        ...((info.targets ?? []).length > 1 ? info.targets.map((value, i) => ['TP' + (i + 1), price(value)]) : []),
        ['Regime', mark.regime ?? '—'], ['Validità massima', date(expiry)], ['ID', mark.id]];
      card.append(make('p','Ingresso di riferimento '+price(mark.reference)+' · '+(info.lots??'—')+' lotti'),
        make('p','SL '+price(stop)+' · TP '+price(take)+' · R/R '+(info.ratio?.toFixed(2)??'—')),
        make('p','Scadenza '+date(expiry)+' · '+(strategyReason(mark.reason)||'Motivazione non registrata')));
      if (info.issue && !info.lots) card.append(make('small',info.issue));
      const details = make('details', '');
      details.dataset.signal = mark.id;
      details.open = mark === requested || [...target.querySelectorAll('details[open]')].some(item => item.dataset.signal === mark.id);
      const keyValues = make('dl', '');
      for (const [key, value] of rows) {
        const div = make('div', '');
        div.append(make('dt', key), make('dd', String(value)));
        keyValues.append(div);
      }
      details.append(make('summary', 'Dati operativi'), keyValues,
        make('p', strategyReason(mark.reason) || 'Motivazione non registrata.'),
        make('p', info.invalidation ? 'Invalidazione · ' + info.invalidation : 'Invalidazione · livelli protettivi o scadenza.'),
        make('p', 'Validazione indipendente pendente.' + (info.issue ? ' ' + info.issue : '')));
      const actions = make('div', '');
      actions.className = 'prof-controls';
      for (const [caption, value] of [['Copia ingresso', mark.reference], ['Copia stop', stop], ['Copia target', take], ['Copia lotto', info.lots],
        ['Copia scheda', [label, name, SIGNAL_LABELS[status], date(mark.observedAt),
          ...rows.map(([key, value]) => key + ' ' + value)].join('\n')]]) {
        if (value != null && (status === 'available' || caption === 'Copia scheda')) actions.append(button(caption, caption === 'Copia scheda' ? () => copy(String(value)) : check(() => copy(String(value)))));
      }
      details.append(actions);
      if (status === 'available') card.append(button('Apri cTrader', check(openBroker)));
      card.append(details);
      cards.push(card);
    }
    for (const [symbol,idea] of Object.entries(root.radar??{})) {
      if (!['forming','confirmed'].includes(idea.state) || !(idea.observedAt<=now && now-idea.observedAt<300000) ||
          !isCurrent({instrument:symbol,frame:idea.frame??idea.setup?.frame}) ||
          ordered.some(item=>item.instrument===symbol && item.observedAt>=idea.observedAt)) continue;
      const row=make('article','');
      row.className='prof-card';
      row.append(make('strong',symbol+' · '+(idea.state==='forming'?'In formazione':'Setup tecnico')),
        make('p',strategyLabel(idea.setup?.strategyId,idea.setup?.name)+' · '+date(idea.observedAt)+' · Nessun ingresso'));
      cards.push(row);
    }
    target.replaceChildren(...(cards.length ? cards : [make('p', 'NO TRADE · Nessun segnale BUY o SELL registrato per questa fonte.')]));
    if (focused) {
      const match = cards.find(card => card.dataset.signal === focused.signal);
      const item = [...(match?.querySelectorAll('button') ?? [])].find(button => button.textContent === focused.name);
      (item ?? match?.querySelector('summary'))?.focus({ preventScroll: true });
    }
  }

  return { account, catalog, signals, watchlist };
}
