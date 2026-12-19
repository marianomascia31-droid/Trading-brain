import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createBrokerServer,readSettings} from '../broker/server.js';
import {defaultShortcuts} from '../src/mobile-preferences.js';
import {observePortfolio,sessionIssue,sizeSignal,deliverable} from '../src/live/assistant.js';
import {alertRoute} from '../src/live/alerts.js';
const at=Date.UTC(2026,11,14,10);
const spec={calendar:{zone:'UTC',schedule:[{from:86400,to:172800}]},quoteCurrency:'USD',
  tradeSpec:{minVolume:100,stepVolume:100,maxVolume:100000,lotVolume:10000}};
const status={connected:true,account:{balance:1000,equity:900,currency:'EUR',at},
  quotes:{X:{bid:100,ask:100.1,at}},fx:{USD:{rate:0.9,at}},symbols:{X:spec}};
const mark={id:'a',instrument:'X',type:'BUY',reference:100,observedAt:at,manual:{stop:98,target:105}};
test('quattro accessi, posizioni dai link di notifica',()=>{
  assert.deepEqual(defaultShortcuts,['chart','signals','monitor','notifications']);
  assert.equal(alertRoute('brokerChange'),'monitor');
});
test('mercato chiuso distinto da calendario mancante',()=>{
  assert.match(sessionIssue(null,at),/non disponibile/);
  assert.match(sessionIssue(spec,at-86400000),/chiuso/);
  assert.equal(sessionIssue(spec,at),'');
});
test('BUY e SELL su lati corretti, rischio limitato e minimo mai forzato',()=>{
  const plan=sizeSignal(mark,status,at,1);
  assert.equal(plan.lots,0.04);
  assert.ok(plan.risk<=9);
  assert.equal(sizeSignal({...mark,type:'SELL',manual:{stop:101,target:96}},status,at,1).lots,.1);
  assert.equal(sizeSignal(mark,status,at,.01).lots,null);
  assert.equal(sizeSignal(mark,status,at+15001,1).lots,null);
  assert.equal(sizeSignal(mark,{...status,fx:{}},at,1).lots,null);
});
test('nessun avviso di ingresso scaduto o invalidato',()=>{
  const event={id:'a',type:'buy'}, state={signals:[mark]};
  assert.ok(deliverable(event,state,at));
  assert.ok(!deliverable(event,state,at+300000));
  assert.ok(!deliverable(event,{signals:[{...mark,manual:{invalidatedAt:at}}]},at));
});
test('monitor multi-snapshot separa conti, modifiche SL/TP e chiusure confermate',()=>{
  const root={};
  const row={id:1,symbol:'XAUUSD',side:'BUY',stop:90,target:110,units:2};
  const sample=(n,positions,exits=[],account=9)=>observePortfolio(root,account,{at:at+n,positions,exits},at+n);
  sample(0,[row]);assert.equal(root.liveAlerts,undefined);
  sample(1,[{...row,stop:95,target:115}]);sample(1,[row]);
  assert.equal(root.liveAlerts.events.length,1);
  const close={id:2,brokerPositionId:1,closedAt:at+2,cause:'target',symbol:row.symbol};
  sample(3,[],[close]);sample(4,[],[close]);sample(5,[row],[],10);
  assert.deepEqual(root.liveAlerts.events.map(e=>e.type),['brokerTarget','brokerChange']);
});
test('gateway locale sola lettura anche per vecchie rotte',async t=>{
  const server=createBrokerServer({...readSettings({CTRADER_ENABLED:'false'}),executionEnabled:true});
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port;
  for(const path of ['demo-order','demo-arm','demo-authorize','demo-collaudo-close'])
    assert.equal((await fetch(base+'/api/broker/'+path,{method:'POST'})).status,403);
  assert.equal((await fetch(base+'/healthz')).status,200);
});
test('trasporto in sola lettura prima di qualsiasi connessione WebSocket',async()=>{
  const {demoProtocol}=await import('../broker/protocol.js');
  const wire=demoProtocol({executionAccount:12,WebSocket:class{constructor(){assert.fail('Connessione non prevista');}}});
  await assert.rejects(wire.submitDemo('newOrder',{ctidTraderAccountId:12}),{status:403});
});
