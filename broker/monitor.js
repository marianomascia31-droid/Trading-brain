import {scanSelective, positionBlock, refreshSignal, formatSelective, VERSION} from './selective.js';
import { initialState, processBatch, ENTRY_AGE } from '../src/engine.js';
import { instrumentFor, frames, GRACE } from '../src/market.js';
import { validateHistory } from '../src/broker/client.js';
import { observePortfolio, positionAdvice, sizeSignal, sessionIssue } from '../src/live/assistant.js';
import { quoteIsFresh } from '../src/terminal/execution.js';
import { alertText } from '../src/live/alerts.js';

export function subscription(params, status, account, now) {
  const symbol=params.get('symbol'), frame=params.get('frame');
  const risk=Number(params.get('risk')), threshold=Number(params.get('threshold'));
  if (!status.connected || !account || status.selected!==account ||
      !status.accounts?.some(a=>a.id===account && /^pepperstone\b/i.test(a.broker)) ||
      !instrumentFor(symbol) || !status.symbols?.[symbol]?.calendar || !Object.hasOwn(frames,frame) ||
      !(risk>0 && risk<=100) || ![70,80,90].includes(threshold)) throw Error('Configurazione non disponibile');
  return {symbol,frame,account,risk,threshold,since:now};
}

export function scanMarket(engine, config, status, history, at) {
  const {symbol,frame,risk,account,threshold}=config;
  const spec=status.symbols?.[symbol];
  if (!status.connected || status.selected!==account || sessionIssue(spec,at) ||
      !quoteIsFresh(status.quotes?.[symbol],at)) return null;
  const instrument={...instrumentFor(symbol),brokerSource:'ctrader',brokerCalendar:spec.calendar};
  const batch=validateHistory(history,instrument,frame,at);
  if(batch.validation.blocked) return null;
  Object.assign(engine.config,{enabled:true,threshold,effectiveAt:config.since});
  let result;
  const info=processBatch(engine,{...batch,instrument,frame,observedAt:at,signalOnly:true,
    onSignal(mark,position) {
      const stop=mark.reference-position.direction*1.5*position.atr;
      const target=mark.reference+position.direction*3*position.atr;
      const plan=sizeSignal({...mark,manual:{stop,target}},status,at,risk);
      if(!plan.lots) return;
      result={id:mark.id,type:mark.type.toLowerCase(),frame,instrument:symbol,at,
        reference:mark.reference,stop,target,score:mark.score,risk:plan.risk,expires:at+ENTRY_AGE,
        reason:'Core Momentum Original · '+plan.lots+' lotti teorici · R/R 2 · soglia '+threshold+
          ' raggiunta · scadenza '+new Date(at+ENTRY_AGE).toLocaleTimeString('it-IT',{timeZone:'Europe/Rome'})+
          ' ora italiana. Verifica costi e prezzo in cTrader.'};
    }});
  engine.signals.length=0;
  if (!info?.healthy) {
    // Bootstrap again on discontinuity. Never trade on the bootstrap bar.
    engine.series={};
    return null;
  }
  return result;
}

export async function sendTelegram(config,text,fetcher=fetch) {
  const res=await fetcher('https://api.telegram.org/bot'+config.token+'/sendMessage',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({chat_id:config.chat,text,protect_content:true})});
  const result=await res.json();
  if(!res.ok || !result.ok || String(result.result?.chat?.id)!==config.chat) throw Error('Consegna Telegram non confermata');
}

