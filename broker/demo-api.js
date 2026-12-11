import { accountJournal } from './demo-journal.js';
import { createDemoOms, demoAvailability } from './demo-oms.js';
import { createDemoTransport } from './demo-transport.js';
import { createHash } from 'node:crypto';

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
  entry:item.entry,openedAt:item.openedAt,brokerExecution:item.brokerExecution,purpose:item.command?.purpose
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
  const collaudoOpening = record => {
    const saved=Object.hasOwn(record.orders,input.id) ? record.orders[input.id] : null;
    if(saved?.command?.purpose!=='collaudo-demo' || saved.command.account!==account) refuse('Collaudo demo non trovato',404);
    return saved;
  };
  if(action==='demo-collaudo-result' && req.method==='POST'){
    const record=await vault.readExecutionAccount(account);
    const opening=collaudoOpening(record);
    const closeId='close-check-'+createHash('sha256').update(input.id).digest('hex');
    const exit=record.orders[closeId];
    const result=opening.positionId && ['accepted','partial','unprotected'].includes(opening.status) ?
      await createDemoTransport(session.demo,null,{clock}).collaudoResult(identity,opening) : {state:opening.status};
    return json(res,200,{ ...result, opening:publicRecord(input.id,opening),
      ...(exit ? {closing:publicRecord(closeId,exit)} : {}) });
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
    if(action==='demo-collaudo-preview' && req.method==='POST'){
      const arm=await armed(record);
      if(arm?.mode!=='manual') {
        if(input.confirmManual!==true || arm?.mode==='automatic' ||
            (record.arm?.mode==='automatic' && record.arm.until>clock() &&
              record.arm.fence===await vault.executionFence(account))) {
          refuse('Ferma la modalità automatica o conferma la preparazione manuale del collaudo');
        }
        record.arm={mode:'manual',session:session.id,until:clock()+900000,fence:await vault.executionFence(account)};
        await save();
      }
      const manualArm=await armed(record);
      if(manualArm?.mode!=='manual') refuse('Avvio manuale interrotto');
      const intent=transport.collaudoIntent(identity,input.symbol,input.side);
      const preview=await oms.previewCollaudo(intent);
      record.collaudo={session:session.id,armUntil:manualArm.until,intent};
      await save();
      return json(res,200,preview);
    }
    if(action==='demo-collaudo-close' && req.method==='POST'){
      const opening=collaudoOpening(record);
      if(input.confirmClose!==true || !Number.isSafeInteger(opening.positionId) ||
          !['accepted','partial','unprotected'].includes(opening.status)) refuse('Conferma esplicita per la chiusura del collaudo richiesta');
      const id='close-check-'+createHash('sha256').update(input.id).digest('hex');
      const result=await oms.execute({id,action:'close',positionId:opening.positionId});
      return json(res,result.status==='unconfirmed' ? 202 : 200,publicRecord(id,result));
    }
    if(action==='demo-order' && req.method==='POST'){
      if(typeof input.id!=='string') refuse('Identificativo comando obbligatorio',400);
      const arm=await armed(record);
      let intent=input;
      if(input.id.startsWith('collaudo-')){
        const plan=record.collaudo;
        if(input.confirmCollaudo!==true || !plan || plan.session!==session.id || plan.intent.id!==input.id ||
            plan.armUntil!==arm?.until || (!record.orders[input.id] && plan.intent.expiresAt<=clock())){
          refuse('Serve la conferma esplicita di un collaudo ancora valido');
        }
        intent={...plan.intent,confirmCollaudo:true};
      }
      if ((intent.action==='open' || intent.mode==='automatic') && arm?.mode!==intent.mode) refuse('Avvia la modalità demo corrispondente prima di inviare');
      const item=await oms.execute(intent);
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
