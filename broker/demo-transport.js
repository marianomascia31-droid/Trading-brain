import { demoOpenApiRequest, conservativeDemoLimits } from './demo-oms.js';
import { integer, money } from './model.js';
import { brokerWindows } from '../src/broker/calendar.js';
import { randomUUID } from 'node:crypto';

const positive = value => Number.isFinite(value) && value > 0;
const required = (condition, field) => {
  if (!condition) throw Object.assign(new Error(field), { status: 422, code:'DEMO_GUARD' });
};
const nameSide = value => [1,'1','BUY'].includes(value) ? 'BUY' : [2,'2','SELL'].includes(value) ? 'SELL' : null;
const sign = side => side === 'BUY' ? 1 : -1;
const recent = (quote, at) => positive(quote?.bid) && positive(quote.ask) && quote.ask >= quote.bid &&
  Number.isFinite(quote.at) && quote.at <= at && at - quote.at <= conservativeDemoLimits.maxAge;
const convert = (market, currency, at) => {
  if (currency === 'EUR') return 1;
  const fx = market.fx[currency];
  required(fx?.at <= at && at - fx.at <= 15000 && positive(fx.rate), 'Cambio corrente verso EUR assente per ' + (currency ?? 'valuta sconosciuta'));
  return fx.rate * 1.01; // buffer only to reject excessive risk, not for valuing broker P&L
};
const costsPerLot = (publicSpec, market, at) => {
  const broker = publicSpec.tradeSpec, charge = publicSpec.commission;
  const currency = [2,'2','USD_PER_LOT'].includes(charge?.type) ? 'USD' :
    [4,'4','QUOTE_CCY_PER_LOT'].includes(charge?.type) ? publicSpec.quoteCurrency : null;
  required(currency && Number.isSafeInteger(charge.rawRate) && charge.rawRate >= 0 &&
    Number.isSafeInteger(charge.minRaw) && charge.minRaw >= 0, 'Commissione broker per lotto o minimo non verificabili');
  const min = charge.minRaw ? charge.minRaw / 1e8 * convert(market,
    [2,'2','QUOTE_CURRENCY'].includes(broker.minType) ? publicSpec.quoteCurrency : broker.minCurrency, at) : 0;
  return { rate:charge.rawRate / 1e8 * convert(market,currency,at), min };
};
function symbol(market, key, side, at) {
  const publicSpec = Object.hasOwn(market.symbols,key) ? market.symbols[key] : null;
  const details = publicSpec?.tradeSpec, quote = market.quotes[key];
  required(details && positive(details.symbolId), 'Specifiche Open API assenti per ' + key);
  required(positive(publicSpec.tickSize) && positive(details.minVolume) && positive(details.stepVolume) &&
    positive(details.maxVolume) && positive(details.lotVolume) && positive(publicSpec.contractSize),
    'Tick, contratto oppure limiti di volume mancanti per ' + key);
  required(publicSpec.calendar && brokerWindows(publicSpec.calendar,at,at+1).length > 0, 'Sessione dello strumento chiusa o calendario assente');
  required(recent(quote, at), 'Bid/Ask obsoleti o assenti per ' + key);
  const reference = side === 'BUY' ? quote.ask : quote.bid;
  const unit = [1,'1','SYMBOL_DISTANCE_IN_POINTS'].includes(details.distanceType) ? publicSpec.tickSize : null;
  required(unit && details.stopDistance >= 0 && details.stopDistance !== null &&
    details.targetDistance >= 0 && details.targetDistance !== null, 'Distanze minime SL/TP del broker assenti');
  const spec = { ...details, tickSize:publicSpec.tickSize, limitedRisk:false,
    minStopDistance:Math.max(publicSpec.tickSize,details.stopDistance*unit),
    minTargetDistance:Math.max(publicSpec.tickSize,details.targetDistance*unit), slippageInPoints:3 };
  return { publicSpec, spec, quote, reference };
}
const directionStop = (market,side,stop) => sign(side)*((side==='BUY'?market.quote.bid:market.quote.ask)-stop)>=market.spec.minStopDistance;
const round = (value,tick,up) => Number(((up ? Math.ceil(value/tick-1e-8) : Math.floor(value/tick+1e-8))*tick).toFixed(8));
const openPosition = row => [1,'1','POSITION_STATUS_OPEN'].includes(row.positionStatus);
function snapshotRows(market, result) {
  const bySymbol = new Map(Object.entries(market.symbols).map(([name,value]) => [value.tradeSpec?.symbolId,name]));
  const fields = trade => ({ symbol:bySymbol.get(integer(trade?.symbolId)) ?? null, side:nameSide(trade?.tradeSide),
    volume:integer(trade?.volume) });
  return { positions:(result.position ?? []).filter(openPosition).map(row => ({
    ...fields(row.tradeData), id:integer(row.positionId), price:row.price, stop:row.stopLoss, target:row.takeProfit,
    margin:money(row.usedMargin,row.moneyDigits)
  })), pending:(result.order ?? []).map(row=>({...fields(row.tradeData),id:integer(row.orderId)})) };
}
function todayStats(deals, at) {
  required(deals.hasMore === false, 'Storico esecuzioni odierno incompleto');
  const seen = new Set(), closes = [], entries = new Set();
  let openingFees=0;
  for (const deal of deals.deal ?? []) {
    const id = integer(deal.dealId);
    if (!id || seen.has(id) || !positive(integer(deal.executionTimestamp)) || deal.executionTimestamp > at) continue;
    seen.add(id);
    if (![2,3,'2','3','FILLED','PARTIALLY_FILLED'].includes(deal.dealStatus)) continue;
    const value = deal.closePositionDetail;
    if (value) {
      const [gross,swap,commission] = ['grossProfit','swap','commission'].map(key => money(value[key],value.moneyDigits));
      const conversion = value.pnlConversionFee == null ? 0 : money(value.pnlConversionFee,value.moneyDigits);
      required([gross,swap,commission,conversion].every(Number.isFinite), 'Costi e P&L giornaliero non interamente verificabili');
      closes.push({ at:Number(deal.executionTimestamp), net:gross + swap - Math.abs(commission) - Math.abs(conversion) });
    } else {
      const order = integer(deal.orderId);
      required(order > 0, 'ID esecuzione di ingresso assente');
      const fee=money(deal.commission,deal.moneyDigits);
      required(Number.isFinite(fee),'Commissione eseguita all’ingresso non verificabile');
      openingFees+=Math.abs(fee);
      entries.add(order);
    }
  }
  closes.sort((a,b)=>a.at-b.at);
  let lossStreak = 0;
  for (const close of closes) lossStreak = close.net < 0 ? lossStreak + 1 : 0;
  return { dailyPnl:closes.reduce((sum,row)=>sum+row.net,-openingFees), dailyTrades:entries.size, lossStreak };
}

