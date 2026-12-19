import { strategyLabel, strategyReason } from '../strategies/names.js';
import { dayKey } from '../capital/daily.js';

export const ALERT_TYPES = {
  brokerChange:'Posizione demo aggiornata', brokerOpen:'Apertura Pepperstone confermata', brokerClose:'Chiusura Pepperstone riconciliata', brokerStop:'STOP LOSS Pepperstone confermato', brokerTarget:'TAKE PROFIT Pepperstone confermato', brokerConnection:'Connessione Pepperstone',
  test: 'Notifica di prova', available: 'Ingresso valutabile', expired: 'Segnale scaduto', outside: 'Prezzo fuori dall’intervallo',
  buy: 'Segnale BUY', sell: 'Segnale SELL', close: 'CHIUDI', stop: 'STOP LOSS',
  entry:'Ingresso paper', connection:'Connessione ripristinata', halt:'Arresto ingressi',
  target: 'TAKE PROFIT', macro: 'Evento macro imminente', forming: 'Setup in formazione', invalidated: 'SEGNALE INVALIDATO',
  goal: 'Obiettivo giornaliero raggiunto', loss: 'Limite di perdita raggiunto', feed: 'Feed obsoleto o non disponibile'
};

export function alertSettings(options = {}) {
  const types = [...new Set(options.types ?? ['buy', 'sell', 'entry', 'close', 'stop', 'target', 'invalidated', 'brokerOpen', 'brokerClose','brokerChange', 'brokerStop', 'brokerTarget', 'brokerConnection', 'goal', 'loss', 'feed'])];
  if (types.some(type => !Object.hasOwn(ALERT_TYPES, type) || type === 'test')) throw new RangeError('Tipo di avviso non valido');
  return { types, local: Boolean(options.local) };
}

function archive(root) {
  return root.liveAlerts ??= { events: [], states: {}, delivered: [] };
}

export function recordAlert(root, event) {
  const preferences = alertSettings(root.alertPreferences);
  const type = event.types.find(key => preferences.types.includes(key));
  if (!type) return null;
  const book = archive(root);
  if (book.events.some(item => item.id === event.id) || book.delivered.includes(event.id)) return null;
  const item = { ...event, type, local: preferences.local };
  book.events.unshift(item);
  book.events.length = Math.min(book.events.length, 250);
  return item;
}

export function tradeAlert(root, signal, position, estimate) {
  const closing = signal.type === 'CLOSE';
  const types = closing ? [
    ...(signal.reason.startsWith('STOP') && signal.reason !== 'STOP_OUT' ? ['stop'] : signal.reason.startsWith('TARGET') ? ['target'] : []), 'close'
  ] : [signal.type.toLowerCase()];
  const entry = closing ? root.signals.findLast(mark => mark.positionId === position.id && mark.type !== 'CLOSE') : signal;
  const plan = position.risk ?? signal.risk;
  const reference = position.reference ?? entry?.reference ?? null;
  return recordAlert(root, { id: signal.id, positionId: position.id, types, at: signal.observedAt, instrument: signal.instrument,
    frame: signal.frame, direction: closing ? position.direction > 0 ? 'BUY' : 'SELL' : signal.type, strategy: position.setup?.name ?? 'Baseline V2', reference,
    stop: position.stop ?? plan?.stop ?? (reference == null || !position.atr ? null : reference - 1.5 * position.direction * position.atr),
    target: position.target ?? plan?.target ?? (reference == null || !position.atr ? null : reference + 3 * position.direction * position.atr),
    score: entry?.score ?? null, risk:signal.manual?.brokerSized ? signal.manual.risk : position.capitalPlan?.initialRisk ?? estimate?.initialRisk ?? null,
    riskUnit: 'EUR', riskReason: signal.manual?.brokerSized ? signal.manual.issue : estimate?.reason ?? null, theoretical: !position.entry,
    exit: signal.execution ?? null, reason: signal.reason });
}

export function radarAlerts(root, instrument, observation) {
  const book = archive(root);
  const key = 'radar|' + instrument;
  const candidates = observation.candidates ?? (observation.state === 'forming' ? [observation.setup] : []);
  const previous = new Set(Array.isArray(book.states[key]) ? book.states[key] : []);
  const current = [];
  for (const idea of candidates) {
    const identity = [idea.strategyId, idea.frame, idea.direction].join('|');
    current.push(identity);
    if (!previous.has(identity)) recordAlert(root, {
      id: key + '|forming|' + identity + '|' + observation.candleCloseAt, types: ['forming'],
      at: observation.observedAt, instrument, frame: idea.frame, strategy: idea.name,
      reference: idea.reference, score: idea.score ?? null, reason: idea.waiting, theoretical: true
    });
  }
  book.states[key] = current;
  if (observation.state === 'invalidated') recordAlert(root, {
    id: key + '|invalidated|' + observation.candleCloseAt, types: ['invalidated'], at: observation.observedAt, instrument,
    frame: observation.frame, strategy: observation.setup?.name, reference: observation.setup?.reference,
    reason: observation.reason, theoretical: true
  });
}

