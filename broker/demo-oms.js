import { createHash } from 'node:crypto';

export const demoAvailability = Object.freeze({mode:'demo',enabled:false,scope:'accounts',requiredScope:'trading',
  reason:'Trading cTrader demo disattivato. Servono consenso esplicito, autorizzazione trading e verifica del conto.'});
const keyPattern=/^[A-Za-z0-9._|-]{12,120}$/;
const operations=new Set(['open','amend','partial-close','close','cancel']);
const positive=value=>Number.isFinite(value)&&value>0;
const fingerprint=command=>createHash('sha256').update(JSON.stringify(command)).digest('hex');

export function demoAuthorization(callback,urlState) {
  if(typeof urlState!=='string'||!/^[A-Za-z0-9_-]{32,100}$/.test(urlState))throw Error('Stato OAuth non valido');
  const redirect=new URL(callback.redirect);
  if(redirect.protocol!=='https:'||redirect.username||redirect.password||redirect.hash)throw Error('Callback HTTPS richiesta');
  const url=new URL('https://id.ctrader.com/my/settings/openapi/grantingaccess/');
  url.search=new URLSearchParams({client_id:callback.clientId,redirect_uri:redirect.href,scope:'trading',product:'web',state:urlState});
  return url.href;
}

function commandFrom(intent,account, serverSizing) {
  if(!intent||!keyPattern.test(intent.id)||!operations.has(intent.action))throw Error('Operazione demo non valida');
  const {id,action,positionId,orderId,side,symbol,volume,stop,target,issuedAt,expiresAt,riskPercent,reference,mode}=intent;
  const collaudo = serverSizing && id.startsWith('collaudo-');
  if (collaudo && (action !== 'open' || mode !== 'manual' || intent.confirmCollaudo !== true)) {
    throw Error('Collaudo demo riservato alla conferma manuale esplicita');
  }
  if(action==='open'&&(!['BUY','SELL'].includes(side)||!positive(stop)||!positive(target)||(!serverSizing&&!positive(volume))))throw Error('Ingresso demo senza protezioni');
  if(['amend','partial-close','close'].includes(action)&&!Number.isSafeInteger(positionId))throw Error('Posizione demo non valida');
  if(action==='cancel'&&!Number.isSafeInteger(orderId))throw Error('Ordine demo non valido');
  if(action==='partial-close'&&!positive(volume))throw Error('Volume parziale non valido');
  if(action==='amend'&&(!positive(stop)||!positive(target)))throw Error('Protezione demo non valida');
  if (serverSizing && action === 'open' && (typeof symbol !== 'string' || symbol.length > 30 ||
      !Number.isSafeInteger(issuedAt) || !Number.isSafeInteger(expiresAt) || expiresAt <= issuedAt ||
      expiresAt-issuedAt > 300000 || !positive(riskPercent) || riskPercent > conservativeDemoLimits.riskPercent ||
      !positive(reference) || !['manual','automatic'].includes(mode))) throw Error('Rischio o validità del segnale demo non validi');
  return {id,action,account:account.id,positionId,orderId,side,symbol,volume:serverSizing && action==='open'?undefined:volume,stop,target,
    ...(collaudo ? { purpose:'collaudo-demo' } : {}),
    ...(serverSizing && action==='open' ? {issuedAt,expiresAt,riskPercent,reference,mode} : mode==='automatic' ? {mode} : {})};
}
const onGrid=(volume, minimum, step)=>positive(step)&&volume>=minimum&&Math.abs((volume-minimum)/step-Math.round((volume-minimum)/step))<1e-7;