const matchingPrice = (left,right) => Number.isFinite(left) && Number.isFinite(right) && Math.abs(left-right) < 1e-8;
export function confirmedBrokerOrder(command, request, position, order) {
  const id = integer(order?.orderId);
  if (!id || order.clientOrderId !== request.payload.clientOrderId) return null;
  const volume=integer(order.executedVolume);
  const positionId=integer(order.positionId);
  const status=order.orderStatus;
  if ([3,4,5,'3','4','5','ORDER_STATUS_REJECTED','ORDER_STATUS_EXPIRED','ORDER_STATUS_CANCELLED'].includes(status) &&
      (volume === 0 || volume === null && [3,'3','ORDER_STATUS_REJECTED'].includes(status))) return {status:'rejected',brokerId:id};
  if (![2,4,5,'2','4','5','ORDER_STATUS_FILLED','ORDER_STATUS_EXPIRED','ORDER_STATUS_CANCELLED'].includes(status) ||
      !(volume > 0 && volume <= command.volume && positionId > 0)) return null;
  if (!position || integer(position.positionId)!==positionId || !positive(position.price)) return null;
  if (!positive(position.stopLoss) || !positive(position.takeProfit) ||
      sign(command.side)*(position.price-position.stopLoss) <= 0 ||
      sign(command.side)*(position.takeProfit-position.price) <= 0 ||
      Math.abs(position.price-position.stopLoss)*100000 > request.payload.relativeStopLoss + 1.01 ||
      Math.abs(position.price-position.takeProfit)*100000 + 1.01 < request.payload.relativeTakeProfit) {
    return { status:'unprotected',brokerId:id,positionId,filledVolume:volume };
  }
  return { status:volume < command.volume ? 'partial' : 'accepted', brokerId:id, positionId, filledVolume:volume,
    openedAt:integer(position.tradeData?.openTimestamp),entry:position.price,stop:position.stopLoss,target:position.takeProfit,brokerExecution:true };
}

