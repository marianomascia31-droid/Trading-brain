import { brokerPhaseLabels } from './client.js';
import { brokerCalendarLabel } from './calendar.js';

export function createBrokerPanel(panel, { client, onStatus, onSource, onSelect, onDisconnect, selectedInstrument }) {
  const $ = id => panel.querySelector('#' + id);
  const format = value => Number.isFinite(value) ? Number(value).toLocaleString('it-IT', { maximumFractionDigits: 8 }) : '—';
  let last, busy = false, details, accountListKey;
  function show() {
    $('broker-state').textContent = !last?.configured ? 'Backend cTrader non configurato' : last.needsAuthorization ? 'Ricollega il conto cTrader' : last.connected ?
      (last.selected ? 'Conto demo connesso · sola lettura' : 'Seleziona un conto demo') :
      (last.retryAt || last.authorized ? 'Riconnessione automatica in corso' : 'Connessione demo assente');
    $('broker-account-info').textContent = last?.account ?
      'Saldo ' + format(last.account.balance) + ' · Equity stimata ' + format(last.account.equity) + ' ' + (last.account.currency ?? '') : '';
    const symbol = selectedInstrument(), quote = last?.quotes?.[symbol];
    const calendar = last?.symbols?.[symbol];
    $('broker-diagnostics').textContent = [brokerPhaseLabels[last?.failedPhase ?? last?.phase], last?.error, last?.configured && (last.persistent ?
      'Sessione persistente lato server' : 'Sessione temporanea · archivio persistente non configurato'), last?.selected && calendar ?
      brokerCalendarLabel({ brokerCalendar: calendar.calendar, brokerCalendarInfo: calendar.calendarInfo }) : null].filter(Boolean).join(' · ');
    const spec = details?.symbol === symbol ? details.value : last?.symbols?.[symbol];
    $('broker-prices').textContent = quote?.at ?
      'Bid ' + format(quote.bid) + ' · Ask ' + format(quote.ask) + ' · Spread ' + format(quote.spread) +
      (Date.now() - quote.at > 15_000 ? ' · obsoleto' : '') + ' · latenza stimata ' + quote.latencyMs + ' ms · ' +
      new Date(quote.at).toLocaleTimeString('it-IT') : '';
    $('broker-spec-info').textContent = spec ?
      'Contratto ' + format(spec.contractSize) + ' · Lotto min. ' + format(spec.minLot) + ' · Incremento ' + format(spec.lotStep) +
      ' · Tick teorico ' + format(spec.tickSize) + ' · Leva conto ' + format(spec.accountLeverage ?? last?.account?.leverage) +
      (spec.commission ? ' · Commissione cTrader ' + spec.commission.type + ' · tariffa nel formato Open API ' + format(spec.commission.rawRate) : '') +
      (spec.indicativeMargin ? ' · Margine indicativo per ' + spec.indicativeMargin.lots + ' lotti, BUY ' +
        format(spec.indicativeMargin.buy) + ' / SELL ' + format(spec.indicativeMargin.sell) + ' ' + (spec.indicativeMargin.currency ?? '') : '') +
      (spec.tiers?.length ? ' · Scaglioni leva ' + spec.tiers.map(row => format(row.usdUpTo) + ' USD a 1:' + row.leverage).join(', ') : '') : '';
    const accounts = last?.accounts ?? [], select = $('broker-account');
    const chosen = select.value;
    const accountList = JSON.stringify(accounts);
    if (accountListKey !== accountList) {
      accountListKey = accountList;
      select.replaceChildren(new Option('Seleziona un conto demo', ''),
        ...accounts.map(row => new Option(row.broker + (row.login ? ' · ' + row.login : ''), row.id)));
    }
    select.value = String(last?.selected ?? chosen);
    if (select.selectedIndex < 0) select.value = '';
    select.disabled = busy || !accounts.length;
    $('broker-connect').disabled = busy || last?.configured !== true || last?.authorized;
    $('broker-disconnect').disabled = busy || !last?.authorized;
    $('broker-spec').disabled = busy || !spec || !last?.connected;
    const source = $('broker-source');
    source.querySelector('[value=ctrader]').disabled = !last?.selected && source.value !== 'ctrader';
  }
  let refreshJob, retryAfter=0, failures=0;
  function refresh() {
    if (refreshJob) return refreshJob;
    if (busy || Date.now()<retryAfter) return Promise.resolve(last);
    refreshJob = readStatus().finally(() => { refreshJob = null; });
    return refreshJob;
  }
  async function readStatus() {
    busy = true;
    try {
      last = await client.status();
      failures=retryAfter=0;
    } catch (error) {
      if (error.status === 404) last = { configured: false };
      else if (error.code === 'BROKER_STORE') last = { ...last, configured: true, persistent: true, authorized: true, connected: false, quotes: {}, phase: error.phase, error: error.message };
      else if (error.code === 'BROKER_REAUTH') last = { ...last, authorized: false, needsAuthorization: true, connected: false, quotes: {}, phase: error.phase, error: error.message };
      else last = { ...last, connected: false, quotes: {}, phase: error.phase, error: error.message };
      retryAfter=Math.max(error.retryAt||0, Date.now()+Math.min(30000,1500*2**Math.min(failures++,5)));
    } finally { busy=false; }
    // Rendering failures must never invalidate a successful OAuth status.
    try { onStatus(last); show(); }
    catch { $('broker-diagnostics').textContent='Errore di aggiornamento locale. Nuova lettura al prossimo ciclo.'; }
    return last;
  }
  async function action(run) {
    if (busy) return;
    busy = true;
    try { await run(); }
    catch (error) { last = { ...last, error: error.message }; return; }
    finally { busy = false; show(); }
    await refresh();
  }
  $('broker-connect').onclick = () => action(async () => { location.assign(await client.connect()); });
  $('broker-account').onchange = () => action(async () => {
    const id = Number($('broker-account').value);
    if (id > 0) { await client.select(id); details = null; await onSelect(); }
  });
  $('broker-disconnect').onclick = () => action(async () => { await client.disconnect(); details = null; await onDisconnect(); });
  $('broker-source').onchange = async () => {
    try { await onSource($('broker-source').value); }
    catch (error) { last = { ...last, error: error.message }; show(); }
  };
  $('broker-spec').onclick = () => action(async () => {
    const symbol = selectedInstrument(); details = { symbol, value: await client.specification(symbol) };
  });
  return { refresh, draw: show, setSource: value => { $('broker-source').value = value; } };
}