export function feedAlert(root, instrument, frame, state, reason, at) {
  const book = archive(root), key = 'feed|' + instrument + '|' + frame;
  const down = state === 'degraded' || state === 'unavailable';
  const wasDown = book.states[key] === true;
  book.states[key] = down;
  if (down && !wasDown) recordAlert(root, {
    id: key + '|' + at, types: ['feed'], instrument, frame, reason, at
  });
}

export function dailyAlerts(root, at) {
  const paper = root.paperCapital;
  const day = paper?.book.days[dayKey(at)];
  if (!day) return;
  const { target, lossLimit } = paper.settings.daily;
  for (const [type, reached] of [['goal', target > 0 && day.highest >= target], ['loss', lossLimit > 0 && day.lowest <= -lossLimit]]) {
    if (reached) recordAlert(root, { id: 'daily|' + day.day + '|' + type, types: [type], at,
      reason: 'Netto realizzato ' + day.net.toFixed(2) + ' €' });
  }
}

export function claimLocalAlerts(root, now, maxAge = 360_000) {
  if (!alertSettings(root.alertPreferences).local || !root.liveAlerts) return [];
  const book = root.liveAlerts;
  const delivered = new Set(book.delivered);
  const events = book.events.filter(event => event.local && !delivered.has(event.id) && event.at <= now && now - event.at <= maxAge);
  book.delivered = [...book.delivered, ...events.map(event => event.id)].slice(-1000);
  return events.reverse();
}

export function alertText(event, date = value => new Date(value).toLocaleString('it-IT')) {
  const action = event.type === 'entry' && event.direction ? 'APRI ' + event.direction : event.type === 'close' && event.direction ?
    'CHIUDI ' + event.direction : ALERT_TYPES[event.type] ?? 'Avviso Trading Brain';
  const title = action + (event.type === 'entry' ? ' · Paper' : '') + (event.instrument ? ' · ' + event.instrument : '') +
    (event.direction && !action.includes(event.direction) ? ' · ' + event.direction : '');
  const price = value => value == null ? '—' : Number(value.toPrecision(10)).toString();
  const body = [
    strategyLabel(event.strategy), event.frame, date(event.at),
    ...(event.reference == null ? [] : ['Rif. ' + price(event.reference), 'SL ' + price(event.stop),
      'TP ' + price(event.target), 'Score tecnico ' + (event.score ?? '—') + '/100',
      'Rischio teorico ' + (event.risk == null ? 'da calcolare' : event.risk.toFixed(2) + ' €'),
      event.theoretical ? 'Livelli teorici al riferimento' : null]),
    event.exit == null ? null : 'Uscita ' + price(event.exit), strategyReason(event.reason), event.riskReason
  ].filter(Boolean).join(' · ');
  return { title, body };
}

export function alertRoute(type) {
  if (type === 'macro') return 'macro';
  if (['brokerOpen','brokerClose','brokerChange','brokerStop','brokerTarget'].includes(type)) return 'monitor';
  if (['connection', 'brokerConnection', 'feed'].includes(type)) return 'connection';
  if (['halt', 'loss', 'goal'].includes(type)) return 'capital';
  return type === 'test' ? 'notifications' : 'signals';
}

export function localAlertAdapter(browser = globalThis) {
  return {
    id: 'local',
    available: () => browser.Notification?.permission === 'granted',
    async send(event) {
      const { title, body } = alertText(event);
      const registration = await browser.navigator?.serviceWorker?.getRegistration();
      if (registration?.active) await registration.showNotification(title, {
        body, tag: event.id, ...(registration.scope ? { icon: new URL('./icons/icon-192.png', registration.scope).href } : {})
      });
      else new browser.Notification(title, { body, tag: event.id });
    }
  };
}

// A server can implement publish without exposing VAPID private keys or a Telegram bot token to the browser.
export function remoteAlertAdapter(id, publish) {
  if (!['web-push', 'telegram'].includes(id)) throw new RangeError('Adattatore avvisi non valido');
  return { id, available: () => typeof publish === 'function', async send(event) {
    if (!publish) throw new Error('Richiede un backend di monitoraggio e consegna');
    return publish({ ...event, ...alertText(event) });
  } };
}
