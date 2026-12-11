import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

// Redis serializes each account. The separate unresolved counter prevents a
// new entry even after the process that sent a prior command has been lost.
const mutation = `
if redis.call("GET", KEYS[1]) ~= ARGV[1] then return "lease-lost" end
local action = ARGV[2]
if action == "halt" then redis.call("HSET", KEYS[2], "halt", "1"); return "ok" end
local field = "order:" .. ARGV[3]
if action == "reserve" then
  if redis.call("HEXISTS", KEYS[2], field) == 1 then return "duplicate" end
  if redis.call("HLEN", KEYS[2]) > 20000 then return "full" end
  redis.call("HSET", KEYS[2], field, ARGV[4])
  redis.call("HINCRBY", KEYS[2], "unresolved", 1)
  return "ok"
end
local previous = redis.call("HGET", KEYS[2], field)
if not previous or cjson.decode(previous).status ~= "unconfirmed" then return "missing" end
redis.call("HSET", KEYS[2], field, ARGV[4])
redis.call("HINCRBY", KEYS[2], "unresolved", -1)
return "ok"
`;
const release='if redis.call("GET",KEYS[1])==ARGV[1] then return redis.call("DEL",KEYS[1]) end return 0';

export function createUpstashDemoJournal({url,token,namespace},fetcher=fetch) {
  const endpoint=new URL(url);
  if(endpoint.protocol!=='https:'||endpoint.username||endpoint.password||endpoint.search||endpoint.hash||
    !token||!/^[-a-zA-Z0-9_]{3,48}$/.test(namespace??''))throw Error('Configurazione archivio demo non valida');
  const storage=new AsyncLocalStorage();
  const key=id=>{
    if(!Number.isSafeInteger(id)||id<=0)throw Error('Conto archivio demo non valido');
    return 'trading-brain:demo:'+namespace+':{'+id+'}';
  };
  async function send(command) {
    try {
      const response=await fetcher(endpoint.href,{method:'POST',redirect:'error',signal:AbortSignal.timeout(4500),
        headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(command)});
      const value=await response.json();
      if(response.ok&&Object.hasOwn(value,'result')&&!value.error)return value.result;
    } catch { }
    throw Error('Archivio ordini demo indisponibile');
  }
  async function mutate(id,action,order='',value=null) {
    const lease=storage.getStore();
    if(lease?.id!==id)throw Error('Lease conto demo assente');
    if(action==='reserve'&&value?.status!=='unconfirmed')throw Error('Prenotazione demo non valida');
    if(action==='complete'&&!['accepted','partial','rejected'].includes(value?.status))throw Error('Esito demo non valido');
    const record=value?JSON.stringify(value):'';
    const result=await send(['EVAL',mutation,2,key(id)+':lease',key(id),lease.nonce,action,order,record]);
    if(result!=='ok')throw Error('Aggiornamento journal demo rifiutato');
  }
  async function field(id,name){return send(['HGET',key(id),name]);}
  return {
    async exclusive(id, action) {
      const lock=key(id)+':lease', nonce=randomUUID();
      if(await send(['SET',lock,nonce,'NX','PX',60000])!=='OK')throw Error('Conto demo già in elaborazione');
      try {return await storage.run({id,nonce},action);}
      finally {await send(['EVAL',release,1,lock,nonce]).catch(()=>{});}
    },
    async get(id,order){const value=await field(id,'order:'+order);return value?JSON.parse(value):null;},
    async halted(id){return await field(id,'halt')==='1';},
    async unresolved(id){return Number(await field(id,'unresolved')??0)>0;},
    reserve:(id,order,value)=>mutate(id,'reserve',order,value),
    complete:(id,order,value)=>mutate(id,'complete',order,value),
    halt:id=>mutate(id,'halt')
  };
}
// Adapt the encrypted account record and its fenced writer to the OMS.
export function accountJournal(record, write, assertLease) {
  return {
    exclusive: (_id, run) => run(),
    get: (_id, key) => Object.hasOwn(record.orders, key) ? record.orders[key] : undefined,
    halted: () => !record.arm,
    unresolved: () => Object.values(record.orders).some(item => item.status === 'unconfirmed' || item.status === 'unprotected'),
    unresolvedPosition: (_id,positionId,orderId) => Object.values(record.orders).some(item => item.status === 'unconfirmed' &&
      (positionId != null && item.command?.positionId===positionId || orderId != null && item.command?.orderId===orderId)),
    async reserve(_id, key, item) {
      if (Object.hasOwn(record.orders, key)) throw new Error('Comando già registrato');
      if (Object.keys(record.orders).length >= 2500) throw new Error('Archivio ordini demo al limite');
      record.orders[key] = item;
      await write();
    },
    async complete(_id, key, item) { record.orders[key] = item; await write(); },
    async halt() { record.arm = null; await write(); },
    assertLease,
    async observe(equity, balance) {
      const peak = Math.max(record.peak ?? balance, equity);
      if (record.peak !== peak) { record.peak = peak; await write(); }
      return (peak - equity) / peak * 100;
    }
  };
}
