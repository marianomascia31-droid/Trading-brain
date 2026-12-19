import { randomUUID } from 'node:crypto';

export const DEMO_ENDPOINT = 'wss://demo.ctraderapi.com:5036';
export const REQUESTS = Object.freeze({
  application: [2100, 2101], account: [2102, 2103], assets: [2112, 2113], symbols: [2114, 2115],
  symbol: [2116, 2117], trader: [2121, 2122], reconcile: [2124, 2125], deals: [2133, 2134], spots: [2127, 2128], bars: [2137, 2138],
  margin: [2139, 2140], accounts: [2149, 2150], orders: [2175,2176], leverage: [2177, 2178],
  positionDeals: [2179,2180], pnl: [2187, 2188]
});
const TRADE_REQUESTS = Object.freeze({ ProtoOANewOrderReq: 2106, ProtoOACancelOrderReq: 2108,
  ProtoOAAmendPositionSLTPReq: 2110, ProtoOAClosePositionReq: 2111 });
const TERMINAL_EVENTS = new Set([3,4,5,6,7,8,'ORDER_FILLED','ORDER_REPLACED','ORDER_CANCELLED',
  'ORDER_EXPIRED','ORDER_REJECTED','ORDER_CANCEL_REJECTED']);
export const PERIODS = Object.freeze({ M1: 1, M5: 5, M15: 7, H1: 9, H4: 10, D1: 12 });
function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
function limiter(limit) {
  let calls = [], queue = Promise.resolve();
  return () => {
    const turn = queue.then(async () => {
      calls = calls.filter(at => at > Date.now() - 1000);
      if (calls.length >= limit) await delay(Math.max(0, calls.shift() + 1001 - Date.now()));
      calls.push(Date.now());
    });
    queue = turn.catch(() => {});
    return turn;
  };
}

