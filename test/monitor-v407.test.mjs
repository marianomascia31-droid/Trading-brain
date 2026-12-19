import test from 'node:test';
import assert from 'node:assert/strict';
import {connectionTransition,positionAdvice} from '../src/live/assistant.js';
import {subscription,sendTelegram,createMonitor,scanMarket} from '../broker/monitor.js';
import {initialState} from '../src/engine.js';
const at=Date.UTC(2026,11,14,10),symbol='XAU/USD';
const spec={brokerName:'XAUUSD',calendar:{zone:'UTC',schedule:[{from:86400,to:172800}]}};
const status={connected:true,selected:12,accounts:[{id:12,broker:'Pepperstone'}],symbols:{[symbol]:spec},
  quotes:{[symbol]:{at,bid:100,ask:101}}};
const params=new URLSearchParams({action:'start',symbol,frame:'M5',threshold:80,risk:.5});
test('interruzione di 18 secondi silenziosa e avviso singolo per guasto prolungato',()=>{
 const link={};
 for(const [up,t] of [[true,0],[false,1],[true,19],[false,30]]) assert.equal(connectionTransition(link,up,t*1000),undefined);
 assert.deepEqual(connectionTransition(link,false,90000).types,['feed']);
 assert.equal(connectionTransition(link,false,91000),undefined);
 assert.deepEqual(connectionTransition(link,true,92000).types,['connection']);
 assert.equal(connectionTransition(link,true,93000),undefined);
});
test('suggerimento distinto da esecuzione e deduplicato, scarta prezzi vecchi',()=>{
 const root={}, pos={id:1,symbol:'XAUUSD',side:'SELL',stop:101,target:95};
 positionAdvice(root,12,[pos],status,at+16000);assert.equal(root.liveAlerts,undefined);
 for(let i=0;i<2;i++) positionAdvice(root,12,[pos],status,at);
 assert.equal(root.liveAlerts.events.length,1);
 assert.match(root.liveAlerts.events[0].reason,/Nessuna esecuzione/);
 positionAdvice(root,12,[{...pos,side:'BUY',target:100,stop:90}],status,at);
 assert.match(root.liveAlerts.events[0].reason,/presa di profitto/);
});
test('nessuna valutazione remota con prezzo obsoleto o conto diverso',()=>{
 const config=subscription(params,status,12,at);
 assert.throws(()=>subscription(params,status,17,at));
 assert.equal(scanMarket(initialState(),config,status,null,at+16000),null);
 assert.equal(scanMarket(initialState(),config,{...status,selected:7},null,at),null);
});
test('Telegram solo chat configurata e conferma obbligatoria',async()=>{
 const cfg={token:'fixture',chat:'12345'};
 await sendTelegram(cfg,'test',async(url,options)=>{
   assert.equal(JSON.parse(options.body).chat_id,cfg.chat);
   assert.equal(options.redirect,'error');
   return Response.json({ok:true,result:{chat:{id:12345}}});
 });
 await assert.rejects(sendTelegram(cfg,'x',async()=>Response.json({ok:false})));
});
test('ripresa senza WebView, invio una sola volta e stop persistente',async()=>{
 const saved={...subscription(params,status,12,at),id:'private'};
 let row=saved, calls=0;
 const vault={read:async()=>row, update:async(_,f)=>row=f(row),claimNotice:async()=>true};
 const demo={status:async()=>status,portfolio:async()=>({at,positions:[{id:1,symbol:'XAUUSD',side:'BUY',target:100,stop:90}]}),
 history:async()=>({bars:[]})};
 const monitor=createMonitor({vault,account:12,telegram:{},session:async()=>({demo}),clock:()=>at,send:async()=>calls++});
 await Promise.all([monitor.tick(),monitor.tick()]);await monitor.tick();
 assert.equal(calls,1);
 await monitor.configure('private',new URLSearchParams({action:'stop'}),demo);
 assert.equal(row,null);
 await monitor.tick();assert.equal(calls,1);
});
