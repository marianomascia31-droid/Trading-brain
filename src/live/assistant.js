import { recordAlert } from './alerts.js';
import { ENTRY_AGE } from '../engine.js';
import { brokerWindows } from '../broker/calendar.js';

const positive = value => Number.isFinite(value) && value > 0;
const recent = (row, now, limit) => row?.at > 0 && row.at <= now && now-row.at <= limit;

export function sessionIssue(spec, now) {
  if (!spec?.calendar?.schedule?.length) return 'Calendario cTrader non disponibile';
  return brokerWindows(spec.calendar, now, now+1).length ? '' : 'Mercato chiuso secondo il calendario cTrader';
}

// Theoretical stop-distance sizing. Open API volumes are hundredths of a unit.
export function sizeSignal(signal, status, now, percent) {
  const spec = status.symbols?.[signal.instrument], account = status.account;
  const quote = status.quotes?.[signal.instrument], volume = spec?.tradeSpec;
  const missing = issue => ({lots:null, risk:null, riskPercent:null, issue});
  if (!status.connected || !recent(account, now, 60000) || account.currency !== 'EUR' ||
      !positive(account.balance) || !positive(account.equity)) return missing('Saldo o equity EUR da aggiornare');
  const issue = sessionIssue(spec, now);
  if (issue) return missing(issue);
  if (!recent(quote, now, 15000) || !positive(quote.bid) || !(quote.ask >= quote.bid)) return missing('Quotazione da aggiornare');
  const fx = status.fx?.[spec.quoteCurrency];
  const rate = spec.quoteCurrency === 'EUR' ? 1 : recent(fx,now,15000) ? fx.rate : null;
  if (!positive(rate)) return missing('Cambio EUR da aggiornare');
  const {minVolume:min,stepVolume:step,maxVolume:max,lotVolume:lot} = volume ?? {};
  if (![min,step,max,lot].every(v=>Number.isSafeInteger(v)&&v>0) || !positive(percent) || percent>100)
    return missing('Specifiche volume o rischio non disponibili');
  const direction = signal.type === 'BUY' ? 1 : -1;
  const {stop,target} = signal.manual;
  const entry = direction>0 ? quote.ask : quote.bid;
  if (![entry,signal.reference,stop,target].every(positive) || direction*(target-entry)<=0 ||
      direction*((direction>0?quote.bid:quote.ask)-stop)<=0) return missing('Livelli superati o non disponibili');
  const capital = Math.min(account.balance,account.equity);
  const unitRisk = Math.max(Math.abs(signal.reference-stop),Math.abs(entry-stop))*rate;
  const budget = capital*percent/100;
  const units = Math.floor(Math.min(max,budget*100/unitRisk)/step)*step;
  if (units<min || units/100*unitRisk>budget) return missing('Lotto minimo incompatibile con il rischio');
  return {lots:units/lot,risk:units/100*unitRisk,riskPercent:units/100*unitRisk/capital*100,
    issue:'Stima al segnale su saldo ed equity demo. Esclusi costi, slippage e gap. Verifica il margine in cTrader.'};
}