export function createDemoTransport(demo, journal, { clock = Date.now, ensureArm = async () => {} } = {}) {
  const read = (account, key, args) => demo.executionRead(account.id,key,args);
  async function collaudoResult(account, saved) {
    const positionId = saved.positionId;
    const snapshot = await read(account,'reconcile');
    const position = (snapshot.position ?? []).find(row=>integer(row.positionId)===positionId && openPosition(row));
    if(position) return {state:'open',positionId,entry:position.price,stop:position.stopLoss,target:position.takeProfit,
      volumeUnits:integer(position.tradeData?.volume)/100};
    const result = await read(account,'positionDeals',{positionId,fromTimestamp:Math.max(0,saved.sentAt-1000),toTimestamp:clock()});
    const pending = {state:'awaiting-history',positionId};
    if (result.hasMore!==false || !Array.isArray(result.deal)) return pending;
    const trades=new Map();
    for (const deal of result.deal) {
      if (integer(deal.positionId)!==positionId) return pending;
      if (![2,3,'2','3','FILLED','PARTIALLY_FILLED'].includes(deal.dealStatus)) continue;
      const id=integer(deal.dealId);
      if (!(id>0)) return pending;
      trades.set(id,deal);
    }
    let opened=0, closed=0, gross=0, swap=0, commission=0, conversionFee=0;
    for(const deal of trades.values()){
      const close=deal.closePositionDetail;
      const volume=integer(close?.closedVolume??deal.filledVolume);
      const fee=close ? money(close.commission,close.moneyDigits) : money(deal.commission,deal.moneyDigits);
      if (!(volume>0) || fee===null) return pending;
      commission+=Math.abs(fee);
      if(!close) { opened+=volume; continue; }
      const profit=money(close.grossProfit,close.moneyDigits), overnight=money(close.swap,close.moneyDigits);
      const conversion=close.pnlConversionFee==null ? 0 : money(close.pnlConversionFee,close.moneyDigits);
      if ([profit,overnight,conversion].some(value=>value===null)) return pending;
      closed+=volume; gross+=profit; swap+=overnight; conversionFee+=Math.abs(conversion);
    }
    if (!(opened>0 && opened===closed && opened===saved.filledVolume)) return pending;
    return {state:'closed',positionId,volumeUnits:closed/100,currency:'EUR',gross,swap,commission,conversionFee,
      net:gross+swap-commission-conversionFee};
  }
  async function prepare(account, command) {
    const id = account.id, started = clock();
    const [positions, information] = await Promise.all([read(account,'reconcile'),read(account,'trader')]);
    const market = demo.executionMarket(id);
    const at = clock(), trader=information.trader;
    const snapshot = { accountId:id,isLive:false,reconciled:true,at:started,...snapshotRows(market,positions),specs:{},quotes:{} };
    const position = snapshot.positions.find(row=>row.id === command.positionId);
    const side = command.side ?? position?.side;
    const key = command.symbol ?? position?.symbol;
    if (command.action === 'amend' || command.action === 'open') {
      const values = symbol(market,key,side,at);
      snapshot.specs[key] = values.spec;
      snapshot.quotes[key] = values.quote;
      if (command.action === 'amend') {
        required(directionStop(values,side,command.stop), 'SL troppo vicino al lato Bid/Ask di uscita');
        return { command,snapshot };
      }
      required(trader.isLimitedRisk === false && [undefined,0,'0','FULL_ACCESS'].includes(trader.accessRights),
        'Tipo di conto o diritto di trading incompatibile con protezioni relative');
      required(trader.accountType === 0 || trader.accountType === '0' || trader.accountType === 'HEDGED',
        'Tipo di conto hedged non verificato');
      required(values.spec.enabled && (side !== 'SELL' || values.spec.short), 'Ingresso non abilitato dal broker per la direzione scelta');
      required(market.assets.get(integer(trader.depositAssetId))==='EUR', 'Valuta di deposito EUR non verificata');
      required(snapshot.pending.length===0, 'Ordini pendenti presenti. Rischio aggregato non verificabile');
      const [pnl, history] = await Promise.all([read(account,'pnl'),read(account,'deals',{
        fromTimestamp:Math.floor(at/86400000)*86400000,toTimestamp:at,maxRows:200
      })]);
      const openPnL = new Map((pnl.positionUnrealizedPnL ?? []).map(row=>[integer(row.positionId),money(row.netUnrealizedPnL,pnl.moneyDigits)]));
      const balance=money(trader.balance,trader.moneyDigits);
      required(positive(balance) && openPnL.size === snapshot.positions.length && snapshot.positions.every(row =>
        Number.isFinite(openPnL.get(row.id)) && Number.isFinite(row.margin) && row.margin>=0), 'Saldo, margine o P&L flottante non verificabili');
      const floating=[...openPnL.values()].reduce((a,b)=>a+b,0), equity=balance+floating;
      required(positive(equity),'Equity non utilizzabile');
      const scope = demo.executionMarket(id), now=clock();
      const riskQuote=symbol(scope,key,side,now);
      const { spec,publicSpec,reference }=riskQuote;
      snapshot.specs[key]=spec;
      snapshot.quotes[key]=riskQuote.quote;
      const direction=sign(side), tick=spec.tickSize;
      required(command.expiresAt > now && command.issuedAt <= now &&
        Math.abs(reference-command.reference) <= Math.abs(command.reference-command.stop)*.25,
        'Segnale scaduto o prezzo fuori tolleranza');
      const stop=round(command.stop,tick,side==='SELL'), target=round(command.target,tick,side==='BUY');
      required(directionStop(riskQuote,side,stop) && direction*(reference-stop) >= spec.minStopDistance+3*tick &&
        direction*(target-reference) >= spec.minTargetDistance+3*tick &&
        direction*(target-reference)/Math.abs(reference-stop) >= 1,
        'Protezioni troppo vicine oppure rapporto rendimento/rischio inferiore a 1');
      function cashRisk(row, rowSpec, product, rateAt) {
        const rate=convert(scope,product.quoteCurrency,rateAt), fees=costsPerLot(product,scope,rateAt);
        const units=row.volume/100;
        return (Math.abs(row.price-row.stop)+Math.max(.00001,4*rowSpec.tickSize))*units*rate+
          2*Math.max(fees.min,fees.rate*row.volume/rowSpec.lotVolume);
      }
      const aggregate=snapshot.positions.reduce((sum,row)=>{
        const product=scope.symbols[row.symbol];
        required(product?.tradeSpec?.lotVolume && product.tickSize && positive(row.stop) && positive(row.price) &&
          positive(row.volume) && row.side, 'Posizione senza protezione o specifiche verificabili');
        return sum+cashRisk(row,{...product.tradeSpec,tickSize:product.tickSize},product,now);
      },0);
      const budget=Math.min(conservativeDemoLimits.riskPerTrade,
        conservativeDemoLimits.aggregateRisk-aggregate,conservativeDemoLimits.correlatedRisk-aggregate,
        equity*Math.min(command.riskPercent,conservativeDemoLimits.riskPercent)/100);
      let low=-1,high=command.purpose==='collaudo-demo' ? 1 :
        Math.floor((spec.maxVolume-spec.minVolume)/spec.stepVolume)+1;
      while(high-low>1) {
        const middle=Math.floor((low+high)/2);
        const volume=spec.minVolume+middle*spec.stepVolume;
        const risk=cashRisk({price:reference,stop,volume},spec,publicSpec,now);
        if(risk<=budget) low=middle;
        else high=middle;
      }
      required(low>=0,'Il lotto minimo supera il rischio consentito');
      const volume=spec.minVolume+low*spec.stepVolume;
      const estimate=await read(account,'margin',{ symbolId:spec.symbolId,volume:[volume] });
      const row=estimate.margin?.find(item=>integer(item.volume)===volume);
      const margin=money(side==='BUY'?row?.buyMargin:row?.sellMargin,estimate.moneyDigits);
      const cash=cashRisk({price:reference,stop,volume},spec,publicSpec,now);
      required(positive(margin),'Margine atteso dal broker assente');
      const free=equity-snapshot.positions.reduce((sum,row)=>sum+row.margin,0);
      const stats=todayStats(history,at);
      const drawdown=await journal.observe(equity,balance);
      Object.assign(snapshot,stats,{ equity,freeMargin:Math.min(free,equity/2),drawdownPercent:drawdown,
        dailyPnl:stats.dailyPnl + Math.min(0,floating),aggregateRisk:aggregate,
        correlatedRisk:{[key]:aggregate}, orderRisk:{[command.id]:{ cash,margin }} });
      return { snapshot,command:{...command,volume,stop,target} };
    }
    if (command.action === 'partial-close') {
      const product = market.symbols[key];
      required(product?.tradeSpec,'Specifiche del volume parziale mancanti');
      snapshot.specs[key]=product.tradeSpec;
    }
    return { command,snapshot };
  }
  async function lookup(account, saved, event) {
    const command=saved.command;
    if (!command) return null;
    const snapshot=await read(account,'reconcile');
    const exactPositions=snapshot.position ?? [];
    if (command.action==='open') {
      const orders=await read(account,'orders',{fromTimestamp:Math.max(0,saved.sentAt-1000),toTimestamp:clock()});
      const order=(orders.order??[]).find(row=>row.clientOrderId===saved.request.payload.clientOrderId) ??
        (event?.order?.clientOrderId===saved.request.payload.clientOrderId ? event.order : null);
      const position=exactPositions.find(item=>integer(item.positionId)===integer(order?.positionId) && openPosition(item));
      return confirmedBrokerOrder(command,saved.request,position,order);
    }
    // A reconciled state proves that a request need not be repeated. Without a
    // correlated execution event, the change is not attributed to Trading Brain.
    const position=exactPositions.find(row=>integer(row.positionId)===command.positionId && openPosition(row));
    let achieved=false;
    if(command.action==='amend') achieved=matchingPrice(position?.stopLoss,command.stop)&&matchingPrice(position?.takeProfit,command.target);
    if(command.action==='close') achieved=!position;
    if(command.action==='partial-close') achieved=integer(position?.tradeData?.volume)===saved.previousVolume-command.volume;
    if(command.action==='cancel') achieved=!(snapshot.order??[]).some(row=>integer(row.orderId)===command.orderId);
    if (!achieved) return null;
    const related = event && (command.action==='cancel' ? integer(event.order?.orderId)===command.orderId :
      integer(event.position?.positionId ?? event.deal?.positionId ?? event.order?.positionId)===command.positionId);
    return { status:'accepted',brokerId:integer(event?.order?.orderId),positionId:command.positionId ?? null,
      verifiedState:true, brokerExecution:Boolean(related && positive(integer(event.deal?.filledVolume))),filledVolume:related?integer(event.deal?.filledVolume):null };
  }
  return { prepare, lookup, collaudoResult,
    collaudoIntent(account,key,side) {
      required(['BUY','SELL'].includes(side),'Direzione del collaudo assente');
      const at=clock();
      const {spec,quote,reference}=symbol(demo.executionMarket(account.id),key,side,at);
      const tick=spec.tickSize, direction=sign(side);
      const distance=spec.minStopDistance+(quote.ask-quote.bid)+5*tick;
      const stop=round(reference-direction*distance,tick,side==='SELL');
      const target=round(reference+direction*Math.max(spec.minTargetDistance+5*tick,Math.abs(reference-stop)+tick),tick,side==='BUY');
      return { id:'collaudo-'+randomUUID(),action:'open',mode:'manual',symbol:key,side,
        riskPercent:conservativeDemoLimits.riskPercent,issuedAt:at,expiresAt:at+60000,reference,stop,target };
    },
    manifest(command,snapshot) {
      return { command,request:demoOpenApiRequest(command,snapshot),
        previousVolume:snapshot.positions.find(row=>row.id===command.positionId)?.volume ?? null };
    },
    async submit(account,_command,saved) {
      const {command,request}=saved;
      const event=await demo.executionSubmit(account.id,request,async()=>{
        await journal.assertLease();
        if (command.action==='open' || command.mode==='automatic') await ensureArm();
        if (command.action==='open') {
          const market=demo.executionMarket(account.id), now=clock();
          const current=symbol(market,command.symbol,command.side,now);
          required(now-saved.sentAt<15000 && now<command.expiresAt && Math.abs(current.reference-request.payload.baseSlippagePrice)<current.spec.tickSize/2 &&
            (current.quote.ask-current.quote.bid)/current.spec.tickSize<=conservativeDemoLimits.maxSpreadTicks,
            'Quotazione variata fra verifica e invio');
        }
      });
      demo.invalidatePortfolio();
      if(event.rejected===true || [7,8,'7','8','ORDER_REJECTED','ORDER_CANCEL_REJECTED'].includes(event.executionType))
        return { status:'rejected' };
      return lookup(account,saved,event);
    }
  };
}
