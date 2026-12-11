import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createBrokerServer, readSettings } from '../broker/server.js';
import { createDemoSession, demoAccounts } from '../broker/session.js';
import { DEMO_ENDPOINT, demoProtocol } from '../broker/protocol.js';
import { createSessionVault } from '../broker/vault.js';

const origin='https://trading.example.test';
const service=readSettings({CTRADER_APP_ORIGIN:origin,CTRADER_DEMO_ACCOUNTS:'71,72',
  CTRADER_CLIENT_ID:'test-client',CTRADER_CLIENT_SECRET:'fixture-secret',
  CTRADER_VAULT_URL:'https://fixture.upstash.io',CTRADER_VAULT_TOKEN:'fixture-token',CTRADER_VAULT_KEY:'x'.repeat(32),
  CTRADER_EXECUTION_ENABLED:'true',CTRADER_EXECUTION_ACCOUNT:'71'});
const account=71;
const protective={ stop:99,target:103 };
function fakeRedis() {
  const values = new Map();
  return { values, fetch: async (_url,{body}) => {
    const [cmd,key,val,...rest]=JSON.parse(body);
    let result=null;
    if (cmd==='SET') {
      if (!rest.includes('NX') || !values.has(key)) { values.set(key,val); result='OK'; }
    } else if (cmd==='GET') result=values.get(key)??null;
    else if(cmd==='EXPIRE') result=Number(values.has(key));
    else if (cmd==='EVAL' && val===1) {
      const [lock,lease]=rest;
      const matches=values.get(lock)===lease;
      result=key.includes('PTTL') ? matches?90000:0 : Number(matches && values.delete(lock));
    } else if (cmd==='EVAL' && val===2) {
      const [record,lock,lease,before,after]=rest;
      const baseline=values.get(record) ?? (key.includes("or ''") ? '' : null);
      result=Number(values.get(lock)===lease && baseline===before);
      if(result) {
        if(after) values.set(record,after);
        else values.delete(record);
      }
    } else throw Error('Redis fixture: comando inatteso');
    return Response.json({result});
  }};
}
function exchangeFixture({ live=false, broad=false, stale=false, ambiguous=false, omittedFlag=false, wrongAccountAuth=false }={}) {
  const writes=[], addresses=[], orders=[], positions=new Map(), deals=[];
  const tradingAccountAuths=[], positionDeals=[];
  let next=500, ambiguousOnce=ambiguous;
  const symbols=[ {symbolId:12,symbolName:'XAUUSD',enabled:true,quoteAssetId:2},
    {symbolId:13,symbolName:'EURUSD',enabled:true,baseAssetId:1,quoteAssetId:2} ];
  const rows=symbols.map(symbol=>({symbolId:symbol.symbolId,digits:symbol.symbolId===12?2:5,minVolume:100,stepVolume:100,maxVolume:10000,
    lotSize:10000,slDistance:10,tpDistance:10,enableShortSelling:true,preciseTradingCommissionRate:300000000,
    preciseMinCommission:0,commissionType:'USD_PER_LOT',scheduleTimeZone:'UTC',
    schedule:[{startSecond:0,endSecond:604800}]}));
  class Socket extends EventTarget {
    readyState=0;
    constructor(address){ super(); addresses.push(address); queueMicrotask(()=>{this.readyState=1; this.dispatchEvent(new Event('open'));}); }
    close(){ if(this.readyState===3)return; this.readyState=3; this.dispatchEvent(new Event('close')); }
    receive(payloadType,clientMsgId,payload) {
      queueMicrotask(()=>{if(this.readyState===1)this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({payloadType,clientMsgId,payload})}));});
    }
    send(text) {
      const {payloadType,clientMsgId,payload={}}=JSON.parse(text);
      const send=(type,value={})=>this.receive(type,clientMsgId,{ctidTraderAccountId:account,...value});
      if(payloadType===2100)return send(2101);
      if(payloadType===2149) {
        const scope=payload.accessToken==='trade-fixture';
        send(2150,{permissionScope:scope?'SCOPE_TRADE':'SCOPE_VIEW',ctidTraderAccount:[
          {ctidTraderAccountId:account,brokerTitleShort:'Pepperstone',...(scope&&omittedFlag ? {} : {isLive:scope&&live})},
          ...(scope&&broad?[{ctidTraderAccountId:72,brokerTitleShort:'Pepperstone',isLive:true}]:[])]});
        return;
      }
      if(payloadType===2102) {
        const trading=payload.accessToken==='trade-fixture';
        if(trading) tradingAccountAuths.push(payload.ctidTraderAccountId);
        return send(2103,trading&&wrongAccountAuth ? {ctidTraderAccountId:72} : {});
      }
      if(payloadType===2114)return send(2115,{symbol:symbols});
      if(payloadType===2112)return send(2113,{asset:[{assetId:1,name:'EUR'},{assetId:2,name:'USD'}]});
      if(payloadType===2116)return send(2117,{symbol:rows});
      if(payloadType===2127){
        send(2128);
        const timestamp=Date.now()-(stale?25000:0);
        this.receive(2131,null,{ctidTraderAccountId:account,symbolId:12,bid:10000000,ask:10010000,timestamp});
        this.receive(2131,null,{ctidTraderAccountId:account,symbolId:13,bid:110000,ask:110020,timestamp});
        return;
      }
      if(payloadType===2121)return send(2122,{trader:{ctidTraderAccountId:account,balance:119937,moneyDigits:2,
        depositAssetId:1,isLimitedRisk:false,accountType:'HEDGED',accessRights:'FULL_ACCESS'}});
      if(payloadType===2124)return send(2125,{position:[...positions.values()],order:[]});
      if(payloadType===2187)return send(2188,{positionUnrealizedPnL:[...positions.keys()].map(positionId=>({positionId,netUnrealizedPnL:0})),moneyDigits:2});
      if(payloadType===2133)return send(2134,{deal:deals,hasMore:false});
      if(payloadType===2175)return send(2176,{order:orders,hasMore:false});
      if(payloadType===2179)return send(2180,{deal:positionDeals.filter(row=>row.positionId===payload.positionId),hasMore:false});
      if(payloadType===2139)return send(2140,{margin:payload.volume.map(volume=>({volume,buyMargin:1000,sellMargin:1000})),moneyDigits:2});
      assert.ok([2106,2110,2111].includes(payloadType),'messaggio noto '+payloadType);
      assert.equal(payload.ctidTraderAccountId,account);
      writes.push({payloadType,payload});
      if(payloadType===2106) {
        const direction=payload.tradeSide==='BUY'?1:-1;
        const id=++next, orderId=++next, price=payload.baseSlippagePrice;
        const position={positionId:id,positionStatus:1,price,stopLoss:price-direction*payload.relativeStopLoss/1e5,
          takeProfit:price+direction*payload.relativeTakeProfit/1e5,usedMargin:1000,moneyDigits:2,
          tradeData:{symbolId:payload.symbolId,volume:payload.volume,tradeSide:payload.tradeSide,openTimestamp:Date.now()}};
        positions.set(id,position);
        const order={positionId:id,orderId,clientOrderId:payload.clientOrderId,orderStatus:2,executedVolume:payload.volume};
        orders.push(order);
        positionDeals.push({dealId:orderId,positionId:id,filledVolume:payload.volume,dealStatus:'FILLED',commission:30,moneyDigits:2});
        if(ambiguousOnce) { ambiguousOnce=false; queueMicrotask(()=>this.close()); return; }
        send(2126,{executionType:2,order});
        return send(2126,{executionType:3,order,position});
      }
      const position=positions.get(payload.positionId);
      assert.ok(position);
      if(payloadType===2110) {
        Object.assign(position,{stopLoss:payload.stopLoss,takeProfit:payload.takeProfit});
        return send(2126,{executionType:4,position});
      }
      if(payload.volume===position.tradeData.volume) positions.delete(position.positionId);
      else position.tradeData.volume-=payload.volume;
      positionDeals.push({dealId:++next,positionId:position.positionId,filledVolume:payload.volume,dealStatus:'FILLED',
        closePositionDetail:{grossProfit:120,swap:-10,commission:20,pnlConversionFee:5,moneyDigits:2,closedVolume:payload.volume}});
      return send(2126,{executionType:3,position,deal:{positionId:position.positionId,filledVolume:payload.volume}});
    }
  }
  return {Socket, writes, addresses, positions, tradingAccountAuths};
}
async function fixture(t,flags={}) {
  const redis=fakeRedis(), wire=exchangeFixture(flags);
  const vault=createSessionVault(service.persistence,redis.fetch);
  const diagnostics=[];
  const server=createBrokerServer(service,{
    diagnostic:event=>diagnostics.push(event),
    vault,
    fetcher:async url=>{
      const trade=url.searchParams.get('code')==='trade-code';
      return Response.json({accessToken:trade?'trade-fixture':'view-fixture',refreshToken:'refresh-fixture',expiresIn:3600});
    },
    sessionFactory:(settings,tokens,opts)=>createDemoSession(settings,tokens,{...opts,
      protocol:callbacks=>demoProtocol({...callbacks,WebSocket:wire.Socket})})
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const base='http://127.0.0.1:'+server.address().port;
  const cookieJar=new Map();
  async function request(path,body) {
    const headers={ Origin:origin, Cookie:[...cookieJar].map(([key,value])=>key+'='+value).join('; ') };
    if(body!==undefined)headers['Content-Type']='application/json';
    const result=await fetch(base+'/api/broker/'+path,{method:body===undefined?'GET':'POST',
      headers,redirect:'manual',body:JSON.stringify(body)});
    for(const line of result.headers.getSetCookie()) {
      const [key,value]=line.split(';')[0].split('=');
      if(value) cookieJar.set(key,value); else cookieJar.delete(key);
    }
    return { status:result.status, location:result.headers.get('Location'),data:await result.json().catch(()=>null) };
  }
  async function grant(path, code) {
    const result=await request(path,{});
    assert.equal(result.status,200,JSON.stringify(result.data));
    const url=new URL(result.data.authorize);
    assert.equal(url.searchParams.get('scope'),code==='trade-code'?'trading':'accounts');
    return request('callback?code='+code+'&state='+url.searchParams.get('state'));
  }
  assert.equal((await grant('connect','view-code')).location,'/?broker=connected');
  return { ...wire, request, grant, vault, redis, diagnostics };
}
function entry(id,mode='manual',side='BUY') {
  const at=Date.now();
  return {id,action:'open',symbol:'XAU/USD',side,mode,issuedAt:at-100,expiresAt:at+60000,
    riskPercent:.5,reference:100.1,...(side==='BUY'?protective:{stop:101.5,target:97})};
}
test('gateway HTTP e WebSocket fixture: upgrade, BUY, SL/TP, parziale, chiusura e arresto',async t=>{
  const ctx=await fixture(t);
  const {request,grant,writes}=ctx;
  assert.equal((await request('demo-order',entry('original-before-oauth'))).status,403);
  assert.equal((await grant('demo-authorize','trade-code')).location,'/?broker=connected');
  assert.equal((await request('demo-order',entry('original-before-consent'))).status,409);
  assert.equal(writes.length,0);
  assert.equal((await request('demo-arm',{mode:'manual',confirm:false})).status,400);
  assert.equal((await request('demo-arm',{mode:'manual',confirm:true})).status,200);
  const command=entry('same-command-11');
  const opened=await request('demo-order',command);
  assert.equal(opened.status,200,JSON.stringify(opened.data));
  assert.equal(opened.data.status,'accepted');
  assert.ok(opened.data.filledVolume>=200);
  assert.equal(opened.data.stop,99);
  assert.equal(opened.data.target,103);
  assert.equal((await request('demo-order',command)).data.positionId,opened.data.positionId);
  assert.equal(writes.length,1);
  assert.equal(writes[0].payload.orderType,'MARKET_RANGE');
  assert.equal(writes[0].payload.timeInForce,'IMMEDIATE_OR_CANCEL');
  const positionId=opened.data.positionId;
  assert.equal((await request('demo-order',{id:'demo-protection-01',action:'amend',positionId,stop:99.5,target:104})).data.status,
    'accepted');
  assert.equal((await request('demo-order',{id:'demo-partial-01',action:'partial-close',positionId,volume:100})).data.status,'accepted');
  assert.equal((await request('demo-order',{id:'demo-closing-01',action:'close',positionId})).data.status,'accepted');
  assert.equal(ctx.positions.size,0);
  assert.equal((await request('demo-stop',{})).data.halted,true);
  assert.equal((await request('demo-order',entry('order-after-kill'))).status,409);
  assert.ok(ctx.addresses.every(url=>url===DEMO_ENDPOINT));
  assert.doesNotMatch(JSON.stringify([...ctx.redis.values]),/trade-fixture|refresh-fixture|clientOrderId/);
});

test('il conto configurato live e le quote obsolete fermano le scritture',async t=>{
  for (const flags of [{live:true},{stale:true}]) await t.test(JSON.stringify(flags),async child=>{
    const { request, grant, writes }=await fixture(child,flags);
    const callback=await grant('demo-authorize','trade-code');
    if(flags.stale) {
      assert.equal(callback.location,'/?broker=connected');
      await request('demo-arm',{mode:'automatic',confirm:true});
      const result=await request('demo-order',entry('stale-quote-order','automatic','SELL'));
      assert.equal(result.status,422);
      assert.match(result.data.error,/obsoleti/);
    } else assert.equal(callback.location,'/?broker=denied');
    assert.equal(writes.length,0);
  });
  const [unverified] = demoAccounts({permissionScope:'SCOPE_TRADE',ctidTraderAccount:[
    {ctidTraderAccountId:71,brokerTitleShort:'Pepperstone'}]},new Set([71]),71);
  assert.equal(unverified.isLive,undefined);
});

test('un grant con conto demo e live espone e autentica esclusivamente il conto demo configurato',async t=>{
  const ctx=await fixture(t,{broad:true});
  assert.equal((await ctx.grant('demo-authorize','trade-code')).location,'/?broker=connected');
  const {data:status}=await ctx.request('status');
  assert.deepEqual(status.accounts.map(row=>row.id),[account]);
  assert.equal(status.tradingAuthorized,true);
  assert.equal((await ctx.request('demo-control')).data.mode,null);
  assert.deepEqual([...new Set(ctx.tradingAccountAuths)],[account]);
  assert.ok(ctx.addresses.every(url=>url===DEMO_ENDPOINT));
  assert.equal(ctx.writes.length,0);
});

test('collaudo demo riservato al volume minimo, senza invii durante il preventivo',async t=>{
  const {request,grant,writes}=await fixture(t);
  await grant('demo-authorize','trade-code');
  assert.equal((await request('portfolio?account='+account)).status,200);
  assert.equal((await request('demo-collaudo-preview',{symbol:'XAU/USD',side:'BUY'})).status,409);
  const plan=await request('demo-collaudo-preview',{symbol:'XAU/USD',side:'BUY',confirmManual:true});
  assert.equal(plan.status,200,JSON.stringify(plan.data));
  assert.equal(plan.data.volumeUnits,1);
  assert.equal(plan.data.purpose,'collaudo-demo');
  assert.ok(plan.data.stop<plan.data.reference && plan.data.target>plan.data.reference);
  assert.equal((await request('demo-order',{id:plan.data.id})).status,409);
  assert.equal(writes.length,0);
  const fill=await request('demo-order',{id:plan.data.id,confirmCollaudo:true,volume:10000});
  assert.equal(fill.data.status,'accepted');
  assert.equal(fill.data.purpose,'collaudo-demo');
  assert.equal(writes[0].payload.volume,100);
  assert.match(writes[0].payload.clientOrderId,/^collaudo-/);
  const opened=await request('demo-collaudo-result',{id:plan.data.id});
  assert.equal(opened.data.state,'open');
  assert.equal(opened.data.positionId,fill.data.positionId);
  assert.equal((await request('demo-collaudo-close',{id:plan.data.id})).status,409);
  assert.equal(writes.length,1);
  const closed=await request('demo-collaudo-close',{id:plan.data.id,confirmClose:true});
  assert.equal(closed.data.status,'accepted');
  assert.equal((await request('portfolio?account='+account)).data.positions.length,0);
  const reconciled=await request('demo-collaudo-result',{id:plan.data.id});
  assert.equal(reconciled.data.state,'closed');
  assert.equal(reconciled.data.commission,0.5);
  assert.ok(Math.abs(reconciled.data.net-0.55)<1e-8);
});

test('il protocollo rifiuta un comando per un conto estraneo prima di aprire il WebSocket',async()=>{
  class UnexpectedSocket { constructor(){ assert.fail('WebSocket non previsto'); } }
  const wire=demoProtocol({ WebSocket:UnexpectedSocket, executionAccount:account });
  await assert.rejects(wire.ask('account',{ctidTraderAccountId:72}),{status:403});
  await assert.rejects(wire.submitDemo('ProtoOANewOrderReq',{ctidTraderAccountId:72}),{status:403});
  await assert.rejects(demoProtocol({ WebSocket:UnexpectedSocket }).submitDemo('ProtoOANewOrderReq',{ctidTraderAccountId:account}),{status:403});
});

test('OAuth trading: il flag demo omesso richiede la prova sul WebSocket demo prima di aggiornare il vault',async t=>{
  for (const wrongAccountAuth of [false,true]) await t.test(wrongAccountAuth ? 'risposta conto diverso' : 'conto demo confermato',async child=>{
    const ctx=await fixture(child,{omittedFlag:true,wrongAccountAuth});
    const result=await ctx.grant('demo-authorize','trade-code');
    assert.equal(result.location,wrongAccountAuth ? '/?broker=denied' : '/?broker=connected');
    assert.ok(ctx.tradingAccountAuths.length);
    assert.ok(ctx.tradingAccountAuths.every(id=>id===account));
    assert.ok(ctx.addresses.every(url=>url===DEMO_ENDPOINT));
    const control=(await ctx.request('demo-control')).data;
    assert.equal(Boolean(control.permitted),!wrongAccountAuth);
    if(!wrongAccountAuth) assert.equal(control.mode,null);
    assert.equal(ctx.writes.length,0);
    assert.ok(ctx.diagnostics.some(event=>event.step===(wrongAccountAuth ? 'demo-account-verification' : 'vault-write') &&
      event.outcome===(wrongAccountAuth ? 'failure' : 'success') &&
      event.reason===(wrongAccountAuth ? 'demo-auth-account-mismatch' : undefined)));
    assert.doesNotMatch(JSON.stringify(ctx.diagnostics),/trade-fixture|refresh-fixture|trade-code/);
  });
});

test('OAuth identifica la condizione che ha rifiutato il grant senza esporre i dati del conto',()=>{
  const demo = {ctidTraderAccountId:71, brokerTitleShort:'Pepperstone', isLive:false};
  for (const [permissionScope, rows, reason] of [
    ['SCOPE_VIEW',[demo],'scope-view'],
    [undefined,[demo],'scope-missing-or-unknown'],
    ['SCOPE_TRADE',[],'account-list-empty'],
    ['SCOPE_TRADE',[{...demo,ctidTraderAccountId:72}],'authorized-demo-account-missing'],
    ['SCOPE_TRADE',[{...demo,isLive:true}],'account-live'],
    ['SCOPE_TRADE',[{...demo,isLive:'false'}],'account-live-flag-invalid'],
    ['SCOPE_TRADE',[{...demo,brokerTitleShort:'Other'}],'broker-name-mismatch']
  ]) {
    assert.throws(()=>demoAccounts({permissionScope,ctidTraderAccount:rows},new Set([71]),71),
      {code:'BROKER_REAUTH',grantReason:reason});
  }
});

test('risposta persa dopo il SELL: journal ambiguo, nessun reinvio, riconciliazione da storico',async t=>{
  const {request,grant,writes}=await fixture(t,{ambiguous:true});
  await grant('demo-authorize','trade-code');
  await request('demo-arm',{mode:'automatic',confirm:true});
  const command=entry('ambiguity-order-1','automatic','SELL');
  const sent=await request('demo-order',command);
  assert.equal(sent.status,202,JSON.stringify(sent.data));
  assert.equal(sent.data.status,'unconfirmed');
  // A dropped transport schedules one read reconnection.
  await new Promise(resolve=>setTimeout(resolve,1300));
  const result=await request('demo-reconcile',{id:command.id});
  assert.equal(result.data.status,'accepted',JSON.stringify(result.data));
  assert.equal((await request('demo-order',command)).data.status,'accepted');
  assert.equal(writes.length,1);
  assert.equal(writes[0].payload.tradeSide,'SELL');
});

test('il trasporto resta spento per impostazione predefinita e richiede il conto nella allowlist',()=>{
  const flags={CTRADER_APP_ORIGIN:origin,CTRADER_DEMO_ACCOUNTS:'71',
    CTRADER_CLIENT_ID:'test-client',CTRADER_CLIENT_SECRET:'fixture-secret',
    CTRADER_VAULT_URL:'https://fixture.upstash.io',CTRADER_VAULT_TOKEN:'fixture-token',CTRADER_VAULT_KEY:'x'.repeat(32)};
  assert.equal(readSettings(flags).executionEnabled,false);
  assert.throws(()=>readSettings({...flags,CTRADER_EXECUTION_ENABLED:'true',CTRADER_EXECUTION_ACCOUNT:'72'}),/allowlist/);
  assert.throws(()=>readSettings({...flags,CTRADER_EXECUTION_ENABLED:'true',CTRADER_EXECUTION_ACCOUNT:'71',
    CTRADER_APP_ORIGIN:'http://localhost:3000'}),/HTTPS/);
});