function preflight(command,account,snapshot,limits,at) {
  if(!snapshot||snapshot.accountId!==account.id||snapshot.isLive!==false||!snapshot.reconciled||!Array.isArray(snapshot.positions)||
    !Array.isArray(snapshot.pending)||!Number.isFinite(snapshot.at)||at<snapshot.at||at-snapshot.at>limits.maxAge)throw Error('Conto demo da riconciliare');
  if(command.action==='cancel'){
    if(!snapshot.pending.some(order=>order.id===command.orderId))throw Error('Ordine non presente sul conto demo');
    return;
  }
  if(command.action!=='open'){
    const position=snapshot.positions.find(row=>row.id===command.positionId);
    if(!position)throw Error('Posizione non presente sul conto demo');
    if(command.action==='partial-close'){
      const spec=snapshot.specs?.[position.symbol];
      if(!spec||!onGrid(command.volume,spec.minVolume,spec.stepVolume)||!onGrid(position.volume-command.volume,spec.minVolume,spec.stepVolume)){
        throw Error('Volume parziale o residuo fuori griglia');
      }
    }
    if(command.action==='amend'){
      const spec=snapshot.specs?.[position.symbol], quote=snapshot.quotes?.[position.symbol];
      checkProtection(command,spec,quote,position.side,at,limits.maxAge);
      if(!positive(position.stop)||(position.side==='BUY'?command.stop<position.stop:command.stop>position.stop))throw Error('Aumento del rischio su posizione esistente');
    }
    return;
  }
  const spec=snapshot.specs?.[command.symbol], quote=snapshot.quotes?.[command.symbol];
  const risk=snapshot.orderRisk?.[command.id];
  checkProtection(command,spec,quote,command.side,at,limits.maxAge);
  if(!onGrid(command.volume,spec.minVolume,spec.stepVolume)||!positive(spec.maxVolume)||command.volume>spec.maxVolume)throw Error('Volume non ammesso dal broker');
  if((quote.ask-quote.bid)/spec.tickSize>limits.maxSpreadTicks)throw Error('Spread oltre limite');
  if(!Number.isFinite(snapshot.dailyPnl)||!Number.isFinite(snapshot.drawdownPercent)||!positive(snapshot.equity)||
    !Number.isSafeInteger(snapshot.lossStreak)||!Number.isSafeInteger(snapshot.dailyTrades)||!Number.isFinite(snapshot.freeMargin)||
    !Number.isFinite(snapshot.aggregateRisk)||!positive(risk?.cash)||!positive(risk?.margin)||risk.cash>limits.riskPerTrade||
    risk.cash>snapshot.equity*limits.riskPercent/100||risk.margin>snapshot.freeMargin||
    risk.cash+snapshot.aggregateRisk>limits.aggregateRisk||snapshot.dailyPnl<=-limits.dailyLoss||
    snapshot.drawdownPercent>=limits.drawdownPercent||snapshot.lossStreak>=limits.lossStreak||
    snapshot.dailyTrades>=limits.dailyTrades||snapshot.positions.length+snapshot.pending.length>=limits.positions||
    !Number.isFinite(snapshot.correlatedRisk?.[command.symbol])||snapshot.correlatedRisk[command.symbol]+risk.cash>limits.correlatedRisk){
    throw Error('Limiti capitale demo o stima del rischio indisponibile');
  }
  if(snapshot.positions.some(row=>row.symbol===command.symbol)||snapshot.pending.some(row=>row.symbol===command.symbol))
    throw Error('Esposizione demo già presente sullo strumento');
}

function checkProtection(command,spec,quote,side,at,maxAge) {
  if(!positive(spec?.tickSize)||!positive(spec?.minStopDistance)||!positive(spec?.minTargetDistance)||!positive(quote?.bid)||
    quote.ask<quote.bid||!positive(quote.ask)||!Number.isFinite(quote.at)||quote.at>at||at-quote.at>maxAge)throw Error('Quotazione o specifiche broker insufficienti');
  const direction=side==='BUY'?1:-1, reference=side==='BUY'?quote.ask:quote.bid;
  if(direction*(reference-command.stop)<spec.minStopDistance||direction*(command.target-reference)<spec.minTargetDistance||
    ![command.stop,command.target].every(p=>Math.abs(p/spec.tickSize-Math.round(p/spec.tickSize))<1e-6)){
    throw Error('Distanza minima o tick di stop e target non validi');
  }
}

export const conservativeDemoLimits=Object.freeze({riskPerTrade:5,riskPercent:.5,aggregateRisk:10,dailyLoss:15,drawdownPercent:5,
  lossStreak:3,dailyTrades:5,positions:2,correlatedRisk:8,maxSpreadTicks:30,maxAge:15_000});

