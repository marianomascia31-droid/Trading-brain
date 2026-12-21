// Momentum Selective 1.0 — only the server-side Telegram watch, no execution.
import {baseline,strongest} from '../src/strategy.js';
import {measureMomentum} from '../src/intelligence/momentum.js';
import {measureVolatility} from '../src/intelligence/volatility.js';
import {advanceStructure,createStructure} from '../src/intelligence/structure.js';
import {GRACE,frames,hasGap,inspectBars,instrumentFor} from '../src/market.js';
import {validateHistory} from '../src/broker/client.js';
import {quoteIsFresh} from '../src/terminal/execution.js';
import {sizeSignal,sessionIssue} from '../src/live/assistant.js';

export const VERSION='Momentum Selective 1.0';
export const noTrade=reason=>({action:'NO TRADE',reason});
const sign=trend=>trend==='up'?1:trend==='down'?-1:0;

export function confirmedSeries(symbol,spec,frame,result,at) {
  const instrument={...instrumentFor(symbol),brokerSource:'ctrader',brokerCalendar:spec.calendar};
  const {bars,validation}=validateHistory(result,instrument,frame,at);
  if(validation.blocked) return [];
  const {confirmed,stale}=inspectBars(instrument,frame,bars,at);
  if(stale || !confirmed.length) return [];
  const tail=confirmed.slice(-300);
  let start=0;
  for(let i=1;i<tail.length;i++)
    if(hasGap(instrument,tail[i-1].end,tail[i].t)) start=i;
  return tail.slice(start);
}

export function evidence(rows,frame) {
  if(frame==='H1') return measureMomentum(rows);
  const structure=createStructure(), window=[];
  for(const bar of rows) {
    window.push(bar);
    advanceStructure(structure,window,bar.end+GRACE);
  }
  return structure.internal;
}

export function positionBlock(snapshot,brokerName,at) {
  if(!brokerName || !Array.isArray(snapshot?.positions) || !(snapshot.at<=at && at-snapshot.at<=10000))
    return 'Portafoglio da verificare';
  if(snapshot.positions.some(row=>!row.symbol || /^ID /.test(row.symbol) || row.symbol===brokerName)) return 'Posizione già aperta o simbolo incerto';
  return null;
}

export function terms(side,stop,target,quote,at) {
  if(!quoteIsFresh(quote,at)) return null;
  const entry=side>0?quote.ask:quote.bid;
  const loss=side*(entry-stop), reward=side*(target-entry), spread=quote.ask-quote.bid;
  if(!(loss>0 && reward>0 && spread<=loss*.1 && reward/loss>=1.5)) return null;
  return {entry,spread,rr:reward/loss};
}

// State belongs to account + symbol, not to an Android session or a candle.
// On reversal the contrary break must occur AFTER the last signal.
export function setupPhase(memory,structure,m15,at) {
  const current=structure.breaks.at(-1), side=sign(current?.direction);
  if(memory.side && !memory.invalidatedAt) {
    const breach=m15.find(b=>b.end>memory.end && memory.side*(b.c-memory.boundary)<0);
    const flip=structure.breaks.find(b=>b.confirmedAt>memory.end && sign(b.direction)===-memory.side);
    if(breach || flip) memory.invalidatedAt=Math.min(breach?.end??Infinity,flip?.confirmedAt??Infinity);
  }
  if(memory.side && !memory.invalidatedAt) return noTrade('Setup già segnalato, attesa invalidazione M15');
  if(!side || current.confirmedAt+GRACE>at || current.confirmedAt<=(memory.invalidatedAt??0) ||
     current.confirmedAt<=(memory.end??0)) return noTrade('Attesa nuova rottura M15 confermata');
  if(memory.side && side!==memory.side && !structure.breaks.some(b=>b.confirmedAt>memory.end &&
      b.confirmedAt<=current.confirmedAt && b.type==='CHoCH' && sign(b.direction)===side))
    return noTrade('Cambio strutturale non confermato');
  const boundary=(side>0?structure.low:structure.high)?.price;
  if(!boundary || side*(m15.at(-1).c-current.price)<=0 || side*(m15.at(-1).c-boundary)<=0 ||
      sign(structure.direction)===-side) return noTrade('Struttura M15 incompatibile');
  return {side,boundary,pivot:current.pivotId,level:current.price,confirmedAt:current.confirmedAt};
}

