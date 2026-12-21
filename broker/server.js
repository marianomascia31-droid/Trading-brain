import http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exchangeToken, createDemoSession } from './session.js';
import { integer, SYMBOLS } from './model.js';
import { PERIODS } from './protocol.js';
import { macroFeed } from './macro.js';
import { createMonitor } from './monitor.js';
import { demoAuthorization } from './demo-oms.js';
import { createSessionVault, reauthorization, SESSION_SECONDS } from './vault.js';

const PREFIX = '/api/broker/';
const nonce = () => randomBytes(32).toString('base64url');
const same = (left, right) => typeof left === 'string' && typeof right === 'string' &&
  left.length === right.length && Buffer.byteLength(left) === Buffer.byteLength(right) &&
  timingSafeEqual(Buffer.from(left), Buffer.from(right));
const THIRTY_MINUTES = 1_800_000;
const STORE_CHECK = 30_000, COOKIE_RENEWAL = 86_400_000;
const appRoot = fileURLToPath(new URL('../', import.meta.url));

export class BrokerConfigurationError extends Error {}

export function readSettings(env = process.env) {
  const enabled = env.CTRADER_ENABLED?.trim() ?? 'true';
  if (!['true', 'false'].includes(enabled)) throw new BrokerConfigurationError('CTRADER_ENABLED deve essere true o false');
  if (enabled === 'false') return { enabled: false };

  const originValue = env.CTRADER_APP_ORIGIN?.trim() || env.RENDER_EXTERNAL_URL?.trim();
  let origin;
  try { origin = new URL(originValue); }
  catch { throw new BrokerConfigurationError('CTRADER_APP_ORIGIN o RENDER_EXTERNAL_URL mancante o non valido'); }
  if (!(origin.protocol === 'https:' || origin.protocol === 'http:' && ['localhost','127.0.0.1'].includes(origin.hostname)) ||
      origin.pathname !== '/' || origin.search || origin.hash || origin.username || origin.password) {
    throw new BrokerConfigurationError('L’origine cTrader deve essere HTTPS, tranne in sviluppo locale, e senza percorso o credenziali');
  }
  const allowed = new Set((env.CTRADER_DEMO_ACCOUNTS ?? '').split(',').map(value => integer(value.trim())).filter(value => value > 0));
  if (!env.CTRADER_CLIENT_ID?.trim() || !env.CTRADER_CLIENT_SECRET?.trim() || !allowed.size) {
    throw new BrokerConfigurationError('Configurazione cTrader incompleta. Verifica CTRADER_CLIENT_ID, CTRADER_CLIENT_SECRET e CTRADER_DEMO_ACCOUNTS');
  }
  let symbols;
  try { symbols = JSON.parse(env.CTRADER_SYMBOLS ?? '{}'); }
  catch { throw new BrokerConfigurationError('CTRADER_SYMBOLS deve contenere JSON valido'); }
  if (!symbols || Array.isArray(symbols) || typeof symbols !== 'object' || Object.entries(symbols).some(([key, value]) => !Object.hasOwn(SYMBOLS, key) ||
      typeof value !== 'string' || value.length > 60)) throw new BrokerConfigurationError('Mapping CTRADER_SYMBOLS non valido');
  const url = env.CTRADER_VAULT_URL?.trim(), token = env.CTRADER_VAULT_TOKEN?.trim();
  const secret = env.CTRADER_VAULT_KEY?.trim();
  let persistence;
  if (url || token || secret) {
    let endpoint;
    try { endpoint = new URL(url); } catch { throw new BrokerConfigurationError('CTRADER_VAULT_URL non valido'); }
    // Keep the original Base64URL key bytes. Render's generated secret provides
    // raw ASCII input to the same HKDF, which derives the vault's two keys.
    const key = /^[A-Za-z0-9]{32}$/.test(secret ?? '') ? Buffer.from(secret, 'ascii') :
      /^[A-Za-z0-9_-]{43}$/.test(secret ?? '') ? Buffer.from(secret, 'base64url') : null;
    if (endpoint.protocol !== 'https:' || !endpoint.hostname.endsWith('.upstash.io') || endpoint.port ||
        endpoint.username || endpoint.password || endpoint.pathname !== '/' || endpoint.search || endpoint.hash ||
        !token || key?.length !== 32) {
      throw new BrokerConfigurationError('Configura URL HTTPS Upstash, token REST e CTRADER_VAULT_KEY casuale: 32 caratteri alfanumerici oppure 43 caratteri Base64URL');
    }
    const namespace = createHash('sha256').update(origin.origin + '|' + env.CTRADER_CLIENT_ID).digest('hex').slice(0, 32);
    persistence = { url: endpoint.origin, token, key, namespace };
  }
  const tokenBot=env.TB_TELEGRAM_BOT_TOKEN?.trim(), chat=env.TB_TELEGRAM_CHAT_ID?.trim();
  const telegram=/^\d+:[\w-]{25,}$/.test(tokenBot??'') && /^[1-9]\d{3,18}$/.test(chat??'') ? {token:tokenBot,chat} : null;
  const executionFlag = env.CTRADER_EXECUTION_ENABLED?.trim() ?? 'false';
  const executionAccount = integer(env.CTRADER_EXECUTION_ACCOUNT?.trim());
  if (!['false','true'].includes(executionFlag) ||
      executionFlag==='true' && !(persistence && origin.protocol==='https:' && allowed.has(executionAccount))) {
    throw new BrokerConfigurationError('Trasporto demo richiede HTTPS, vault e CTRADER_EXECUTION_ACCOUNT nella allowlist');
  }
  return { origin: origin.origin, secure: origin.protocol === 'https:', redirect: origin.origin + PREFIX + 'callback', enabled: true,
    clientId: env.CTRADER_CLIENT_ID, clientSecret: env.CTRADER_CLIENT_SECRET, allowed, symbols, telegram, selective:env.TB_TELEGRAM_STRATEGY==='selective', executionEnabled:false, executionAccount, ...(persistence ? { persistence } : {}) };
}

