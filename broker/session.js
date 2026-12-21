import { demoProtocol, PERIODS } from './protocol.js';
import { decodeBars, euroPairs, integer, mapSymbols, money, portfolioRows, PERIOD_MS, symbolDetails, updateQuote } from './model.js';

import { reauthorization } from './vault.js';

const minute = 60_000;
export async function exchangeToken(settings, params, fetcher = globalThis.fetch) {
  const endpoint = new URL('https://openapi.ctrader.com/apps/token');
  for (const [key, value] of Object.entries({ ...params, client_id: settings.clientId, client_secret: settings.clientSecret })) {
    endpoint.searchParams.set(key, value);
  }
  let result, status;
  try {
    const response = await fetcher(endpoint, { signal: AbortSignal.timeout(10_000), redirect: 'error', headers: { Accept: 'application/json' } });
    status = response.status;
    if (status < 500 && status !== 429) result = await response.json();
  } catch { /* Response, URL and credentials never leave this boundary. */ }
  const oauthError = String(result?.errorCode ?? result?.error ?? '').toUpperCase();
  if (params.grant_type === 'refresh_token' && ['INVALID_GRANT', 'CH_ACCESS_TOKEN_INVALID', 'INVALID_REFRESH_TOKEN',
    'CH_REFRESH_TOKEN_INVALID', 'OAUTH_REFRESH_TOKEN_INVALID', 'OA_REFRESH_TOKEN_INVALID', 'REFRESH_TOKEN_REVOKED'].includes(oauthError)) {
    throw reauthorization();
  }
  if (status >= 400 || !result || result.errorCode || typeof result.accessToken !== 'string' || typeof result.refreshToken !== 'string' || !(Number(result.expiresIn) > 0)) {
    throw Object.assign(new Error('Rinnovo OAuth cTrader temporaneamente indisponibile'), { code: 'BROKER_OAUTH', status: 503 });
  }
  return { access: result.accessToken, refresh: result.refreshToken, expiry: Date.now() + Number(result.expiresIn) * 1000 };
}

const grantFailure = reason => Object.assign(reauthorization(), { grantReason: reason });

export function demoAccounts(result, allowed, tradingAccount = null) {
  const view = [0, '0', 'SCOPE_VIEW'].includes(result.permissionScope);
  const trade = [1, '1', 'SCOPE_TRADE'].includes(result.permissionScope);
  if (tradingAccount) {
    if (!trade) throw grantFailure(view ? 'scope-view' : 'scope-missing-or-unknown');
    const rows = result.ctidTraderAccount;
    if (!Array.isArray(rows) || !rows.length) throw grantFailure('account-list-empty');
    const matches = rows.filter(row => integer(row?.ctidTraderAccountId) === tradingAccount);
    if (!matches.length) throw grantFailure('authorized-demo-account-missing');
    if (matches.length !== 1) throw grantFailure('account-list-duplicate');
    const [row] = matches;
    if (!allowed.has(tradingAccount)) throw grantFailure('account-outside-allowlist');
    if (row.isLive === true) throw grantFailure('account-live');
    if (Object.hasOwn(row, 'isLive') && row.isLive !== false) throw grantFailure('account-live-flag-invalid');
    if (!/^pepperstone(?:\b|_)/i.test(row.brokerTitleShort ?? '')) throw grantFailure('broker-name-mismatch');
    return [{ id: tradingAccount, login: integer(row.traderLogin),
      broker: String(row.brokerTitleShort).slice(0, 80), scope:'trading' }];
  }
  if (!view) throw Object.assign(new Error('Autorizzazione cTrader in sola lettura non confermata'), { code: 'BROKER_REAUTH', status: 401 });
  return (result.ctidTraderAccount ?? []).filter(row => {
    const id = integer(row.ctidTraderAccountId);
    return id > 0 && allowed.has(id) && (!Object.hasOwn(row, 'isLive') || row.isLive === false);
  }).map(row => ({ id: integer(row.ctidTraderAccountId), login: integer(row.traderLogin),
    broker: String(row.brokerTitleShort ?? 'cTrader').slice(0, 80) }));
}