// Le prenotazioni e il lock per conto richiedono atomiche lato datastore.
// Un comando già prenotato resta in stato ambiguo finché il broker non lo riconcilia.
export function createDemoOms({journal,transport,verifiedAccount,enabled=false,clock=Date.now,limits=conservativeDemoLimits}) {
  if(Object.keys(conservativeDemoLimits).some(key=>!positive(limits[key])))throw Error('Configurazione di rischio demo non valida');
  async function account() {
    if(!enabled)throw Error(demoAvailability.reason);
    const value=await verifiedAccount();
    if(value?.isLive!==false||value?.scope!=='trading'||!Number.isSafeInteger(value.id)||value.id<=0||value.consent!==true)
      throw Error('Conto demo e consenso trading verificati dal server richiesti');
    return value;
  }
  return {
    async previewCollaudo(intent) {
      const session=await account();
      const command=commandFrom({...intent,confirmCollaudo:true},session,true);
      if (command.purpose!=='collaudo-demo') throw Error('Identificativo di collaudo non valido');
      if (await journal.halted(session.id) || await journal.unresolved(session.id)) throw Error('Ingressi demo sospesi o da riconciliare');
      const ready=await transport.prepare(session,command);
      preflight(ready.command,session,ready.snapshot,limits,clock());
      const { volume,stop,target }=ready.command;
      return {id:command.id,purpose:command.purpose,symbol:command.symbol,side:command.side,reference:command.reference,
        stop,target,volumeUnits:volume/100,...ready.snapshot.orderRisk[command.id],expiresAt:command.expiresAt};
    },
    async execute(intent) {
      const session=await account(), id=session.id, command=commandFrom(intent,session,Boolean(transport.prepare)), digest=fingerprint(command);
      return journal.exclusive(id,async()=>{
        const prior=await journal.get(id,command.id);
        if(prior) {
          if(prior.digest!==digest)throw Error('Identificativo riutilizzato per un comando differente');
          return prior;
        }
        if(command.action==='open'&&(await journal.halted(id)||await journal.unresolved(id)))throw Error('Ingressi demo sospesi o da riconciliare');
        if (await journal.unresolvedPosition?.(id,command.positionId,command.orderId)) throw Error('Posizione o ordine da riconciliare');
        const ready=transport.prepare ? await transport.prepare(session,command) : { command,snapshot:await transport.snapshot(session,command) };
        preflight(ready.command,session,ready.snapshot,limits,clock());
        const pending={digest,status:'unconfirmed',sentAt:clock(),
          ...(transport.manifest ? transport.manifest(ready.command,ready.snapshot) : {})};
        await journal.reserve(id,command.id,pending);
        let result;
        try {result=await transport.submit(session,ready.command,pending);}
        catch {return pending;}
        if(!['accepted','partial','rejected','unprotected'].includes(result?.status))return pending;
        const recorded={...pending,...result,brokerId:result.brokerId??null,filledVolume:result.filledVolume??null};
        await journal.complete(id,command.id,recorded);
        return recorded;
      });
    },
    async reconcile(commandId) {
      const session=await account(), id=session.id;
      if(!keyPattern.test(commandId))throw Error('Identificativo demo non valido');
      return journal.exclusive(id,async()=>{
        const saved=await journal.get(id,commandId);
        if(!['unconfirmed','unprotected'].includes(saved?.status))return saved;
        const match=await transport.lookup(session,transport.manifest?saved:commandId);
        if(!['accepted','partial','rejected','unprotected'].includes(match?.status))return saved;
        const resolved={...saved,...match,brokerId:match.brokerId??null,filledVolume:match.filledVolume??null};
        await journal.complete(id,commandId,resolved);
        return resolved;
      });
    },
    async halt() { const session=await account();await journal.exclusive(session.id,()=>journal.halt(session.id)); }
  };
}

// Pure protocol compilation. A separate authorized demo channel would still
// have to confirm fills and broker-side protection before exposing execution.
export function demoOpenApiRequest(command,snapshot) {
  const id=command.account;
  if(!Number.isSafeInteger(id)||snapshot?.accountId!==id||snapshot.isLive!==false)throw Error('Messaggio riservato al conto demo');
  const account={ctidTraderAccountId:id};
  if(command.action==='cancel')return {message:'ProtoOACancelOrderReq',payload:{...account,orderId:command.orderId}};
  if(command.action==='amend')return {message:'ProtoOAAmendPositionSLTPReq',payload:{...account,positionId:command.positionId,
    stopLoss:command.stop,takeProfit:command.target}};
  if(['close','partial-close'].includes(command.action)){
    const position=snapshot.positions.find(item=>item.id===command.positionId);
    const volume=command.action==='close'?position?.volume:command.volume;
    if(!Number.isSafeInteger(volume)||volume<=0)throw Error('Volume Open API in centesimi di unità richiesto');
    return {message:'ProtoOAClosePositionReq',payload:{...account,positionId:command.positionId,volume}};
  }
  if(command.action!=='open')throw Error('Messaggio demo non consentito');
  const spec=snapshot.specs?.[command.symbol], quote=snapshot.quotes?.[command.symbol];
  const base=command.side==='BUY'?quote?.ask:quote?.bid,direction=command.side==='BUY'?1:-1;
  const relativeStopLoss=Math.ceil(direction*(base-command.stop)*100000-1e-8);
  const relativeTakeProfit=Math.floor(direction*(command.target-base)*100000+1e-8);
  if(!Number.isSafeInteger(spec?.symbolId)||!Number.isSafeInteger(spec?.slippageInPoints)||spec.slippageInPoints<=0||
    !Number.isSafeInteger(command.volume)||command.volume<=0||!Number.isSafeInteger(relativeStopLoss)||relativeStopLoss<=0||
    !Number.isSafeInteger(relativeTakeProfit)||relativeTakeProfit<=0||spec.limitedRisk!==false) {
    throw Error('Specifica ordine, slippage o protezioni demo non confermati');
  }
  return {message:'ProtoOANewOrderReq',payload:{...account,symbolId:spec.symbolId,orderType:'MARKET_RANGE',
    tradeSide:command.side,volume:command.volume,timeInForce:'IMMEDIATE_OR_CANCEL',clientOrderId:
      command.purpose==='collaudo-demo'?'collaudo-'+fingerprint(command).slice(0,40):fingerprint(command).slice(0,50),baseSlippagePrice:base,
    slippageInPoints:spec.slippageInPoints,relativeStopLoss,relativeTakeProfit}};
}
