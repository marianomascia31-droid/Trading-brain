import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

export const SESSION_SECONDS = 180 * 24 * 60 * 60;
const identifier = /^[\w-]{43}$/;
const sha = value => createHash('sha256').update(value).digest('hex');
export const newSessionId = () => randomBytes(32).toString('base64url');

const unavailable = () => Object.assign(new Error('Archivio sessioni cTrader temporaneamente indisponibile'),
  { status: 503, code: 'BROKER_STORE' });
export const reauthorization = () => Object.assign(new Error('Autorizzazione cTrader da rinnovare'),
  { status: 401, code: 'BROKER_REAUTH' });

const commit = `
  if redis.call('GET', KEYS[2]) ~= ARGV[1] or redis.call('GET', KEYS[1]) ~= ARGV[2] then return 0 end
  if ARGV[3] == '' then redis.call('DEL', KEYS[1])
  else redis.call('SET', KEYS[1], ARGV[3], 'EX', ARGV[4]) end
  return 1
`;
const release = "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0";

export function createSessionVault({ url, token, key, namespace }, fetcher = globalThis.fetch) {
  const derived = purpose => Buffer.from(hkdfSync('sha256', key, namespace, purpose, 32));
  const encryption = derived('session-envelope'), signer = derived('browser-session');
  const storageKey = id => 'trading-brain:' + namespace + ':' + sha(id);
  const signature = id => createHmac('sha256', signer).update(id).digest('base64url');
  function seal(id, record) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', encryption, iv);
    cipher.setAAD(Buffer.from('v1:' + storageKey(id)));
    const data = Buffer.concat([cipher.update(JSON.stringify(record)), cipher.final()]);
    return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join('.');
  }
  function open(id, envelope) {
    if (envelope === null) return null;
    try {
      const [version, iv, tag, data] = envelope.split('.');
      if (version !== 'v1') throw new Error();
      const cipher = createDecipheriv('aes-256-gcm', encryption, Buffer.from(iv, 'base64url'), { authTagLength: 16 });
      cipher.setAAD(Buffer.from('v1:' + storageKey(id)));
      cipher.setAuthTag(Buffer.from(tag, 'base64url'));
      return JSON.parse(Buffer.concat([cipher.update(Buffer.from(data, 'base64url')), cipher.final()]));
    } catch { throw unavailable(); }
  }
  async function send(command) {
    try {
      const response = await fetcher(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4500),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(command) });
      const value = await response.json();
      if (response.ok && Object.hasOwn(value, 'result') && !value.error) return value.result;
    } catch { /* Do not expose credentials, command text or upstream errors. */ }
    throw unavailable();
  }
  async function executionAccount(account, action) {
    if (!Number.isSafeInteger(account) || account <= 0) throw unavailable();
    const id = 'execution:' + account;
    const recordKey = storageKey(id), lockKey = recordKey + ':lock', lock = newSessionId();
    if (await send(['SET', lockKey, lock, 'NX', 'PX', 90000]) !== 'OK') throw unavailable();
    try {
      let before = await send(['GET', recordKey]);
      const record = open(id, before) ?? { orders: {}, arm: null };
      const assertLease = async () => {
        if (!(await send(['EVAL', "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PTTL', KEYS[1]) end return 0", 1,
          lockKey, lock]) >= 20000)) throw unavailable();
      };
      const save = async () => {
        const after = seal(id, record);
        const command = ['EVAL', commit.replace("redis.call('GET', KEYS[1]) ~= ARGV[2]",
          "(redis.call('GET', KEYS[1]) or '') ~= ARGV[2]"), 2, recordKey, lockKey, lock, before ?? '', after, SESSION_SECONDS];
        try { if (await send(command) === 1) { before = after; return; } } catch {}
        if (await send(['GET', recordKey]) !== after) throw unavailable();
        before = after;
      };
      return await action(record, save, assertLease);
    } finally { await send(['EVAL', release, 1, lockKey, lock]).catch(() => {}); }
  }
  return {
    async setMonitor(id, config) {
      if (await send(['SET',storageKey(id),seal(id,config),'EX',SESSION_SECONDS])!=='OK') throw unavailable();
    },
    async claimNotice(account,id) {
      return await send(['SET',storageKey('notice:'+account+':'+id),'1','NX','EX',86400*8])==='OK';
    },
    executionAccount,
    async readExecutionAccount(account) {
      if (!Number.isSafeInteger(account) || account <= 0) throw unavailable();
      const id='execution:' + account;
      return open(id,await send(['GET',storageKey(id)])) ?? {orders:{},arm:null};
    },
    executionFence: account => send(['GET', storageKey('execution:' + account) + ':stop']),
    async stopExecution(account) {
      if (await send(['SET', storageKey('execution:' + account) + ':stop', newSessionId(), 'EX', SESSION_SECONDS]) !== 'OK') throw unavailable();
    },
    browserCookie(id) { return id + '.' + signature(id); },
    browserId(cookie) {
      const [id, mac, extra] = String(cookie ?? '').split('.');
      if (extra !== undefined || !identifier.test(id ?? '') || !identifier.test(mac ?? '')) return null;
      return timingSafeEqual(Buffer.from(mac), Buffer.from(signature(id))) ? id : null;
    },
    async read(id) { return open(id, await send(['GET', storageKey(id)])); },
    async touch(id) { return await send(['EXPIRE', storageKey(id), SESSION_SECONDS]) === 1; },
    async create(id, record) {
      if (await send(['SET', storageKey(id), seal(id, record), 'NX', 'EX', SESSION_SECONDS]) !== 'OK') throw unavailable();
    },
    async update(id, change) {
      const recordKey = storageKey(id), lockKey = recordKey + ':lock', lock = newSessionId();
      if (await send(['SET', lockKey, lock, 'NX', 'PX', 45000]) !== 'OK') throw unavailable();
      try {
        const before = await send(['GET', recordKey]);
        const record = open(id, before);
        if (!record) throw reauthorization();
        const next = await change(record);
        if (next === record) return record;
        const after = next === null ? '' : seal(id, next);
        const command = ['EVAL', commit, 2, recordKey, lockKey, lock, before, after, SESSION_SECONDS];
        try {
          if (await send(command) === 1) return next;
        } catch { /* A committed write can lose its HTTP response. */ }
        if (await send(['GET', recordKey]) === (after || null) || await send(command) === 1) return next;
        throw unavailable();
      } finally {
        await send(['EVAL', release, 1, lockKey, lock]).catch(() => {});
      }
    }
  };
}