export function createDemoSession(settings, credentials, { protocol = demoProtocol, fetcher, now = Date.now,
  selected = null, tradingAccount = null, refresh = current => exchangeToken(settings, { grant_type: 'refresh_token', refresh_token: current.refresh }, fetcher),
  rememberAccount = async () => {}, diagnostic = () => {}
} = {}) {
  let tokens = credentials, chosen = tradingAccount ?? (settings.allowed.has(selected) ? selected : null);
  let accounts = [], mapped = {}, symbols = {}, quotes = {}, assets = new Map();
  let active = false, inFlight, timer, age = 0, closed = false, error = null, lastAccount;
  let fxPairs = {}, fxQuotes = {}, names = new Map(), portfolioJob, portfolioCache;
  let metadataJob, metadataDue = 0, metadataGeneration = 0;
  let needsAuthorization = false, forceRefresh = false;
  let phase = 'websocket', phaseAt = now(), failedPhase = null;
  function setPhase(next, outcome = 'start') {
    const at = now();
    diagnostic({ phase, next, outcome, ms: Math.max(0, at - phaseAt) });
    phase = next;
    phaseAt = at;
  }
  let nextReconnect = 0, retry = 0, lastAccountRequest = null, accountJob, selecting = false;
  const wire = protocol({
    executionAccount: tradingAccount,
    onSpot(event) {
      if (!event || integer(event.ctidTraderAccountId) !== chosen) return;
      const name = Object.keys(mapped).find(key => integer(mapped[key].symbolId) === integer(event.symbolId));
      if (name) quotes[name] = updateQuote(quotes[name], event, now());
      const currency = Object.keys(fxPairs).find(key => fxPairs[key].id === integer(event.symbolId));
      if (currency) fxQuotes[currency] = updateQuote(fxQuotes[currency], event, now());
    },
    onSymbolChanged(event) {
      if (chosen !== null && integer(event?.ctidTraderAccountId) === chosen) {
        metadataDue = 0;
        metadataGeneration++;
      }
    },
    onTokenInvalidated() { forceRefresh = true; },
    onDisconnect() {
      portfolioCache=null;
      lastAccountRequest=null;
      if (active && !closed) {
        failedPhase = 'websocket';
        setPhase('backoff', 'disconnected');
      }
      active = false;
      metadataGeneration++;
      quotes = {};
      fxQuotes = {};
      if (!closed && !inFlight) schedule();
    }
  });
  const accountPayload = () => ({ ctidTraderAccountId: chosen });
  function schedule() {
    if (closed || timer || needsAuthorization) return;
    const wait = Math.min(60_000, 1000 * 2 ** Math.min(retry++, 6));
    nextReconnect = now() + wait;
    timer = setTimeout(() => { timer = null; void ready().catch(() => {}); }, wait);
    timer.unref?.();
  }
  async function readSymbolDetails() {
    if (metadataJob) return metadataJob;
    const generation = metadataGeneration, account = chosen, catalog = mapped;
    const ids = [...new Set([...Object.values(catalog).map(row => integer(row.symbolId)), ...Object.values(fxPairs).map(pair => pair.id)])];
    if (account === null || !ids.length) return;
    const job = (async () => {
      let details, failure;
      try {
        details = await wire.ask('symbol', { ctidTraderAccountId: account, symbolId: ids });
        if (integer(details?.ctidTraderAccountId) !== account || details.symbol != null && !Array.isArray(details.symbol)) throw new Error('Risposta dettagli discordante');
      } catch (error) {
        failure = error;
      }
      if (closed || generation !== metadataGeneration || chosen !== account) return;
      const updated = {};
      for (const [name, light] of Object.entries(catalog)) {
        const row = details?.symbol?.find(item => integer(item.symbolId) === integer(light.symbolId));
        const spec = symbolDetails(row, light, assets);
        if (failure) {
          const detail = failure.status === 504 ? 'Timeout Open API sui dettagli strumento' :
            failure.status === 429 ? 'Limite Open API sui dettagli strumento' : 'Acquisizione Open API dei dettagli non riuscita';
          updated[name] = { ...(symbols[name] ?? spec), calendar: null, calendarInfo: { status: 'error', detail } };
        } else updated[name] = spec;
      }
      for (const pair of Object.values(fxPairs)) {
        const row = details?.symbol?.find(item => integer(item.symbolId) === pair.id);
        pair.calendar = symbolDetails(row, { symbolName: pair.label }, assets).calendar;
      }
      symbols = updated;
      const valid = Object.values(symbols).every(spec => spec.calendar) && Object.values(fxPairs).every(pair => pair.calendar);
      metadataDue = Math.max(now() + (valid ? 15 * minute : 30_000), failure?.retryAt ?? 0);
    })();
    metadataJob = job;
    try { await job; }
    finally { if (metadataJob === job) metadataJob = null; }
  }

  async function ready({ reset = false, rejected } = {}) {
    if (needsAuthorization) throw reauthorization();
    if (closed) throw new Error('Sessione demo scaduta');
    if (inFlight) return inFlight;
    if (rejected && rejected === tokens.access) forceRefresh = true;
    if (active && wire.connected && !forceRefresh && now() + minute < tokens.expiry) return;
    if (timer && !forceRefresh) throw new Error('Riconnessione demo pianificata');
    if (timer) { clearTimeout(timer); timer = null; }
    inFlight = Promise.resolve().then(async () => {
      active = false;
      if (reset) wire.close();
      async function renew() {
        setPhase('oauth');
        tokens = await refresh(tokens);
        forceRefresh = false;
        wire.close();
      }
      async function authorize() {
        setPhase('websocket');
        await wire.connect();
        setPhase('authorization');
        await wire.ask('application', { clientId: settings.clientId, clientSecret: settings.clientSecret });
        accounts = demoAccounts(await wire.ask('accounts', { accessToken: tokens.access }), settings.allowed, tradingAccount);
        if (!accounts.length) throw reauthorization();
        if (chosen !== null && !accounts.some(account => account.id === chosen)) {
          await rememberAccount(null);
          chosen = null;
        }
        if (chosen !== null) {
          const confirmation = await wire.ask('account', { ...accountPayload(), accessToken: tokens.access });
          if (tradingAccount) {
            if (integer(confirmation?.ctidTraderAccountId) !== tradingAccount) throw grantFailure('demo-auth-account-mismatch');
            accounts = accounts.map(account => ({ ...account, isLive:false }));
          }
        }
      }
      let renewed = false;
      if (forceRefresh || now() + minute >= tokens.expiry) { await renew(); renewed = true; }
      try { await authorize(); }
      catch (error) {
        if (error.code !== 'BROKER_ACCESS' || renewed) throw error;
        await renew();
        await authorize();
      }
      if (closed) { wire.close(); throw new Error('Sessione demo scaduta'); }
      if (chosen !== null) {
        setPhase('metadata');
        const catalog = await wire.ask('symbols', accountPayload());
        metadataGeneration++;
        metadataJob = null;
        names = new Map((catalog.symbol ?? []).filter(row => integer(row.symbolId) > 0 && typeof row.symbolName === 'string')
          .map(row => [integer(row.symbolId), row.symbolName.slice(0, 60)]));
        mapped = mapSymbols(catalog.symbol ?? [], settings.symbols);
        const assetsResult = await wire.ask('assets', accountPayload());
        assets = new Map((assetsResult.asset ?? []).map(row => [integer(row.assetId), String(row.name).slice(0, 12)]));
        fxPairs = euroPairs(catalog.symbol ?? [], assets,
          new Set([...Object.values(mapped).map(row => assets.get(integer(row.quoteAssetId))), 'USD']));
        const ids = [...new Set([...Object.values(mapped).map(row => integer(row.symbolId)), ...Object.values(fxPairs).map(pair => pair.id)])];
        symbols = {};
        if (ids.length) {
          await readSymbolDetails();
          await wire.ask('spots', { ...accountPayload(), symbolId: ids, subscribeToSpotTimestamp: true });
        }
      }
      active = true;
      failedPhase = null;
      setPhase('ready', 'success');
      error = null;
      retry = 0;
      nextReconnect = 0;
      age = now();
    }).catch(failure => {
      active = false;
      failedPhase = phase;
      failure.phase = failedPhase;
      setPhase('backoff', 'failure');
      needsAuthorization = failure.code === 'BROKER_REAUTH';
      error = needsAuthorization ? 'Autorizzazione cTrader da rinnovare' :
        failure.code === 'BROKER_ACCESS' ? 'Riconnessione cTrader in corso' :
        failure.code === 'BROKER_STORE' ? 'Archivio sessioni temporaneamente indisponibile' :
        'Fase cTrader temporaneamente indisponibile';
      wire.close();
      throw failure;
    }).finally(() => { inFlight = null; if (!active && !closed) schedule(); });
    return inFlight;
  }

  async function recoverRead(run) {
    await ready();
    const previous = tokens.access;
    try { return await run(); }
    catch (error) {
      if (error.code !== 'BROKER_ACCESS') throw error;
      await ready({ rejected: previous });
      return run();
    }
  }

  async function accountSnapshot() {
    if (chosen === null || !active) return;
    if (accountJob) return accountJob;
    if (lastAccountRequest !== null && lastAccountRequest > now() - 15_000) return;
    lastAccountRequest = now();
    accountJob = (async () => {
      const account = chosen;
      const { trader } = await recoverRead(() => chosen === account ?
        wire.ask('trader', accountPayload()) : {});
      if (!trader || chosen !== account) return;
      const balance = money(trader.balance, trader.moneyDigits ?? 2);
      let equity = null;
      try {
        const pnl = await wire.ask('pnl', accountPayload());
        const values = (pnl.positionUnrealizedPnL ?? []).map(row => money(row.netUnrealizedPnL, pnl.moneyDigits));
        if (balance !== null && values.every(value => value !== null)) equity = balance + values.reduce((a, b) => a + b, 0);
      } catch { /* Account balances remain available independently. */ }
      if (chosen !== account) return;
      lastAccount = { balance, equity, currency: assets.get(integer(trader.depositAssetId)) ?? null,
        leverage: integer(trader.leverageInCents) > 0 ? Number(trader.leverageInCents) / 100 : null, at: now() };
    })().catch(() => {}).finally(() => { accountJob = null; });
    return accountJob;
  }
  async function readHistory(symbol, frame, before, from, limit, minuteBounds = false) {
    const lower = from ?? Math.max(0, before - (limit + 8) * PERIOD_MS[frame] * 2);
    const account = chosen;
    // FX trendbar timestamps are expressed in UTC minutes. Translate the half-open
    // HTTP window to inclusive whole minutes on the wire, even at a page boundary.
    const wireFrom = minuteBounds ? Math.ceil(lower / 60_000) * 60_000 : lower;
    const wireTo = minuteBounds ? Math.ceil(before / 60_000) * 60_000 - 60_000 : before - 1;
    if (wireTo < wireFrom) return { bars: [], rejected: 0, more: false };
    const result = await wire.ask('bars', { ...accountPayload(), symbolId: symbol, period: PERIODS[frame],
      toTimestamp: wireTo, fromTimestamp: wireFrom, count: limit });
    if (chosen !== account || integer(result.ctidTraderAccountId) !== account ||
        (result.symbolId != null && integer(result.symbolId) !== symbol) ||
        (integer(result.period) !== PERIODS[frame] && result.period !== frame)) throw Object.assign(new Error('Serie demo discordante'), { status: 502, code: 'BROKER_SERIES_MISMATCH' });
    try {
      const decoded = decodeBars(result.trendbar ?? [], frame, lower, before, { preserveValid: true });
      if (decoded.rejected && !decoded.bars.length) throw new Error('Nessuna trendbar valida');
      return { ...decoded, more: result.hasMore === true };
    } catch {
      throw Object.assign(new Error('Serie OHLC del broker non valida'), { status: 502, code: 'BROKER_OHLC_INVALID' });
    }
  }
  return {
    async verify() { await ready(); return accounts; },
    async select(id) {
      if (selecting) throw Object.assign(new Error('Cambio conto demo in corso'), { status: 409 });
      selecting = true;
      try {
        await ready();
        if (!accounts.some(account => account.id === id)) throw Object.assign(new Error('Conto demo non autorizzato'), { status: 403 });
        if (id !== chosen) {
          await rememberAccount(id);
          chosen = id;
          active = false;
          mapped = {};
          portfolioCache = null;
          symbols = {};
          quotes = {};
          fxQuotes = {};
          lastAccount = null;
          lastAccountRequest = null;
          await ready({ reset: true });
        }
        await accountSnapshot();
      } finally { selecting = false; }
    },
    async status({ deferred = false } = {}) {
      const reconnect = !active || forceRefresh || now() + minute >= tokens.expiry;
      if (reconnect && !inFlight && !timer && !needsAuthorization) {
        const job = ready().catch(() => {});
        if (!deferred) await job;
      }
      const connected = active && (!deferred || !reconnect);
      if (connected) {
        void accountSnapshot();
        if (now() >= metadataDue) void readSymbolDetails();
      }
      return { connected, phase: needsAuthorization ? 'authorization' : connected ? 'ready' : phase, failedPhase, needsAuthorization, accounts, selected: chosen, symbols, quotes, account: lastAccount ?? null,
        fx: Object.fromEntries(Object.entries(fxPairs).flatMap(([currency, pair]) => {
          const quote = fxQuotes[currency], mid = quote && (quote.bid + quote.ask) / 2;
          return quote?.at && mid > 0 ? [[currency, { rate: pair.inverse ? 1 / mid : mid, at: quote.at, pair: pair.label }]] : [];
        })), at: age || null, retryAt: nextReconnect || null, historyBudget: wire.historyBudget?.(), error };
    },
    async history(name, frame, before, from, limit, requestedAccount) {
      await ready();
      if (chosen === null || requestedAccount !== chosen) throw Object.assign(new Error('Conto demo cambiato'), { status: 403 });
      if (!Object.hasOwn(mapped, name) || !Object.hasOwn(PERIODS, frame)) throw Object.assign(new Error('Strumento demo indisponibile'), { status: 422, code: 'BROKER_SYMBOL' });
      return recoverRead(() => {
        if (chosen !== requestedAccount) throw Object.assign(new Error('Conto demo cambiato'), { status: 403 });
        return readHistory(integer(mapped[name].symbolId), frame, before, from, limit);
      });
    },
    async conversionHistory(currency, before, from, limit, requestedAccount) {
      await ready();
      if (chosen === null || requestedAccount !== chosen) throw Object.assign(new Error('Conto demo cambiato'), { status: 403 });
      const pair = Object.hasOwn(fxPairs, currency) ? fxPairs[currency] : null;
      if (!pair?.calendar) throw Object.assign(new Error('Cambio storico cTrader indisponibile'), { status: 422, code: 'BROKER_FX' });
      return { ...await recoverRead(() => {
        if (chosen !== requestedAccount) throw Object.assign(new Error('Conto demo cambiato'), { status: 403 });
        return readHistory(pair.id, 'D1', before, from, limit, true);
      }), pair: pair.label,
        calendar: pair.calendar, inverse: pair.inverse };
    },
    async portfolio(requestedAccount,{fresh=false}={}) {
      await ready();
      const requireAccount = () => {
        if (closed || chosen === null || chosen !== requestedAccount) throw Object.assign(new Error('Conto demo cambiato'), { status: 403 });
      };
      requireAccount();
      if (!fresh && portfolioCache?.account === requestedAccount && now() - portfolioCache.value.at < 20_000) return portfolioCache.value;
      if (portfolioJob?.account === requestedAccount) {
        if (!fresh) return portfolioJob.promise;
        await portfolioJob.promise;
        requireAccount();
      }
      const job = { account: requestedAccount };
      job.promise = recoverRead(async () => {
        requireAccount();
        const at = now(), payload = accountPayload(), catalog = names, currency = lastAccount?.currency ?? null;
        const snapshot = await wire.ask('reconcile', payload);
        requireAccount();
        if (integer(snapshot.ctidTraderAccountId) !== requestedAccount) throw Object.assign(new Error('Conto demo discordante'), { status: 502 });
        const optional = async (type, options = {}) => {
          try {
            const result = await wire.ask(type, { ...payload, ...options });
            return integer(result.ctidTraderAccountId) === requestedAccount ? result : null;
          } catch { return null; }
        };
        const [pnl, history] = await Promise.all([optional('pnl'), optional('deals', {
          fromTimestamp: Math.max(0, at - 7 * 24 * 60 * minute), toTimestamp: at, maxRows: 100
        })]);
        if (history?.deal?.some(row => row.closePositionDetail && Number(row.executionTimestamp) >= at-120000)) {
          const orderHistory=await optional('orders',{fromTimestamp:Math.max(0,at-86400000),toTimestamp:at});
          if(orderHistory) history.closeOrders=orderHistory.order;
        }
        requireAccount();
        const value = portfolioRows({ snapshot, catalog, pnl, history, at, currency });
        portfolioCache = { account: requestedAccount, value };
        return value;
      }).finally(() => { if (portfolioJob === job) portfolioJob = null; });
      portfolioJob = job;
      return job.promise;
    },
    async executionIdentity() {
      if (!tradingAccount || settings.executionAccount !== tradingAccount) return null;
      await ready();
      const verified = accounts.find(row => row.id === chosen);
      return chosen === tradingAccount && verified?.isLive === false && active ?
        { id:chosen, isLive:false, scope:'trading', consent:true } : null;
    },
    async executionRead(id, kind, options = {}) {
      if (id !== tradingAccount || id !== settings.executionAccount ||
          !['trader','reconcile','pnl','deals','orders','margin','positionDeals'].includes(kind)) throw reauthorization();
      return recoverRead(async () => {
        if (closed || chosen !== id || !active) throw reauthorization();
        const value = await wire.ask(kind, { ...options, ctidTraderAccountId:id });
        if (closed || chosen !== id || integer(value.ctidTraderAccountId) !== id ||
            kind === 'trader' && integer(value.trader?.ctidTraderAccountId) !== id) {
          throw Object.assign(new Error('Conto demo discordante'), { status: 502 });
        }
        return value;
      });
    },
    executionMarket(id) {
      if (!active || closed || chosen !== id || id !== tradingAccount || !wire.connected) throw reauthorization();
      return { symbols, quotes, assets, at:now(), fx:Object.fromEntries(Object.entries(fxPairs).flatMap(([currency, pair]) => {
        const quote=fxQuotes[currency];
        if (!quote?.at) return [];
        const mid=(quote.bid+quote.ask)/2;
        return [[currency,{ rate:pair.inverse ? 1/mid : mid, at:quote.at }]];
      })) };
    },
    async executionSubmit(id, request, preSend) {
      if (closed || !active || !wire.connected || chosen !== id || id !== tradingAccount ||
          id !== settings.executionAccount || request.payload.ctidTraderAccountId !== id) throw reauthorization();
      return wire.submitDemo(request.message, request.payload, async () => {
        await preSend();
        if (closed || !active || !wire.connected || chosen !== id || forceRefresh || now() >= tokens.expiry) throw reauthorization();
      });
    },
    async specification(name) {
      return recoverRead(async () => {
        if (chosen === null || !Object.hasOwn(symbols, name)) throw new Error('Strumento demo indisponibile');
        const account = chosen, spec = symbols[name], requests = [];
        if (spec.leverageId) requests.push(wire.ask('leverage', { ...accountPayload(), leverageId: spec.leverageId })
          .then(value => ['tiers', (value.leverage?.tiers ?? []).map(row => ({ usdUpTo: money(row.volume, 2), leverage: integer(row.leverage) }))]));
        if (spec.minUnits) requests.push(wire.ask('margin', { ...accountPayload(),
          symbolId: integer(mapped[name].symbolId), volume: [Math.round(spec.minUnits * 100)] })
          .then(value => ['indicativeMargin', { lots: spec.minLot, currency: lastAccount?.currency ?? null,
            buy: money(value.margin?.[0]?.buyMargin, value.moneyDigits ?? 2),
            sell: money(value.margin?.[0]?.sellMargin, value.moneyDigits ?? 2) }]));
        const results = await Promise.allSettled(requests);
        const expired = results.find(item => item.status === 'rejected' && item.reason?.code === 'BROKER_ACCESS');
        if (expired) throw expired.reason;
        if (account !== chosen) throw new Error('Conto demo cambiato');
        return { ...spec, accountLeverage: lastAccount?.leverage ?? null,
          ...Object.fromEntries(results.filter(item => item.status === 'fulfilled').map(item => item.value)) };
      });
    },
    invalidatePortfolio() { portfolioCache = null; },
    close() { closed = true; active = false; clearTimeout(timer); wire.close(); }
  };
}