// One private, pinned demo account. No network activity unless explicitly enrolled.
export function createMonitor({vault,account,telegram,session,clock=Date.now,send=sendTelegram,selective=false}) {
  const enabled=Boolean(vault && account && telegram);
  let lastDecision,cache={},busy=false, state='In attesa', engine=initialState(), epoch, next=0, last;
  const key='assistant-v407:'+account;
  async function configure(id,params,broker) {
    if(!enabled) return {available:false};
    const action=params?.get('action');
    if(action==='start') {
      const config=subscription(params,await broker.status(),account,clock());
      await vault.setMonitor(key,{...config,id});
      state='Inizializzazione';last=null;void tick();
    } else if(action==='stop') {
      await vault.update(key,record=>record.id===id?null:record);
    }
    const saved=await vault.read(key);
    return {available:true,strategy:selective?VERSION:'Core Momentum Original',active:saved?.id===id,...(saved?.id===id?
      {symbol:saved.symbol,frame:saved.frame,risk:saved.risk,threshold:saved.threshold,last,state}:{})};
  }
  async function tick() {
    if (!enabled || busy) return;
    busy=true;
    try {
      const cfg=await vault.read(key);
      if (!cfg) return;
      if(epoch!==cfg.since) {epoch=cfg.since;cache={};lastDecision=null;engine=initialState();next=0;}
      const active=await session(cfg.id);
      if(!active) {state='Sessione da verificare';return;}
      const demo=active.demo, status=await demo.status();
      if(!status.connected || status.selected!==account) {state='Riconnessione';return;}
      const portfolio=await demo.portfolio(account);
      const root={readOnlyPortfolio:cfg.positions,protectionNotices:cfg.advice};
      observePortfolio(root,account,portfolio,clock());
      if(clock()-portfolio.at<45000) positionAdvice(root,account,portfolio.positions,status,clock());
      const events=root.liveAlerts?.events??[];
      const now=clock(), {symbol,frame}=cfg, spec=status.symbols?.[symbol];
      state=sessionIssue(spec,now) || (!quoteIsFresh(status.quotes?.[symbol],now)?'Attesa quotazione':'Monitoraggio');
      if(state==='Monitoraggio' && now>=next) {
        try {
          if(selective) {
            const decision=await scanSelective({demo,cfg,vault,clock,portfolio,cache});
            lastDecision=state=VERSION+' · '+decision.action+' · '+decision.reason;
            if(decision.action!=='NO TRADE') {
              events.unshift(decision);
              lastDecision='NO TRADE · setup già elaborato, attesa riarmo';
              state='Verifica finale del segnale';
            }
            next=Math.floor((now-GRACE)/frames.M5.ms+1)*frames.M5.ms+GRACE;
            if(decision.reason.startsWith('Storico') || decision.reason.startsWith('Sessione')) next=now+20000;
          } else {
            const history=await demo.history(symbol,frame,now,undefined,310,account);
            const fresh=await demo.status();
            const signal=scanMarket(engine,cfg,fresh,history,clock());
            if(signal && !positionBlock(portfolio,spec.brokerName,clock())) events.push(signal);
            const info=engine.series[symbol+'|'+frame]?.info;
            if (!info?.healthy) state='Storico da verificare';
            next=Math.max(now+20000,(info?.lastConfirmed??0)+frames[frame].ms+GRACE);
          }
        } catch { state='NO TRADE · recupero dati';cache={}; }
      }
      if(selective && state==='Monitoraggio') state=lastDecision??'NO TRADE · attesa M5';
      last=clock();
      if(events.length || !cfg.positions || JSON.stringify(cfg.positions.positions)!==JSON.stringify(root.readOnlyPortfolio?.positions) ||
          last-cfg.positions.at>=300000) {
        await vault.update(key,record=>record.since===cfg.since && record.id===cfg.id ?
          {...record,positions:root.readOnlyPortfolio,advice:root.protectionNotices}:record);
      }
      for(const event of events) {
        if(event.expires && clock()>=event.expires) continue;
        const saved=await vault.read(key);
        if(saved?.id!==cfg.id || saved.since!==cfg.since) break;

        const {title,body}=alertText(event,at=>new Date(at).toLocaleString('it-IT',{timeZone:'Europe/Rome'}));
        try {
          let message=title+'\n'+body;
          if (event.expires) {
            // Bypass the dashboard cache before issuing a manual entry suggestion.
            const reconciled=await demo.portfolio(account,{fresh:true});
            const live=await demo.status();
            if(!live.connected || live.selected!==account || !quoteIsFresh(live.quotes?.[symbol],clock()) ||
               sessionIssue(live.symbols?.[symbol],clock()) || clock()>=event.expires) continue;
            const block=positionBlock(reconciled,live.symbols?.[symbol]?.brokerName,clock());
            if(block) { lastDecision=state='NO TRADE · '+block;continue; }
            if(event.action) {
              const updated=refreshSignal(event,cfg,live,clock());
              if(!updated) {lastDecision=state='NO TRADE · preventivo non più valido';continue;}
              message=formatSelective(updated,live.symbols[symbol].digits);
            }
            const quote=live.quotes[symbol];
            if(event.type==='buy' ? quote.bid<=event.stop || quote.ask>=event.target :
              quote.ask>=event.stop || quote.bid<=event.target) continue;
          }
          if(!await vault.claimNotice(account,event.id)) continue;
          if(event.expires && clock()>=event.expires) continue;
          await send(telegram,message);
          if(event.action) state=VERSION+' · '+event.action+' inviato · attesa riarmo';
        }
        catch {state='Verifica consegna Telegram';}
      }
    } catch {state='Monitoraggio sospeso · nuovo tentativo automatico';}
    finally {busy=false;}
  }
  return {enabled,configure,tick};
}
