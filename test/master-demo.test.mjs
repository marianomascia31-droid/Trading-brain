import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemoOms,demoAuthorization,demoOpenApiRequest } from '../broker/demo-oms.js';
import { paperEmergency } from '../src/live/execution-control.js';
import { initialState,processBatch } from '../src/engine.js';
import { GRACE } from '../src/market.js';
const at=Date.UTC(2026,1,16,12);
const trade={id:'strategy|m5|signal1',action:'open',symbol:'XAU/USD',side:'BUY',volume:1,stop:99,target:103};
function harness(overrides={}) {
  const values=new Map();
  let halt=false, tail=Promise.resolve(), sends=0, snapshotCalls=0, lookupCalls=0;
  const journal={
    get:(_account,key)=>values.get(key),
    reserve:(_account,key,value)=>{if(values.has(key))throw Error('duplicato');values.set(key,value);},
    complete:(_account,key,value)=>values.set(key,value),
    halted:()=>halt,halt:()=>{halt=true;},
    unresolved:()=>[...values.values()].some(row=>row.status==='unconfirmed'),
    exclusive:(_account,action)=>{const run=tail.then(action);tail=run.catch(()=>{});return run;}
  };
  const transport={
    snapshot:()=>{snapshotCalls++;return {accountId:7,isLive:false,reconciled:true,positions:[],pending:[],at,equity:1000,freeMargin:500,
      dailyPnl:0,drawdownPercent:0,lossStreak:0,dailyTrades:0,aggregateRisk:0,correlatedRisk:{'XAU/USD':0},
      orderRisk:{[trade.id]:{cash:3,margin:20}},quotes:{'XAU/USD':{bid:99.95,ask:100,at}},
      specs:{'XAU/USD':{tickSize:.01,minStopDistance:.5,minTargetDistance:.5,minVolume:1,stepVolume:1,maxVolume:20}},...overrides.snapshot};},
    submit:()=>{sends++;return overrides.timeout?Promise.reject(Error('Timeout')):{status:'accepted',brokerId:17};},
    lookup:()=>{lookupCalls++;return {status:'partial',filledVolume:1,brokerId:17};}
  };
  const oms=createDemoOms({journal,transport,enabled:overrides.enabled??true,clock:()=>at,
    verifiedAccount:()=>({id:7,isLive:false,scope:'trading',consent:true,...overrides.account})});
  return {oms,counts:()=>[sends,snapshotCalls,lookupCalls]};
}
test('OMS rifiuta flag spento, conto reale, permesso View e consenso mancante',async()=>{
  for(const settings of [{enabled:false},{account:{isLive:true}},{account:{isLive:undefined}},{account:{scope:'accounts'}},{account:{consent:false}}]){
    const {oms,counts}=harness(settings);
    await assert.rejects(oms.execute(trade));
    assert.deepEqual(counts(),[0,0,0]);
  }
});
test('OMS prenota una volta, non reinvia timeout e riconcilia l’esecuzione parziale',async()=>{
  const {oms,counts}=harness({timeout:true});
  const rows=await Promise.all([oms.execute(trade),oms.execute(trade)]);
  assert.deepEqual(rows.map(row=>row.status),['unconfirmed','unconfirmed']);
  await assert.rejects(oms.execute({...trade,stop:98}),/riutilizzato/);
  await assert.rejects(oms.execute({...trade,id:trade.id+'b'}),/riconciliare/);
  assert.equal((await oms.reconcile(trade.id)).status,'partial');
  assert.equal((await oms.execute(trade)).status,'partial');
  assert.deepEqual(counts(),[1,1,1]);
});
test('OMS blocca rischio, margine, spread, stale e arresto prima dell’invio',async()=>{
  for(const snapshot of [{freeMargin:1},{at:at-16000},{dailyPnl:-16},{lossStreak:3},{correlatedRisk:{}},
    {quotes:{'XAU/USD':{bid:99,ask:100,at}}}]){
    const {oms,counts}=harness({snapshot});
    await assert.rejects(oms.execute(trade));
    assert.equal(counts()[0],0);
  }
  const {oms,counts}=harness();
  await oms.halt();
  await assert.rejects(oms.execute(trade),/sospesi/);
  assert.equal(counts()[0],0);
});
test('richiesta OAuth demo usa scope esplicito, callback HTTPS e stato',()=>{
  const url=new URL(demoAuthorization({clientId:'fixture',redirect:'https://example.test/api/broker/callback'},'a'.repeat(43)));
  assert.equal(url.searchParams.get('scope'),'trading');
  assert.equal(url.searchParams.get('state'),'a'.repeat(43));
  assert.throws(()=>demoAuthorization({clientId:'x',redirect:'http://example.test/'},'a'.repeat(43)));
});
test('Kill Switch distingue arresto, annullamento e uscita alla riapertura',()=>{
  const root={positions:{a:{status:'pending'},b:{status:'open'}},operations:[]};
  assert.equal(paperEmergency(root,'stop',at),0);
  assert.equal(Object.keys(root.positions).length,2);
  assert.equal(paperEmergency(root,'cancel',at),1);
  assert.equal(root.operations[0].status,'cancelled');
  assert.equal(paperEmergency(root,'close',at),1);
  assert.deepEqual(root.positions.b.exitIntent,{reason:'KILL_SWITCH_PAPER',observedAt:at});
});
test('motore Solo segnali pubblica BUY senza creare una posizione paper',()=>{
  const state=initialState();
  state.config.enabled=true;state.config.threshold=80;
  const instrument={id:'gold',brokerSource:'ctrader',brokerCalendar:{zone:'UTC',schedule:[{from:0,to:604800}],holidays:[]}};
  const bar=t=>({t,end:t+300000,c:100,o:100,l:99,h:101});
  const bars=[bar(at),bar(at+300000)];
  const strategy={version:'fixture',evaluate:()=>({atr:1,buy:{direction:1,score:90},sell:{direction:-1,score:10}})};
  for(let i=0;i<bars.length;i++)processBatch(state,{instrument,frame:'M5',bars:bars.slice(0,i+1),
    observedAt:bars[i].end+GRACE,strategy,signalOnly:true});
  assert.equal(state.signals.at(-1)?.type,'BUY');
  assert.equal(state.positions.gold,undefined);
});

test('compilatore Open API demo conserva i centesimi di unità e SL/TP relativi',()=>{
  const snapshot={accountId:7,isLive:false,quotes:{'XAU/USD':{ask:100,bid:99.95}},specs:{'XAU/USD':{symbolId:12,slippageInPoints:8,limitedRisk:false}}};
  const command={...trade,account:7,volume:100};
  const {message,payload}=demoOpenApiRequest(command,snapshot);
  assert.equal(message,'ProtoOANewOrderReq');
  assert.equal(payload.volume,100);
  assert.equal(payload.relativeStopLoss,100000);
  assert.equal(payload.relativeTakeProfit,300000);
  assert.equal(payload.clientOrderId.length,50);
  assert.throws(()=>demoOpenApiRequest(command,{...snapshot,isLive:true}),/demo/);
});