export function demoProtocol({ WebSocket = globalThis.WebSocket, executionAccount = null, onSpot, onSymbolChanged, onTokenInvalidated, onDisconnect } = {}) {
  let socket, opening, heartbeat, nextHistory = 0, cooldown = 0, waitingHistory = 0, waitingOther = 0;
  const pending = new Map(), rate = limiter(20);
  let historicalSent = [];
  const historySpacingMs = 250;
  const recentHistory = at => historicalSent.filter(time => time > at - 60_000);
  function dropped(current) {
    if (socket !== current) return;
    clearInterval(heartbeat);
    socket = null;
    for (const job of pending.values()) { clearTimeout(job.timer); job.reject(new Error('Connessione demo interrotta')); }
    pending.clear();
    onDisconnect?.();
  }
  async function connect() {
    if (socket?.readyState === 1) return;
    if (opening) return opening;
    opening = new Promise((resolve, reject) => {
      const current = new WebSocket(DEMO_ENDPOINT);
      socket = current;
      const timer = setTimeout(() => { reject(new Error('Timeout connessione demo')); current.close(); }, 10_000);
      const lost = () => { clearTimeout(timer); dropped(current); reject(new Error('Connessione demo non disponibile')); };
      current.addEventListener('error', () => { lost(); current.close(); });
      current.addEventListener('close', lost);
      current.addEventListener('open', () => {
        if (socket !== current) return;
        clearTimeout(timer);
        heartbeat = setInterval(() => {
          if (current.readyState === 1) current.send('{"payloadType":51}');
        }, 8000);
        heartbeat.unref?.();
        resolve();
      }, { once: true });
      current.addEventListener('message', event => {
        if (socket !== current || typeof event.data !== 'string' || event.data.length > 12_000_000) return;
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (message.payloadType === 2120) { onSymbolChanged?.(message.payload); return; }
        if (message.payloadType === 2131) { onSpot?.(message.payload); return; }
        if (message.payloadType === 2147) onTokenInvalidated?.();
        if ([2164, 2148, 2147].includes(message.payloadType)) { current.close(); return; }
        const job = pending.get(message.clientMsgId);
        if (!job) return;
        if (job.trade) {
          if (String(message.payload?.ctidTraderAccountId) !== String(job.account)) return;
          if (message.payloadType === 2126 && !TERMINAL_EVENTS.has(message.payload?.executionType)) return;
          if (message.payloadType === 2132) {
            pending.delete(message.clientMsgId);
            clearTimeout(job.timer);
            job.resolve({ rejected:true });
            return;
          }
        }
        pending.delete(message.clientMsgId);
        clearTimeout(job.timer);
        if (message.payloadType === job.expected) job.resolve(message.payload ?? {});
        else {
          const code = String(message.payload?.errorCode ?? '');
          if (/REQUEST_FREQUENCY|BLOCKED_PAYLOAD|429/i.test(code) || Number(message.payload?.retryAfter) > 0) {
            const seconds = Number(message.payload?.retryAfter);
            cooldown = Math.max(cooldown, Date.now() + (seconds > 0 ? Math.min(seconds, 86400) * 1000 : 3000));
            job.reject(Object.assign(new Error('Limite Open API demo'), { status: 429, retryAt: cooldown }));
          } else if (['OA_AUTH_TOKEN_EXPIRED', 'CH_ACCESS_TOKEN_INVALID', '1', '104', '401'].includes(code)) {
            job.reject(Object.assign(new Error('Accesso cTrader da rinnovare'), { code: 'BROKER_ACCESS' }));
          } else job.reject(Object.assign(new Error('cTrader ha rifiutato la richiesta in sola lettura'), {
            status: 502, code: 'BROKER_UPSTREAM_REJECTED',
            providerCode: /^[A-Z][A-Z0-9_]{0,59}$/.test(code) ? code : undefined
          }));
        }
      });
    }).finally(() => { opening = null; });
    return opening;
  }
  let historyQueue = Promise.resolve();
  function historicalTurn() {
    const turn = historyQueue.then(async () => {
      if (Date.now() < nextHistory) await delay(nextHistory - Date.now());
      nextHistory = Date.now() + historySpacingMs;
    });
    historyQueue = turn.catch(() => {});
    return turn;
  }
  async function request(operation, payload, trade, guard) {
    if (trade) throw Object.assign(new Error('Trasporto in sola lettura'), { status: 403 });
    if (
        (executionAccount !== null && Object.hasOwn(payload ?? {}, 'ctidTraderAccountId') &&
          payload?.ctidTraderAccountId !== executionAccount)) {
      throw Object.assign(new Error('Conto estraneo al trasporto Pepperstone demo'), { status: 403 });
    }
    const definition = trade ? Object.hasOwn(TRADE_REQUESTS, operation) && [TRADE_REQUESTS[operation],2126] :
      Object.hasOwn(REQUESTS, operation) && REQUESTS[operation];
    if (!definition) throw new Error('Messaggio Open API non consentito');
    await connect();
    const current = socket;
    const history = operation === 'bars';
    if (history ? waitingHistory >= 20 : waitingOther >= 24) throw Object.assign(new Error('Coda demo piena'), { status: 429 });
    if (history) waitingHistory++;
    else waitingOther++;
    try {
      if (cooldown > Date.now() + 12_000) throw Object.assign(new Error('Open API demo in pausa'), { status: 429, retryAt: cooldown });
      if (cooldown > Date.now()) await delay(cooldown - Date.now());
      if (history) await historicalTurn();
      await rate();
      if (cooldown > Date.now()) throw Object.assign(new Error('Open API demo in pausa'), { status: 429, retryAt: cooldown });
      if (current !== socket || socket?.readyState !== 1) throw new Error('Connessione demo interrotta');
      if (trade) {
        await guard();
        if (current !== socket || socket?.readyState !== 1) throw new Error('Connessione demo interrotta');
      }
      const [payloadType, expected] = definition;
      const clientMsgId = randomUUID();
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(clientMsgId);
          reject(Object.assign(new Error('Timeout risposta demo'), { status: 504, code: 'BROKER_TIMEOUT' }));
        }, 12_000);
        pending.set(clientMsgId, { resolve, reject, expected, timer, trade, account:payload.ctidTraderAccountId });
        try {
          current.send(JSON.stringify({ payloadType, clientMsgId, payload }));
          if (history) historicalSent = [...recentHistory(Date.now()), Date.now()];
        }
        catch {
          pending.delete(clientMsgId);
          clearTimeout(timer);
          reject(new Error('Invio Open API non disponibile'));
        }
      });
    } finally { if (history) waitingHistory--; else waitingOther--; }
  }
  return { connect, ask: (operation,payload) => request(operation,payload,false),
    submitDemo: (operation,payload,guard) => request(operation,payload,true,guard), historyBudget() {
    return { usedMinute: recentHistory(Date.now()).length, spacingMs: historySpacingMs,
      pending: waitingHistory, retryAt: cooldown || null };
  }, close() {
    const current = socket;
    if (current) { dropped(current); current.close(); }
  }, get connected() { return socket?.readyState === 1; } };
}
