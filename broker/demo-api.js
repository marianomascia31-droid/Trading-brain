import { accountJournal } from './demo-journal.js';
import { createDemoOms, demoAvailability } from './demo-oms.js';
import { createDemoTransport } from './demo-transport.js';

const refuse = (message,status=409) => { throw Object.assign(new Error(message), { status }); };
async function body(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) refuse('Richiesta JSON richiesta',400);
  const bytes = [];
  let size=0;
  for await (const chunk of req) {
    size+=chunk.byteLength;
    if(size>8192) refuse('Richiesta troppo grande',400);
    bytes.push(chunk);
  }
  let value;
  try { value=JSON.parse(Buffer.concat(bytes).toString('utf8')); } catch { refuse('JSON non valido',400); }
  if(!value || Array.isArray(value) || typeof value!=='object') refuse('Comando non valido',400);
  return value;
}
const publicRecord = (id,item) => ({
  id,status:item.status,action:item.command?.action,sentAt:item.sentAt,brokerId:item.brokerId,positionId:item.positionId,
  filledVolume:item.filledVolume,volume:item.command?.volume,stop:item.stop,target:item.target,
  entry:item.entry,openedAt:item.openedAt,brokerExecution:item.brokerExecution
});
export async function executionAction({ action, req, res, json, session, vault, settings, clock=Date.now }) {
  const account=settings.executionAccount;
  const permitted=Boolean(settings.executionEnabled && vault?.executionAccount && session.tradingAccount===account);
  if (!permitted) {
    if(action==='demo-control' && req.method==='GET'){
      return json(res,200,{ ...demoAvailability, configured:Boolean(settings.executionEnabled), consentRequired:Boolean(settings.executionEnabled) });
    }
    refuse('Trasporto Pepperstone demo disabilitato o autorizzazione mancante',403);
  }
  if(action==='demo-stop' && req.method==='POST') {
    await vault.stopExecution(account);
    return json(res,200,{ halted:true });
  }
  const input=req.method==='POST' ? await body(req) : {};
  const identity=action==='demo-control' ? null : await session.demo.executionIdentity();
  if (action!=='demo-control' && (identity?.id!==account || identity.isLive!==false || identity.scope!=='trading')) refuse('Conto Pepperstone demo non verificato',403);
  async function armed(record) {
    const current=record.arm;
    return current && current.session===session.id && clock()<current.until && current.fence===await vault.executionFence(account) ? current : null;
  }
  if(action==='demo-control' && req.method==='GET'){
    const record=await vault.readExecutionAccount(account), arm=await armed(record);
    return json(res,200,{ enabled:true, configured:true, permitted:true, scope:'trading', account,
      mode:arm?.mode ?? null, until:arm?.until ?? null,
      orders:Object.entries(record.orders).slice(-40).reverse().map(([id,item])=>publicRecord(id,item)) });
  }
  return vault.executionAccount(account,async(record,save,assertLease)=>{
    if(action==='demo-arm' && req.method==='POST'){
      if(input.confirm!==true || !['manual','automatic'].includes(input.mode)) refuse('Conferma esplicita per la modalità demo richiesta',400);
      record.arm={ mode:input.mode, session:session.id, until:clock()+900000, fence:await vault.executionFence(account) };
      await save();
      return json(res,200,{mode:record.arm.mode,until:record.arm.until});
    }
    const journal=accountJournal(record,save,assertLease);
    const transport=createDemoTransport(session.demo,journal,{clock,ensureArm:async()=>{
      if(!(await armed(record))) refuse('Avvio demo scaduto o interrotto');
    }});
    const oms=createDemoOms({ journal,transport,verifiedAccount:()=>identity,enabled:true,clock });
    if(action==='demo-order' && req.method==='POST'){
      if ((input.action==='open' || input.mode==='automatic') && (await armed(record))?.mode!==input.mode) refuse('Avvia la modalità demo corrispondente prima di inviare');
      if(typeof input.id!=='string') refuse('Identificativo comando obbligatorio',400);
      const item=await oms.execute(input);
      return json(res,item.status==='unconfirmed' ? 202 : 200,publicRecord(input.id,item));
    }
    if(action==='demo-reconcile' && req.method==='POST'){
      if(typeof input.id!=='string') refuse('Identificativo comando obbligatorio',400);
      const item=await oms.reconcile(input.id);
      if(!item) refuse('Comando non presente',404);
      return json(res,item.status==='unconfirmed' ? 202 : 200,publicRecord(input.id,item));
    }
    refuse('Operazione demo non disponibile',404);
  });
}