// evaluate mutates the cursor/lock in memory; persist the result before delivery.
export function evaluate(memory,cfg,series,status,portfolio,at,cache={}) {
  if(cfg.frame!=='M5') return noTrade('Selective richiede M5');
  const {symbol,account,risk,threshold}=cfg, spec=status.symbols?.[symbol], quote=status.quotes?.[symbol];
  const {M5,M15,H1}=series;
  if(!status.connected || status.selected!==account || sessionIssue(spec,at) || !quoteIsFresh(quote,at))
    return noTrade('Sessione o quotazione non valida');
  for(const frame of ['M5','M15','H1']) {
    const rows=series[frame], last=rows?.at(-1);
    if(!last || rows.length<({M5:64,M15:32,H1:55})[frame] ||
       last.end+GRACE+frames[frame].ms<=at || rows.some(b=>b.end+GRACE>at || b.availableAt>at || b.provisional || b.displayOnly))
      return noTrade('Conferme mancanti '+frame);
  }
  const last=M5.at(-1), end=last.end;
  if(end<=cfg.since || end<=(memory.cursor??0) || at>=end+frames.M5.ms) return noTrade('Trigger già elaborato o scaduto');
  memory.cursor=end;
  const phase=setupPhase(memory,cache.M15??evidence(M15,'M15'),M15,at);
  if(!phase.side) return phase;
  const {side,boundary,pivot,level}=phase;
  const blocked=positionBlock(portfolio,spec.brokerName,at);
  if(blocked) return noTrade(blocked);
  const trend=cache.H1??evidence(H1,'H1');
  if(!(trend.adx>=20 && sign(trend.direction)===side && side*trend.ema20Slope>0 && side*trend.ema50Slope>0))
    return noTrade('H1 laterale o non allineato');
  const result=baseline.evaluate(M5);
  if(!result) return noTrade('Indicatori M5 insufficienti');
  const choice=strongest(result);
  if(choice.direction!==side || choice.score<threshold) return noTrade('Direzione o soglia tecnica');
  const tail=M5.slice(-11,-1);
  const broken=side>0?Math.max(...tail.map(b=>b.h)):Math.min(...tail.map(b=>b.l));
  if(!(side*(last.c-broken)>0 && side*(last.c-level)>0 && side*(last.c-last.o)>0))
    return noTrade('Breakout M5 non confermato');
  const momentum=measureMomentum(M5), volatility=measureVolatility(M5);
  if(sign(momentum.direction)!==side || side*(momentum.rsi-50)<=0 || side*momentum.roc<=0)
    return noTrade('Momentum M5 discordante');
  if(volatility.compression || volatility.abnormal || !volatility.atr) return noTrade('Volatilità M5');
  const stop=last.c-side*1.5*result.atr, target=last.c+side*3*result.atr;
  const prices=terms(side,stop,target,quote,at);
  if(!prices || side*(prices.entry-broken)<=0) return noTrade('Spread, breakout o R/R non compatibile');
  const action=side>0?'BUY':'SELL';
  const plan=sizeSignal({type:action,instrument:symbol,reference:last.c,manual:{stop,target}},status,at,risk);
  if(!plan.lots) return noTrade(plan.issue);
  Object.assign(memory,{side,boundary,end,invalidatedAt:null,pivot});
  return {action,id:['selective-v1',symbol,pivot].join('|'),instrument:symbol,frame:'M5',type:action.toLowerCase(),
    at,expires:end+frames.M5.ms,reference:last.c,stop,target,score:choice.score,side,broken,boundary,...prices,
    lots:plan.lots,risk:plan.risk,reason:'H1 direzionale · rottura M15 · breakout e momentum M5'};
}

export function formatSelective(event,digits) {
  const price=n=>n.toFixed(Number.isInteger(digits)?digits:5);
  const time=t=>new Date(t).toLocaleString('it-IT',{timeZone:'Europe/Rome'});
  return [
    event.action+' · '+event.instrument+' · M5 · solo segnale',
    VERSION+' · sperimentale · score tecnico '+event.score+'/100',
    'Ora '+time(event.at)+' · scadenza '+time(event.expires)+' (Italia)',
    'Ingresso osservato '+price(event.entry)+' · spread '+price(event.spread),
    'SL '+price(event.stop)+' · TP '+price(event.target)+' · R/R lordo '+event.rr.toFixed(2),
    event.lots+' lotti · rischio teorico '+event.risk.toFixed(2)+' EUR prima di costi e slippage',
    event.reason+' · invalidazione M15 '+price(event.boundary),
    'Verifica prezzo e margine in cTrader. Nessun ordine inviato.'
  ].join('\n');
}

export function refreshSignal(event,cfg,status,at) {
  const spec=status.symbols?.[cfg.symbol],quote=status.quotes?.[cfg.symbol];
  const prices=terms(event.side,event.stop,event.target,quote,at);
  if(!prices || at>=event.expires || event.side*(prices.entry-event.broken)<=0 ||
      !status.connected || status.selected!==cfg.account || sessionIssue(spec,at)) return null;
  const plan=sizeSignal({...event,type:event.action,manual:event},status,at,cfg.risk);
  return plan.lots?{...event,...prices,lots:plan.lots,risk:plan.risk}:null;
}

export async function scanSelective({demo,cfg,vault,clock,portfolio,cache}) {
  const {symbol,account}=cfg;
  if(cfg.frame!=='M5') return noTrade('Selective richiede M5');
  const pages={};
  for(const frame of ['M5','M15','H1']) {
    const now=clock(), duration=frames[frame].ms;
    const slot=Math.floor((now-GRACE)/duration);
    if(frame!=='M5' && cache[frame]?.slot===slot) pages[frame]=cache[frame].page;
    else {
      pages[frame]=await demo.history(symbol,frame,now,undefined,310,account);
      if(frame!=='M5') cache[frame]={slot,page:pages[frame]};
    }
  }
  const status=await demo.status(),at=clock(),spec=status.symbols?.[symbol];
  if (!status.connected || status.selected!==account || !spec?.calendar) return noTrade('Sessione non verificata');
  const series={};
  for (const [frame,page] of Object.entries(pages)) {
    series[frame]=confirmedSeries(symbol,spec,frame,page,at);
    if(!series[frame].length) {delete cache[frame];return noTrade('Storico non valido '+frame);}
  }
  const key='selective-v1:'+account+':'+symbol;
  if(!await vault.read(key)) await vault.create(key,{});
  let decision;
  // A slow history download may have aged the first account snapshot.
  if(at-portfolio.at>10000) portfolio=await demo.portfolio(account,{fresh:true});
  await vault.update(key,old=>{
    const memory={...old};
    decision=evaluate(memory,cfg,series,status,portfolio,clock());
    if(old.cursor===memory.cursor) return old;
    return memory;
  });
  return decision;
}