export function observePortfolio(root, account, snapshot, now) {
  if (!account || !recent(snapshot,now,60000) || !Array.isArray(snapshot.positions)) return;
  const previous = root.readOnlyPortfolio;
  if (previous?.account===account && previous.at>=snapshot.at) return;
  const positions = snapshot.positions.map(({id,symbol,side,stop,target,units})=>({id,symbol,side,stop,target,units}));
  root.readOnlyPortfolio={account,at:snapshot.at,positions};
  if (previous?.account!==account) return;
  const alert = (row,type,reason,key) => recordAlert(root,{
    id:['portfolio',account,key].join('|'),at:now,types:[type],direction:row.side,instrument:row.symbol,reason
  });
  for (const row of positions) {
    const prior=previous.positions.find(p=>p.id===row.id);
    if (!prior) continue;
    const changes=[];
    for (const [field,label] of [['stop','Stop loss'],['target','Take profit'],['units','Unità']]) {
      if (prior[field]!==row[field]) changes.push(label+' '+(prior[field]??'—')+' → '+(row[field]??'—'));
    }
    if (changes.length) alert(row,'brokerChange',changes.join(' · '),row.id+'|'+snapshot.at);
  }
  for (const row of snapshot.exits??[]) {
    if (!row.id || !(row.closedAt>=previous.at && row.closedAt<=snapshot.at)) continue;
    const partial=positions.some(p=>p.id===row.brokerPositionId);
    alert(row,row.cause==='stop'?'brokerStop':row.cause==='target'?'brokerTarget':'brokerClose',
      (partial?'Chiusura parziale':'Chiusura')+' · '+(row.units??'—')+' unità a '+(row.exit??'—'),'deal:'+row.id);
  }
  for (const prior of previous.positions) {
    if (!positions.some(p=>p.id===prior.id) && !snapshot.exits?.some(e=>e.brokerPositionId===prior.id && e.closedAt>=previous.at))
      alert(prior,'brokerChange','Posizione assente dal portafoglio. Verifica lo storico in cTrader.',prior.id+'|missing');
  }
}

export function deliverable(event, root, now) {
  if (!['buy','sell','available'].includes(event.type)) return true;
  const mark=root.signals.findLast(m=>m.id===event.id || (m.positionId && m.positionId===event.positionId && m.type!=='CLOSE'));
  return Boolean(mark && !mark.manual?.invalidatedAt && now>=mark.observedAt &&
    now<Math.min(mark.observedAt+ENTRY_AGE,mark.manual?.expiresAt??Infinity));
}

// Hide isolated refresh failures. Only announce recovery for an announced outage.
export function connectionTransition(link, connected, at) {
  if (connected) {
    const announced=link.announced;
    Object.assign(link,{seen:true,since:null,announced:false});
    if (announced) return {id:'restore|'+at,at,types:['connection'],reason:'cTrader riconnesso'};
  } else if (link.seen) {
    link.since ??= at;
    if (!link.announced && at-link.since>=60000 && at-(link.last??-Infinity)>=300000) {
      link.last=at;
      link.announced=true;
      return {id:'offline|'+link.since,at,types:['feed'],reason:'Connessione cTrader assente da almeno un minuto'};
    }
  }
}

export function positionAdvice(root, account, positions, status, now) {
  const advice=root.protectionNotices??={};
  const active=new Set();
  for (const row of positions) {
    const pair=Object.entries(status.symbols??{}).find(([,s])=>s.brokerName===row.symbol);
    if (!pair || !['BUY','SELL'].includes(row.side)) continue;
    const [instrument,spec]=pair, quote=status.quotes?.[instrument];
    const key=[account,row.id,row.stop,row.target].join('|');
    active.add(key);
    if (!status.connected || !recent(quote,now,15000) || !positive(quote.bid) || !(quote.ask>=quote.bid) ||
        quote.bidAt>now || quote.askAt>now || sessionIssue(spec,now)) continue;
    const buy=row.side==='BUY', price=buy ? quote.bid : quote.ask;
    const hitStop=positive(row.stop) && (buy ? price<=row.stop : price>=row.stop);
    const hitTarget=positive(row.target) && (buy ? price>=row.target : price<=row.target);
    const kind=hitStop?'stop':hitTarget?'target':!positive(row.stop)?'protect':null;
    if (!kind || advice[key]===kind) continue;
    advice[key]=kind;
    recordAlert(root,{id:key+'|'+kind,types:['brokerChange'],instrument,direction:row.side,at:now,
      reason:(hitStop?'Stop raggiunto · verifica la chiusura manuale':hitTarget?'Target raggiunto · valuta la presa di profitto':
        'Stop non rilevato · verifica la protezione')+' in cTrader. Nessuna esecuzione confermata.'});
  }
  for(const key of Object.keys(advice)) if(!active.has(key)) delete advice[key];
}
