import { androidShell, nativeAlerts } from './android-platform.js';
import { openHistoryCache } from './simulation/history-cache.js';
import { localAlertAdapter } from './live/alerts.js';
import { openStore } from './storage.js';

export const STORAGE_NAMES = Object.freeze({
  preview: { database: 'trading-brain-v33-preview', key: 'td_key_preview' },
  standalone: { database: 'trading-brain-v31', key: 'td_key' }
});

// A future APK shell may provide these ports explicitly from its own entry point.
export function createBrowserPlatform(scope, browser = globalThis) {
  const { database, key } = STORAGE_NAMES[scope];
  return {
    openState: () => openStore(browser.indexedDB, database),
    openHistory: () => openHistoryCache(browser.indexedDB, database + '-history'),
    openBrokerState: account => openStore(browser.indexedDB, database + '-ctrader-demo-' + account),
    openBrokerHistory: account => openHistoryCache(browser.indexedDB, database + '-ctrader-demo-' + account + '-history'),
    readKey() { try { return browser.localStorage.getItem(key) ?? ''; } catch { return ''; } },
    writeKey(value) {
      if (value) browser.localStorage.setItem(key, value);
      else browser.localStorage.removeItem(key);
    },
    readMarketSource() {
      try {
        const value = JSON.parse(browser.localStorage.getItem(database + '-market-source'));
        if (value?.source === 'ctrader' && Number.isSafeInteger(value.account) && value.account > 0) return value;
      } catch { /* Older installations start on Twelve Data. */ }
      return { source: 'twelve', account: null };
    },
    writeMarketSource(source, account) {
      browser.localStorage.setItem(database + '-market-source', JSON.stringify({ source, account }));
    },
    online: () => browser.navigator.onLine,
    visible: () => !browser.document.hidden,
    alerts: androidShell ? nativeAlerts : localAlertAdapter(browser),
    lifecycle({ pause, resume, offline }) {
      const shown = event => { if (event.persisted) resume(); };
      const visibility = () => { if (browser.document.hidden) pause(); else resume(); };
      browser.addEventListener('pageshow', shown);
      browser.document.addEventListener('visibilitychange', visibility);
      browser.addEventListener('online', resume);
      browser.addEventListener('offline', offline);
      return () => {
        browser.removeEventListener('pageshow', shown);
        browser.document.removeEventListener('visibilitychange', visibility);
        browser.removeEventListener('online', resume);
        browser.removeEventListener('offline', offline);
      };
    },
    async registerUpdates(onWaiting) {
      if (androidShell) return null;
      const worker = browser.navigator.serviceWorker;
      if (!browser.isSecureContext || !worker) return null;
      const registration = await worker.register('./sw.js', { scope: './', updateViaCache: 'none' });
      function showWaiting() { if (registration.waiting && worker.controller) onWaiting?.(registration); }
      registration.addEventListener('updatefound', () => {
        registration.installing?.addEventListener('statechange', showWaiting);
      });
      let lastCheck = 0;
      const checkOnReturn = () => {
        if (browser.document.hidden || !browser.navigator.onLine || Date.now() - lastCheck < 60_000) return;
        lastCheck = Date.now();
        void registration.update().then(showWaiting).catch(() => {});
      };
      browser.addEventListener('online', checkOnReturn);
      browser.addEventListener('pageshow', checkOnReturn);
      browser.document.addEventListener('visibilitychange', checkOnReturn);
      browser.setInterval?.(checkOnReturn, 15 * 60_000);
      showWaiting();
      void checkOnReturn();
      return registration;
    },
    async applyUpdate(registration) {
      if (!registration) return false;
      if (!registration.waiting) await registration.update();
      const installing = registration.installing;
      if (installing && !registration.waiting) {
        await new Promise((resolve, reject) => {
          const finish = error => {
            clearTimeout(timer);
            installing.removeEventListener('statechange', onState);
            if (error) reject(error); else resolve();
          };
          const onState = () => {
            if (installing.state === 'redundant') finish(new Error('Installazione aggiornamento non riuscita'));
            else if (['installed', 'activating', 'activated'].includes(installing.state)) finish();
          };
          const timer = setTimeout(() => finish(new Error('Installazione aggiornamento in attesa')), 20_000);
          installing.addEventListener('statechange', onState);
          onState();
        });
      }
      const waiting = registration.waiting;
      if (!waiting) return false;
      const worker = browser.navigator.serviceWorker;
      await new Promise((resolve, reject) => {
        const finish = error => {
          clearTimeout(timer);
          worker.removeEventListener('controllerchange', onController);
          if (error) reject(error); else resolve();
        };
        const onController = () => { if (worker.controller) finish(); };
        const timer = setTimeout(() => finish(new Error('Attivazione aggiornamento in attesa')), 15_000);
        worker.addEventListener('controllerchange', onController);
        waiting.postMessage({ type: 'activate-release' });
      });
      browser.location.reload();
      return true;
    }
  };
}
