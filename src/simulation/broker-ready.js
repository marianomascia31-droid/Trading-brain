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

export async function connectSimulationBroker(broker, signal, notify, sleep = pause) {
  let selected = false;
  for (let attempt = 1; attempt <= 4; attempt++) {
    signal.throwIfAborted();
    notify(attempt === 1 ? 'Ripristino sessione cTrader' : 'Riconnessione cTrader · tentativo ' + attempt + '/4');
    const status = await broker.refresh();
    signal.throwIfAborted();
    if (status?.needsAuthorization) throw new Error('Autorizzazione cTrader non recuperabile · apri Connessione broker.');
    if (status?.configured === false) throw new Error('Gateway cTrader non configurato per questa applicazione.');
    if (status?.connected && status.selected) return status.selected;
    const accounts = status?.accounts ?? [];
    if (!selected && status?.authorized && !status.selected && accounts.length) {
      const preferred = accounts.find(row => row.id === broker.preferredAccount()) ?? (accounts.length === 1 ? accounts[0] : null);
      if (!preferred) throw new Error('Sono autorizzati più conti demo. Seleziona il conto in Connessione broker una volta.');
      await broker.client.select(preferred.id);
      selected = true;
      continue;
    }
    if (status?.configured && !status.authorized && !status.error) throw new Error('Collega un conto demo in Connessione broker.');
    if (attempt === 4) throw new Error(status?.error ?? 'Il gateway cTrader non ha ancora ripristinato il conto demo. Riprova.');
    await sleep(Math.max(1000 * 2 ** (attempt - 1), (status?.retryAt ?? 0) - Date.now()), signal);
  }
  throw new Error('Conto demo cTrader indisponibile.');
}