export function createBrokerServer(settings, { fetcher = globalThis.fetch, sessionFactory = createDemoSession, root = appRoot,
  vault = settings.persistence ? createSessionVault(settings.persistence) : null,
  diagnostic = process.env.RENDER === 'true' ? event => console.info(JSON.stringify({ component: 'broker', ...event })) : () => {}
} = {}) {
  const requestOrigin = settings.origin ?? 'http://localhost';
  const pending = new Map();
  let active;
  const restored = new Map(), restoring = new Map();
  const cookiePrefix = settings.secure ? '__Host-' : '';
  const sessionCookie = cookiePrefix + 'tb_broker', oauthCookie = cookiePrefix + 'tb_oauth';
  const cookie = (key, value, seconds) => key + '=' + value + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + seconds +
    (settings.secure ? '; Secure' : '');
  function json(response, status, value, extra = {}) {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...extra });
    response.end(JSON.stringify(value));
  }
  function redirect(response, location, cookies = []) {
    response.writeHead(303, { Location: location, 'Set-Cookie': cookies });
    response.end();
  }
  const cookieValue = (req, key) => (req.headers.cookie ?? '').split('; ').find(item => item.startsWith(key + '='))?.slice(key.length + 1);
  function durableSession(id, record) {
    // Keep an uncommitted rotation in RAM so retrying the storage write never consumes another token.
    let rotation;
    const session = sessionFactory(settings, record.tokens, {
      fetcher, selected: record.selected, tradingAccount:record.tradingAccount, diagnostic,
      refresh: async previous => {
        let revoked = false;
        const current = await vault.update(id, async saved => {
          if (saved.needsAuthorization) throw reauthorization();
          if (saved.tokens.access !== previous.access) { rotation = null; return saved; }
          try {
            rotation ??= await exchangeToken(settings, { grant_type: 'refresh_token', refresh_token: saved.tokens.refresh }, fetcher);
            return { ...saved, tokens: rotation };
          } catch (error) {
            if (error.code !== 'BROKER_REAUTH') throw error;
            revoked = true;
            return { selected: saved.selected, needsAuthorization: true };
          }
        });
        rotation = null;
        if (revoked || current.needsAuthorization) throw reauthorization();
        return current.tokens;
      },
      rememberAccount: selected => vault.update(id, saved => ({ ...saved, selected }))
    });
    return { id, tradingAccount:record.tradingAccount, expires: Date.now() + THIRTY_MINUTES, verifiedAt: Date.now(), cookieAt: 0, demo: session };
  }
  async function authenticatedSession(req) {
    const value = cookieValue(req, sessionCookie);
    if (!vault) return active && same(value, active.id) ? active : null;
    const id = vault.browserId(value);
    if (!id) return null;
    return restoreSession(id);
  }
  async function restoreSession(id) {
    const current = restored.get(id);
    if (current && Date.now() - current.verifiedAt < STORE_CHECK) return current;
    if (!restoring.has(id)) {
      const started = Date.now();
      const loading = vault.read(id).then(record => {
        if (!current || !record) diagnostic({ phase: 'vault', outcome: record ? 'restored' : 'absent', ms: Date.now() - started });
        if (!record || record.needsAuthorization) {
          current?.demo.close();
          restored.delete(id);
          return null;
        }
        const next = current ?? durableSession(id, record);
        next.verifiedAt = Date.now();
        restored.set(id, next);
        return next;
      }, error => {
        diagnostic({ phase: 'vault', outcome: 'failure', ms: Date.now() - started });
        throw error;
      }).finally(() => restoring.delete(id));
      restoring.set(id, loading);
    }
    return restoring.get(id);
  }
  function cleanup() {
    const now = Date.now();
    for (const [key, entry] of pending) if (entry.expires < now) pending.delete(key);
    if (active && active.expires < now) { active.demo.close(); active = null; }
    for (const [id, session] of restored) {
      if (session.expires >= now) continue;
      session.demo.close();
      restored.delete(id);
    }
  }
  const readMacro = macroFeed();
  const monitor=createMonitor({vault,selective:settings.selective,account:settings.executionAccount,telegram:settings.telegram,
    session:async id=>{
      const session=await restoreSession(id);
      if(session) session.expires=Date.now()+THIRTY_MINUTES;
      return session;
    }});
  const watch=monitor.enabled ? setInterval(monitor.tick,30000) : null;
  watch?.unref();
  const sweep = setInterval(cleanup, 30_000);
  sweep.unref();
  const server = http.createServer(async (req, res) => {
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    let url;
    try { url = new URL(req.url, requestOrigin); }
    catch { json(res, 400, { error: 'Richiesta non valida' }); return; }
    if (url.origin !== requestOrigin) { json(res, 400, { error: 'Richiesta non valida' }); return; }
    let phase = 'gateway';
    let feedOperation;
    try {
      if (url.pathname === '/healthz' && ['GET', 'HEAD'].includes(req.method)) {
        json(res, 200, { ok: true }, { 'Cache-Control': 'no-store' });
        return;
      }
      if (url.pathname === '/api/demo/status' && req.method === 'GET') {
        json(res,200,{readOnly:true,executionEnabled:false},{'Cache-Control':'no-store'});
        return;
      }
      if (url.pathname === '/api/intelligence/macro' && req.method === 'GET') {
        json(res, 200, await readMacro(), { 'Cache-Control': 'no-store' });
        return;
      }
      // Includes legacy clients and pre-existing trading grants.
      if (url.pathname.startsWith(PREFIX+'demo-') || url.pathname.startsWith('/demo-collaudo')) {
        json(res,403,{error:'Trading Brain in sola lettura. Usa cTrader per gestire gli ordini.'});
        return;
      }
      if (!url.pathname.startsWith(PREFIX)) {
        const path = url.pathname === '/' ? '/index.html' : url.pathname;
        if (req.method !== 'GET' || !/^\/(?:index\.html|mobile\.css|manifest\.webmanifest|sw\.js|pwa-assets\.js|icons\/[\w-]+\.png|src\/(?:[\w-]+\/)*[\w-]+\.js)$/.test(path)) {
          json(res, 404, { error: 'Pagina non disponibile' }); return;
        }
        const file = resolve(root, '.' + path);
        if (!file.startsWith(resolve(root) + sep)) { json(res, 404, { error: 'Pagina non disponibile' }); return; }
        const type = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.png': 'image/png', '.webmanifest': 'application/manifest+json' }[extname(file)];
        const body = await readFile(file);
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
        res.end(body);
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      const action = url.pathname.slice(PREFIX.length);
      if (!settings.enabled) {
        if (action === 'status' && req.method === 'GET') json(res, 200, { configured: false, connected: false, authorized: false });
        else json(res, 503, { error: 'Connessione cTrader disattivata' });
        return;
      }
      cleanup();

      if (req.method === 'POST' && req.headers.origin !== settings.origin) { json(res, 403, { error: 'Origine non autorizzata' }); return; }

      if (action === 'connect' && req.method === 'POST') {
        const existing = vault ? await authenticatedSession(req) : active;
        const connected = existing && !(vault && (await existing.demo.status()).needsAuthorization);
        if (connected || pending.size >= 24) { json(res, 409, { error: 'Disconnetti la sessione demo attiva prima di collegarne una nuova' }); return; }
        const state = nonce();
        pending.set(state, { expires:Date.now() + 300_000 });
        const authorize = new URL('https://id.ctrader.com/my/settings/openapi/grantingaccess/');
        authorize.search = new URLSearchParams({ client_id: settings.clientId, redirect_uri: settings.redirect,
          scope: 'accounts', product: 'web', state }).toString();
        json(res, 200, { authorize: authorize.href }, { 'Set-Cookie': cookie(oauthCookie, state, 300) });
        return;
      }
      if (action === 'demo-authorize' && req.method === 'POST') {
        const session=await authenticatedSession(req);
        if (!settings.executionEnabled || !vault || !session || session.tradingAccount || pending.size>=24) {
          json(res,403,{error:'Upgrade OAuth demo non disponibile'}); return;
        }
        const status=await session.demo.status();
        if (!status.connected || status.selected!==settings.executionAccount ||
          !/^pepperstone(?:\b|_)/i.test(status.accounts?.find(row=>row.id===status.selected)?.broker ?? '')) {
          json(res,403,{error:'Seleziona il conto Pepperstone demo associato alla configurazione del gateway'}); return;
        }
        const state=nonce();
        pending.set(state,{expires:Date.now()+300000,tradingAccount:status.selected,id:session.id});
        diagnostic({ phase:'oauth', step:'grant-request', scope:'trading', outcome:'success' });
        json(res,200,{ authorize:demoAuthorization(settings,state) },{'Set-Cookie':cookie(oauthCookie,state,300)});
        return;
      }
      if (action === 'callback' && req.method === 'GET') {
        const state = url.searchParams.get('state'), code = url.searchParams.get('code');
        const clear = cookie(oauthCookie, '', 0);
        const upgrade = pending.get(state);
        const callbackIssue = !upgrade ? 'state-missing-or-expired'
          : !same(state, cookieValue(req, oauthCookie)) ? 'oauth-cookie-mismatch'
          : url.searchParams.has('error') ? 'provider-denied'
          : !code || code.length > 2048 ? 'invalid-code'
          : !vault && active ? 'session-already-active' : null;
        if (callbackIssue) {
          diagnostic({ phase:'oauth', step:'callback', outcome:'failure', reason:callbackIssue });
          redirect(res, '/?broker=denied', [clear]); return;
        }
        pending.delete(state);
        const scope = upgrade.tradingAccount ? 'trading' : 'accounts';
        let step = 'session-binding';
        try {
          let previous;
          if (upgrade.tradingAccount) {
            previous=await authenticatedSession(req);
            if (!settings.executionEnabled || !vault || previous?.id!==upgrade.id || previous.tradingAccount ||
                upgrade.tradingAccount!==settings.executionAccount) throw reauthorization();
          }
          step = 'token-exchange';
          const credentials = await exchangeToken(settings, { grant_type: 'authorization_code', code, redirect_uri: settings.redirect }, fetcher);
          diagnostic({ phase:'oauth', step, scope, outcome:'success' });
          if (!vault && active) { redirect(res, '/?broker=denied', [clear]); return; }
          if (upgrade.tradingAccount) {
            step = 'demo-account-verification';
            const verification=sessionFactory(settings,credentials,{fetcher,tradingAccount:upgrade.tradingAccount,diagnostic});
            try {
              const eligible=await verification.verify();
              if(eligible.length!==1 || eligible[0].id!==upgrade.tradingAccount || eligible[0].isLive!==false ||
                eligible[0].scope!=='trading') throw reauthorization();
            } finally { verification.close(); }
            diagnostic({ phase:'oauth', step, scope, outcome:'success' });
            step = 'vault-write';
            const record=await vault.update(upgrade.id,saved=>{
              if(saved.tradingAccount || saved.selected!==upgrade.tradingAccount || saved.needsAuthorization) throw reauthorization();
              return { ...saved,tokens:credentials,tradingAccount:upgrade.tradingAccount };
            });
            previous.demo.close();
            restored.set(upgrade.id,durableSession(upgrade.id,record));
            diagnostic({ phase:'oauth', step, scope, outcome:'success' });
            redirect(res,'/?broker=connected',[clear]);
            return;
          }
          const id = nonce();
          if (vault) {
            step = 'demo-account-verification';
            const verification = sessionFactory(settings, credentials, { fetcher });
            let selected;
            try {
              const eligible = await verification.verify();
              selected = eligible.length === 1 ? eligible[0].id : null;
            } finally { verification.close(); }
            const record = { tokens: credentials, selected };
            step = 'vault-write';
            await vault.create(id, record);
            restored.set(id, durableSession(id, record));
          } else active = { id, expires: Date.now() + THIRTY_MINUTES, demo: sessionFactory(settings, credentials, { fetcher }) };
          redirect(res, '/?broker=connected', [clear, cookie(sessionCookie, vault ? vault.browserCookie(id) : id,
            vault ? SESSION_SECONDS : 43_200)]);
        } catch (failure) {
          const code = ['BROKER_REAUTH','BROKER_OAUTH','BROKER_STORE','BROKER_ACCESS'].includes(failure.code) ? failure.code : 'BROKER_UNAVAILABLE';
          diagnostic({ phase:'oauth', step, scope, outcome:'failure', code, reason:failure.grantReason });
          redirect(res, '/?broker=denied', [clear]);
        }
        return;
      }
      phase = 'vault';
      const authenticated = await authenticatedSession(req);
      phase = action === 'status' || action === 'account' ? 'authorization' : 'data';
      if (action === 'status' && req.method === 'GET' && !authenticated) {
        json(res, 200, { configured: true, connected: false, authorized: false, ...(vault ? {
          persistent: true, needsAuthorization: Boolean(vault.browserId(cookieValue(req, sessionCookie)))
        } : {}) });
        return;
      }
      if (!authenticated) { json(res, 401, { code: 'BROKER_SESSION', error: 'Sessione demo da collegare' }); return; }
      authenticated.expires = Date.now() + THIRTY_MINUTES;
      const demo = authenticated.demo;
      if(action==='monitor' && ['GET','POST'].includes(req.method)) {
        const status=await demo.status({deferred:true});
        if (!monitor.enabled || status.selected!==settings.executionAccount) {
          json(res,200,{available:false});return;
        }
        try {
          json(res,200,await monitor.configure(authenticated.id,req.method==='POST'?url.searchParams:null,demo));
        } catch {json(res,503,{error:'Verifica account demo, calendario e disponibilità del monitor.'});}
        return;
      }
      if (action === 'status' && req.method === 'GET') {
        const deferred = req.headers.prefer === 'respond-async';
        const status = await demo.status({ deferred });
        let cookies;
        if (vault && !status.needsAuthorization && Date.now() - authenticated.cookieAt >= COOKIE_RENEWAL) {
          phase = 'vault';
          if (!await vault.touch(authenticated.id)) throw reauthorization();
          authenticated.cookieAt = Date.now();
          cookies = { 'Set-Cookie': cookie(sessionCookie, vault.browserCookie(authenticated.id), SESSION_SECONDS) };
        }
        json(res, 200, { configured: true, authorized: !status.needsAuthorization, ...status,
          ...(authenticated.tradingAccount && status.selected===authenticated.tradingAccount && status.connected ?
            { tradingAuthorized:false, executionEnabled:false, readOnly:true } : {}),
          ...(vault ? { persistent: true } : {}) }, cookies);
      } else if (action === 'disconnect' && req.method === 'POST') {
        if (vault) {
          await vault.update(authenticated.id, () => null);
          restored.delete(authenticated.id);
        } else active = null;
        demo.close();
        json(res, 200, { connected: false }, { 'Set-Cookie': cookie(sessionCookie, '', 0) });
      } else if (action === 'account' && req.method === 'POST') {
        const id = integer(url.searchParams.get('id'));
        if (!(id > 0)) { json(res, 400, { error: 'Conto demo non valido' }); return; }
        await demo.select(id);
        json(res, 200, { ok: true });
      } else if ((action === 'bars' || action === 'fx-history') && req.method === 'GET') {
        const symbol = url.searchParams.get('symbol'), frame = url.searchParams.get('frame');
        const now = Date.now(), limit = integer(url.searchParams.get('limit')), before = integer(url.searchParams.get('before')) ?? now;
        const from = integer(url.searchParams.get('from')) ?? undefined;
        const account = integer(url.searchParams.get('account'));
        const currency = url.searchParams.get('currency');
        const validSeries = action === 'bars' ? Object.hasOwn(SYMBOLS, symbol) && Object.hasOwn(PERIODS, frame) : /^[A-Z]{3}$/.test(currency ?? '');
        if (!validSeries || !(limit >= 1 && limit <= 5000) || !(account > 0) ||
            !(before > 0 && before <= now + 2000) || (from !== undefined && !(from >= 0 && from < before))) {
          json(res, 400, { error: 'Parametri storici demo non validi' }); return;
        }
        feedOperation = action === 'bars' ? { operation:action, frame } : { operation:action };
        const history = action === 'bars' ? await demo.history(symbol, frame, before, from, limit, account) :
          await demo.conversionHistory(currency, before, from, limit, account);
        if (action === 'bars' && frame === 'M5' && limit <= 300) {
          diagnostic({ phase:'data', ...feedOperation, outcome:'success',
            count:history.bars.length, lastBarAt:history.bars.at(-1)?.t });
        }
        json(res, 200, history);
      } else if (action === 'portfolio' && req.method === 'GET') {
        const account = integer(url.searchParams.get('account'));
        if (!(account > 0)) { json(res, 400, { error: 'Conto demo non valido' }); return; }
        feedOperation = { operation:'portfolio' };
        json(res, 200, await demo.portfolio(account));
      } else if (action === 'spec' && req.method === 'GET' && Object.hasOwn(SYMBOLS, url.searchParams.get('symbol'))) {
        json(res, 200, await demo.specification(url.searchParams.get('symbol')));
      } else json(res, 404, { error: 'Funzione non disponibile' });
    } catch (failure) {
      if (failure.code === 'ENOENT') { json(res, 404, { error: 'Pagina non disponibile' }); return; }
      const status = [401, 403, 409, 422, 429, 502, 504].includes(failure.status) ? failure.status : 503;
      const backoff = failure.retryAt > Date.now() ? Math.ceil((failure.retryAt - Date.now()) / 1000) : 3;
      const diagnostics = {
        401: ['BROKER_REAUTH', 'Autorizzazione cTrader da rinnovare'],
        403: ['BROKER_ACCOUNT', 'Conto demo non autorizzato'],
        409: ['BROKER_SWITCHING', 'Cambio conto demo in corso'],
        422: ['BROKER_SYMBOL', 'Strumento demo indisponibile'],
        429: ['BROKER_LIMIT', 'Limite richieste cTrader demo'],
        504: ['BROKER_TIMEOUT', 'Timeout della risposta Open API'],
        503: failure.code === 'BROKER_STORE' ? ['BROKER_STORE', 'Archivio sessioni cTrader temporaneamente indisponibile'] :
          failure.code === 'BROKER_OAUTH' ? ['BROKER_OAUTH', 'Rinnovo OAuth cTrader temporaneamente indisponibile'] : undefined
      };
      const upstream = {
        BROKER_SERIES_MISMATCH: 'La serie Open API non corrisponde a conto, strumento o timeframe richiesti',
        BROKER_OHLC_INVALID: 'Serie OHLC cTrader non valida',
        BROKER_UPSTREAM_REJECTED: 'Open API ha rifiutato la richiesta cTrader'
      };
      const [code, error] = (status === 422 && failure.code === 'BROKER_FX' ?
        ['BROKER_FX', 'Coppia o calendario per il cambio storico cTrader indisponibile'] : diagnostics[status]) ??
        (status === 502 && Object.hasOwn(upstream, failure.code) ? [failure.code, upstream[failure.code]] :
          ['BROKER_UNAVAILABLE', 'Dati cTrader demo temporaneamente indisponibili']);
      const providerCode = code === 'BROKER_UPSTREAM_REJECTED' ? failure.providerCode : undefined;
      const upstreamPhase = ['websocket', 'authorization', 'metadata', 'oauth'].includes(failure.phase) ? failure.phase : phase;
      const failurePhase = code === 'BROKER_STORE' ? 'vault' : code === 'BROKER_OAUTH' ? 'oauth' : upstreamPhase;
      if (status >= 500) diagnostic({ phase: failurePhase, ...feedOperation, outcome: 'failure', status, code, providerCode });
      json(res, status, { code, error, ...([503, 504].includes(status) ? { phase: failurePhase } : {}), ...(providerCode ? { providerCode } : {}) },
        status === 429 ? { 'Retry-After': String(backoff) } : {});
    }
  });
  server.requestTimeout = 30_000;
  server.on('close', () => { clearInterval(watch); clearInterval(sweep); active?.demo.close(); for (const session of restored.values()) session.demo.close(); });
  return server;
}
