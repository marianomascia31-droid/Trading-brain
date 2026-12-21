import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluate,terms,setupPhase,confirmedSeries,positionBlock,refreshSignal} from '../broker/selective.js';
import {createMonitor} from '../broker/monitor.js';
const at=Date.UTC(2026,11,14,14,1), symbol='XAU/USD';
const spec={brokerName:'XAUUSD',calendar:{zone:'UTC',schedule:[{from:0,to:604800}]},quoteCurrency:'EUR',tradeSpec:{minVolume:100,maxVolume:100000,stepVolume:100,lotVolume:10000}};
const cfg={symbol,account:1,threshold:80,risk:.5,since:0,frame:'M5'};
function rows(min,side,fn) {
 return Array.from({length:80},(_,i)=>{
 const t=at-60000-(80-i)*min*60000,c=100+side*fn(i);
 return {t,end:t+min*60000,o:c-side*.03,c,h:c+.06,l:c-.06};
 });
}
function fixture(side) {
 const series={
 H1:rows(60,side,i=>i*.05),M15:rows(15,side,i=>i*.04+Math.sin(i*.5)*.4),
 M5:rows(5,side,i=>i*.05+Math.sin(i*.8)*.6+(i===79?.4:0))};
 const bid=series.M5.at(-1).c;
 const status={selected:1,connected:true,symbols:{[symbol]:spec},account:{at,balance:1000,equity:1000,currency:'EUR'},quotes:{[symbol]:{at,bid,ask:bid+.01}}};
 return {status,series};
}
const empty={at,positions:[]};
for(const side of [1,-1]) test('trigger confermato '+side+' e blocco dopo riavvio',()=>{
  const {series,status}=fixture(side),memory={};
  const signal=evaluate(memory,cfg,series,status,empty,at);
  assert.equal(signal.action,side>0?'BUY':'SELL');
  assert.ok(signal.lots>0 && signal.rr>1.5);
  assert.equal(evaluate(structuredClone(memory),cfg,series,status,empty,at).action,'NO TRADE');
  assert.equal(refreshSignal(signal,cfg,status,at+16000),null);
});
test('nessun segnale con dati mancanti, futuri, spread eccessivo, mercato laterale o posizione già aperta',()=>{
  const {series,status}=fixture(1);
  const check=(input,book=empty)=>assert.equal(evaluate({},cfg,input,status,book,at).action,'NO TRADE');
  check(series,{at,positions:[{symbol:spec.brokerName}]});
  check({...series,M15:[]});
  check({...series,H1:rows(60,1,()=>1)});
  check({...series,M15:[...series.M15,{...series.M15.at(-1),end:at+1}]});
  assert.equal(positionBlock({at,positions:[{symbol:'OTHER'}]},spec.brokerName,at),null);
  status.quotes[symbol].ask+=1;
  check(series);
  assert.equal(terms(1,99,101,{at,bid:100,ask:100.01},at),null);
});
test('candele future non entrano nella serie e lacuna in sessione spezza il warm-up',()=>{
  const {series:{M5}}=fixture(1);
  const get=bars=>confirmedSeries(symbol,spec,'M5',{bars},at);
  const last=M5.at(-1);
  assert.deepEqual(get([...M5,{...last,t:last.end,end:last.end+300000}]),get(M5));
  assert.equal(get(M5.filter((_,i)=>i!==70)).length,9);
});
test('riarmo separato da invalidazione e inversione subordinata a CHoCH',()=>{
  const memory={side:1,boundary:100,end:100};
  const structure={high:{price:101},low:{price:90},breaks:[]};
  const bars=[{end:200,c:99}];
  const phase=()=>setupPhase(memory,structure,bars,at);
  assert.equal(phase().action,'NO TRADE');
  assert.equal(memory.invalidatedAt,200);
  structure.breaks.push({type:'BOS',direction:'down',confirmedAt:300,price:100,pivotId:'p'});
  assert.equal(phase().action,'NO TRADE');
  structure.breaks.unshift({type:'CHoCH',direction:'down',confirmedAt:200});
  assert.equal(phase().side,-1);
});
function integration(position=false) {
  const {series,status}=fixture(1);
  const db=new Map([['assistant-v407:1',{...cfg,id:'session'}]]),notices=new Set(),messages=[];
  const vault={read:async k=>structuredClone(db.get(k)),create:async(k,v)=>db.set(k,v),
    update:async(k,f)=>db.set(k,await f(structuredClone(db.get(k)))),
    claimNotice:async(_,id)=>!notices.has(id)&&Boolean(notices.add(id))};
  const demo={status:async()=>status,history:async(_,frame)=>({bars:series[frame]}),
    portfolio:async(_,options)=>position&&options?.fresh?{at,positions:[{symbol:spec.brokerName}]}:empty};
  const start=()=>createMonitor({selective:true,vault,clock:()=>at,account:1,telegram:{},session:async()=>({demo}),
    send:async(_,message)=>messages.push(message)});
  return {start,messages};
}
test('monitor completo, Telegram una volta anche dopo riavvio',async()=>{
  const {start,messages}=integration();
  await start().tick();await start().tick();
  assert.equal(messages.length,1);
  for(const field of ['BUY','XAU/USD','SL','TP','scadenza','rischio','lotti','Momentum Selective','R/R','M15','H1'])
    assert.ok(messages[0].includes(field),field);
});
test('posizione manuale intervenuta prima della consegna blocca Telegram',async()=>{
  const {start,messages}=integration(true);
  await start().tick();assert.equal(messages.length,0);
});
