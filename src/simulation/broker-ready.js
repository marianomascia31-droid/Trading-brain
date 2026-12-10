import { brokerPhaseLabels } from '../broker/client.js';

function pause(duration, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(finish, duration);
    const abort = () => finish(signal.reason);
    function finish(error) {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    }
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

function waitForStatus(job, signal) {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
    job.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}

export async function connectSimulationBroker(broker, signal, notify, sleep = pause) {
  const phased = typeof broker.client?.health === 'function';
  if (phased) {
    const wakeAttempts = 5;
    for (let attempt = 1; attempt <= wakeAttempts; attempt++) {
      signal.throwIfAborted();
      notify(brokerPhaseLabels.gateway + ' · tentativo ' + attempt + '/' + wakeAttempts);
      try { await broker.client.health(signal); break; }
      catch (error) {
        signal.throwIfAborted();
        if (error.status === 404) throw new Error('Endpoint di risveglio Render non disponibile su questa installazione.');
        if (attempt === wakeAttempts) throw new Error(brokerPhaseLabels.gateway + ' · servizio non raggiungibile dopo ' + wakeAttempts + ' tentativi.');
        await sleep(1000 * 2 ** (attempt - 1), signal);
      }
    }
  }
  const authSignal = phased ? AbortSignal.any([signal, AbortSignal.timeout(105_000)]) : signal;
  let selected = false, previousPhase = 'vault', status;
  const attempts = phased ? 18 : 4;
  try {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      authSignal.throwIfAborted();
      notify((brokerPhaseLabels[previousPhase] ?? 'Ripristino sessione cTrader') + ' · verifica ' + attempt);
      status = await waitForStatus(broker.refresh(), authSignal);
      authSignal.throwIfAborted();
      previousPhase = status?.phase === 'backoff' ? status.failedPhase ?? 'websocket' : status?.phase ?? previousPhase;
      if (status?.needsAuthorization) throw new Error('Autorizzazione cTrader non recuperabile · apri Connessione broker.');
      if (status?.configured === false) throw new Error('Gateway cTrader non configurato per questa applicazione.');
      if (status?.connected && status.selected) return status.selected;
      const accounts = status?.accounts ?? [];
      if (!selected && status?.authorized && !status.selected && accounts.length && (!phased || status.connected)) {
        const preferred = accounts.find(row => row.id === broker.preferredAccount()) ?? (accounts.length === 1 ? accounts[0] : null);
        if (!preferred) throw new Error('Sono autorizzati più conti demo. Seleziona il conto in Connessione broker una volta.');
        await broker.client.select(preferred.id, authSignal);
        selected = true;
        continue;
      }
      if (status?.configured && !status.authorized && !status.error) throw new Error('Collega un conto demo in Connessione broker.');
      if (attempt === attempts) break;
      const backoff = Math.min(8000, 1000 * 2 ** (attempt - 1));
      await sleep(Math.max(backoff, (status?.retryAt ?? 0) - Date.now()), authSignal);
    }
  } catch (error) {
    if (signal.aborted || !authSignal.aborted) throw error;
  }
  const label = brokerPhaseLabels[previousPhase] ?? 'Autenticazione conto demo';
  throw new Error(label + ' · ripristino non completato' + (status?.error ? ' · ' + status.error : '.'));
}
