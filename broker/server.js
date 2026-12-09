import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exchangeToken, createDemoSession } from './session.js';
import { integer, SYMBOLS } from './model.js';
import { PERIODS } from './protocol.js';

const PREFIX = '/api/broker/';
const nonce = () => randomBytes(32).toString('base64url');
const same = (left, right) => typeof left === 'string' && typeof right === 'string' &&
  left.length === right.length && Buffer.byteLength(left) === Buffer.byteLength(right) &&
  timingSafeEqual(Buffer.from(left), Buffer.from(right));
const THIRTY_MINUTES = 1_800_000;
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
  return { origin: origin.origin, secure: origin.protocol === 'https:', redirect: origin.origin + PREFIX + 'callback', enabled: true,
    clientId: env.CTRADER_CLIENT_ID, clientSecret: env.CTRADER_CLIENT_SECRET, allowed, symbols };
}

export function createBrokerServer(settings, { fetcher = globalThis.fetch, sessionFactory = createDemoSession, root = appRoot } = {}) {
  const requestOrigin = settings.origin ?? 'http://localhost';
  const pending = new Map();
  let active;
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
  function cleanup() {
    const now = Date.now();
    for (const [key, expires] of pending) if (expires < now) pending.delete(key);
    if (active && active.expires < now) { active.demo.close(); active = null; }
  }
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
    try {
      if (url.pathname === '/healthz' && ['GET', 'HEAD'].includes(req.method)) {
        json(res, 200, { ok: true }, { 'Cache-Control': 'no-store' });
        return;
      }
      if (!url.pathname.startsWith(PREFIX)) {
        const path = url.pathname === '/' ? '/index.html' : url.pathname;
        if (req.method !== 'GET' || !/^\/(?:index\.html|manifest\.webmanifest|sw\.js|pwa-assets\.js|icons\/[\w-]+\.png|src\/(?:[\w-]+\/)*[\w-]+\.js)$/.test(path)) {
          json(res, 404, { error: 'Pagina non disponibile' }); return;
        }
        const file = resolve(root, '.' + path);
        if (!file.startsWith(resolve(root) + sep)) { json(res, 404, { error: 'Pagina non disponibile' }); return; }
        const type = { '.js': 'text/javascript', '.html': 'text/html', '.png': 'image/png', '.webmanifest': 'application/manifest+json' }[extname(file)];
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
      const authenticated = active && same(cookieValue(req, sessionCookie), active.id);
      if (req.method === 'POST' && req.headers.origin !== settings.origin) { json(res, 403, { error: 'Origine non autorizzata' }); return; }

      if (action === 'connect' && req.method === 'POST') {
        if (active || pending.size >= 24) { json(res, 409, { error: 'Disconnetti la sessione demo attiva prima di collegarne una nuova' }); return; }
        const state = nonce();
        pending.set(state, Date.now() + 300_000);
        const authorize = new URL('https://id.ctrader.com/my/settings/openapi/grantingaccess/');
        authorize.search = new URLSearchParams({ client_id: settings.clientId, redirect_uri: settings.redirect,
          scope: 'accounts', product: 'web', state }).toString();
        json(res, 200, { authorize: authorize.href }, { 'Set-Cookie': cookie(oauthCookie, state, 300) });
        return;
      }
      if (action === 'callback' && req.method === 'GET') {
        const state = url.searchParams.get('state'), code = url.searchParams.get('code');
        const clear = cookie(oauthCookie, '', 0);
        if (active || !pending.has(state) || !same(state, cookieValue(req, oauthCookie)) || !code || code.length > 2048) {
          redirect(res, '/?broker=denied', [clear]); return;
        }
        pending.delete(state);
        try {
          const credentials = await exchangeToken(settings, { grant_type: 'authorization_code', code, redirect_uri: settings.redirect }, fetcher);
          if (active) { redirect(res, '/?broker=denied', [clear]); return; }
          const id = nonce();
          active = { id, expires: Date.now() + THIRTY_MINUTES, demo: sessionFactory(settings, credentials, { fetcher }) };
          redirect(res, '/?broker=connected', [clear, cookie(sessionCookie, id, 43_200)]);
        } catch { redirect(res, '/?broker=denied', [clear]); }
        return;
      }
      if (action === 'status' && req.method === 'GET' && !authenticated) {
        json(res, 200, { configured: true, connected: false, authorized: false });
        return;
      }
      if (!authenticated) { json(res, 401, { code: 'BROKER_SESSION', error: 'Sessione demo da collegare' }); return; }
      active.expires = Date.now() + THIRTY_MINUTES;
      const demo = active.demo;
      if (action === 'status' && req.method === 'GET') {
        json(res, 200, { configured: true, authorized: true, ...await demo.status() });
      } else if (action === 'disconnect' && req.method === 'POST') {
        demo.close(); active = null;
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
        json(res, 200, action === 'bars' ? await demo.history(symbol, frame, before, from, limit, account) :
          await demo.conversionHistory(currency, before, from, limit, account));
      } else if (action === 'spec' && req.method === 'GET' && Object.hasOwn(SYMBOLS, url.searchParams.get('symbol'))) {
        json(res, 200, await demo.specification(url.searchParams.get('symbol')));
      } else json(res, 404, { error: 'Funzione non disponibile' });
    } catch (failure) {
      if (failure.code === 'ENOENT') { json(res, 404, { error: 'Pagina non disponibile' }); return; }
      const status = [403, 409, 422, 429, 502, 504].includes(failure.status) ? failure.status : 503;
      const backoff = failure.retryAt > Date.now() ? Math.ceil((failure.retryAt - Date.now()) / 1000) : 3;
      const diagnostic = {
        403: ['BROKER_ACCOUNT', 'Conto demo non autorizzato'],
        409: ['BROKER_SWITCHING', 'Cambio conto demo in corso'],
        422: ['BROKER_SYMBOL', 'Strumento demo indisponibile'],
        429: ['BROKER_LIMIT', 'Limite richieste cTrader demo'],
        504: ['BROKER_TIMEOUT', 'Timeout della risposta Open API']
      };
      const upstream = {
        BROKER_SERIES_MISMATCH: 'La serie Open API non corrisponde a conto, strumento o timeframe richiesti',
        BROKER_OHLC_INVALID: 'Serie OHLC cTrader non valida',
        BROKER_UPSTREAM_REJECTED: 'Open API ha rifiutato la richiesta cTrader'
      };
      const [code, error] = (status === 422 && failure.code === 'BROKER_FX' ?
        ['BROKER_FX', 'Coppia o calendario per il cambio storico cTrader indisponibile'] : diagnostic[status]) ??
        (status === 502 && Object.hasOwn(upstream, failure.code) ? [failure.code, upstream[failure.code]] :
          ['BROKER_UNAVAILABLE', 'Dati cTrader demo temporaneamente indisponibili']);
      const providerCode = code === 'BROKER_UPSTREAM_REJECTED' ? failure.providerCode : undefined;
      json(res, status, { code, error, ...(providerCode ? { providerCode } : {}) },
        status === 429 ? { 'Retry-After': String(backoff) } : {});
    }
  });
  server.requestTimeout = 30_000;
  server.on('close', () => { clearInterval(sweep); active?.demo.close(); });
  return server;
}
