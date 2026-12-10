import test from 'node:test';
import assert from 'node:assert/strict';
import { BUILT_IN, catalogueProfile, SCHEMA, assignStrategy, decideCustom, lookup, parseStrategy, ruleValue, saveStrategy, terminalTasks, validateStrategy } from '../src/terminal/strategy.js';
import { configure, initialState, processBatch } from '../src/engine.js';
import { ingestNative, createMultiData } from '../src/multi-timeframe/data.js';
import { frames, GRACE, instrumentFor } from '../src/market.js';
import { observeCustomExit, processTerminalQuote, quoteIsFresh } from '../src/terminal/execution.js';
import { configurePaperCapital, paperCapitalHooks } from '../src/capital/paper.js';
import { terminalJournal, sampleJournal, linkDemoSignal } from '../src/terminal/journal.js';
import { alertText } from '../src/live/alerts.js';

const span = frames.M5.ms;
const start = Date.UTC(2026, 11, 10, 15);
const instrument = { ...instrumentFor('XAU/USD'), brokerSource:'ctrader', quoteCurrency:'USD',
  brokerCalendar:{ zone:'UTC', schedule:[{from:0,to:604800}], holidays:[] } };
const average = (frame, period) => ({ op:'field', field:'ema', frame, period });
const above = (a,b) => ({ op:'gt', args:[a,b] });
const build = (overrides = {}) => ({ schema:SCHEMA, id:'terminal', name:'Terminale', frame:'M5', version:1,
  entry:{ buy: above({op:'field',field:'close'}, 90), sell:false }, exit:{ buy:true },
  risk:{ stopAtr:2, targetR:3, minimumRR:1, targets:[.5,1], fractions:[.5,.5], trailingATR:1, breakEvenR:1 }, ...overrides });
const bar = (end, c = 100) => ({ t:end-span, end, o:100, c, h:Math.max(c+.5,100.5), l:Math.min(c-.5,99.5) });

function firstRoot(overrides) {
  const root = initialState();
  root.terminal = { active:true };
  root.alertPreferences = { types:['buy','sell','entry','stop','target','close','invalidated'], local:true };
  configure(root, { enabled:true }, start-1);
  configurePaperCapital(root,true,{ initial:1000, cashRisk:20, mode:'cash', marginLimitPercent:50,
    brokers:{ 'XAU/USD':{ leverage:20, contractSize:1, minLot:.01, lotStep:.01, tickSize:.01, quoteToEur:.9,
      commissionPerLot:.05, slippageTicks:1 } } });
  const compiled = validateStrategy(build(overrides));
  saveStrategy(root, compiled);
  assignStrategy(root,{ key:'terminal@1',instrument:instrument.id },start-1);
  const history=Array.from({length:50},(_,i)=>bar(start+i*span));
  const monitor = createMultiData(instrument, start);
  const observe = (bars, end) => {
    const now = end + GRACE + 1;
    ingestNative(monitor,'M5',{bars,observedAt:now,requestedAt:now});
    monitor.series.M5.brokerCalendarStamp=JSON.stringify(instrument.brokerCalendar);
    processBatch(root,{ instrument, frame:'M5', bars, observedAt:now,
      entryDecision:(candle,at) => decideCustom([compiled],monitor,candle,at,'M5'),
      onSignal:paperCapitalHooks(root,instrument,'M5').onSignal,
      onHold:(position,candle,at)=>observeCustomExit(position,monitor,candle,at)
    });
  };
  observe(history.slice(0,-1),history.at(-2).end);
  assert.equal(root.signals.length,0);
  observe(history,history.at(-1).end);
  return { root, history, observe, signalAt:history.at(-1).end+GRACE+1 };
}
const quoteAt = (at, bid = 100, ask = 100.2) => ({ at,bid,ask });

test('schema limitato, formule numeriche e logica dichiarativa con warm-up multiframe', () => {
  const rule = { op:'and', args:[above(average('H1',128),10), {op:'not',args:[false]}] };
  const compiled = parseStrategy(JSON.stringify(build({entry:{ buy:rule, sell:false }})));
  assert.deepEqual(compiled.requirements,{M5:44,H1:384});
  const bars = Array.from({length:384}, (_,i) => bar(start+i*span));
  assert.equal(ruleValue(compiled.definition.entry.buy,{H1:{bars}}),true);
  assert.equal(ruleValue(compiled.definition.entry.buy,{}),null);
  assert.equal(ruleValue({ op:'div',args:[1,0] },{}),null);
  assert.throws(() => validateStrategy(build({entry:{ buy:{op:'eval',args:['alert(1)']},sell:false }})),/Operatore/);
  assert.throws(() => parseStrategy('x'.repeat(65_537)), /64 KiB/);
  assert.throws(() => validateStrategy(build({risk:{stopAtr:1,targetR:2,riskFactor:1.5}})),/rischio/);
});

test('salvataggio, revisione e copia conservano le assegnazioni di versione e schedulano gli altri mercati', () => {
  let root=initialState();
  const compiled=validateStrategy(build());
  assert.equal(saveStrategy(root,compiled),'terminal@1');
  assert.equal(saveStrategy(root,compiled,'edit'),'terminal@2');
  assert.equal(saveStrategy(root,compiled,'duplicate','altra'),'altra@1');
  assert.throws(()=>saveStrategy(root,compiled),/già presente/);
  root.terminal.active=true;
  assignStrategy(root,{key:'terminal@1',instrument:'XAU/USD'},start);
  assignStrategy(root,{key:'altra@1',instrument:'GER40'},start);
  root=structuredClone(root);
  assert.equal(lookup(root,'terminal@1').definition.version,1);
  assert.deepEqual(terminalTasks(root,'SPY',1).rows.map(row=>row.instrument),['GER40']);
  assert.throws(() => assignStrategy(root,{key:BUILT_IN, instrument:'XAU/USD',frame:'M5'}, start), /oppure/);
  assignStrategy(root,{key:BUILT_IN, instrument:'USA500',frame:'M15'},start);
  const guided = row => catalogueProfile(row,'M5',{structure:'H1'});
  assert.deepEqual(terminalTasks(root,'USA500',0,guided).rows.filter(row=>row.instrument==='USA500')
    .map(row=>[row.frame,row.process]), [['H1',false],['M5',true]]);

});

test('dal warm-up a BUY, attesa di un Bid/Ask causale, TP parziale e TARGET con libro in pareggio', () => {
  const {root,history,observe,signalAt}=firstRoot();
  assert.equal(root.signals[0].type,'BUY');
  assert.equal(root.positions[instrument.id].status,'pending');
  assert.equal(processTerminalQuote(root,instrument,quoteAt(signalAt),null,signalAt+1,{ready:true}),false);
  assert.equal(processTerminalQuote(root,instrument,quoteAt(signalAt-30_000),null,signalAt+1,{ready:true}),false);
  assert.equal(quoteIsFresh({...quoteAt(signalAt+1),askAt:signalAt+50},signalAt+1),false);
  const open=signalAt+100;
  assert.equal(processTerminalQuote(root,instrument,quoteAt(open),null,open,{ready:true}),true);
  const position=root.positions[instrument.id];
  assert.equal(position.status,'open');
  assert.ok(Math.abs(position.capitalPlan.entryPrice - 100.21) < 1e-8);
  const partition=position.profit.targets[0];
  processTerminalQuote(root,instrument,quoteAt(open+1,partition-.1,partition-.05),null,open+1);
  assert.equal(position.profit.fills.length,0);
  processTerminalQuote(root,instrument,quoteAt(open+2,partition+.1,partition+.3),null,open+2);
  assert.equal(position.profit.fills.length,1);
  assert.equal(processTerminalQuote(root,instrument,quoteAt(open+2,partition+.1,partition+.3),null,open+2),false);
  processTerminalQuote(root,instrument,quoteAt(open+3,position.target+.1,position.target+.3),null,open+3);
  assert.equal(root.positions[instrument.id],undefined);
  assert.equal(root.signals.at(-1).reason,'TARGET');
  const results=terminalJournal(root,open+3);
  assert.equal(results.count,1);
  assert.ok(results.realized>0);
  assert.ok(Math.abs(results.realized-results.trades[0].net)<1e-8);
  assert.match(alertText(root.liveAlerts.events.find(item=>item.type==='target')).title,/TAKE PROFIT.*BUY/);
  observe(history,signalAt-GRACE-1);
  assert.equal(root.signals.filter(item=>item.type==='BUY').length,1);
});

test('la candela con minimo sotto lo stop non produce un fill e la regola di uscita attende un prezzo successivo', () => {
  const {root,history,observe,signalAt}=firstRoot();
  processTerminalQuote(root,instrument,quoteAt(signalAt+100),null,signalAt+100,{ready:true});
  const end=history.at(-1).end+span;
  const now=end+GRACE+1;
  observe([...history,{...bar(end),l:70}],end);
  assert.equal(root.positions[instrument.id].exitIntent.reason,'REGOLA_STRATEGIA');
  assert.equal(root.paperCapital.book.trades.length,0);
  processTerminalQuote(root,instrument,quoteAt(now-100),null,now);
  assert.equal(root.paperCapital.book.trades.length,0);
  processTerminalQuote(root,instrument,quoteAt(now+100),null,now+100);
  assert.equal(root.paperCapital.book.trades[0].reason,'REGOLA_STRATEGIA');
  assert.match(alertText(root.liveAlerts.events.find(item=>item.type==='close')).title,/CHIUDI BUY/);
});

test('SELL, gap stop e commissioni restano nel registro e nel drawdown', () => {
  const {root,signalAt}=firstRoot({entry:{buy:false,sell:true}});
  const time=signalAt+100;
  processTerminalQuote(root,instrument,quoteAt(time,99.9,100.1),null,time,{ready:true});
  sampleJournal(root,time);
  const stop=root.positions[instrument.id].stop;
  processTerminalQuote(root,instrument,quoteAt(time+100,stop+3,stop+3.2),null,time+100);
  sampleJournal(root,time+100);
  const journal=terminalJournal(root,time+100);
  assert.ok(journal.trades[0].exitPrice>stop+3.2);
  assert.ok(journal.trades[0].fees>0);
  assert.ok(journal.week<0 && journal.today<0 && journal.month<0);
  assert.ok(journal.maxDrawdownPercent>0);
  assert.equal(journal.groups.Direzione[0].label,'SELL');
  assert.match(alertText(root.liveAlerts.events.find(item=>item.type==='stop')).title,/STOP LOSS.*SELL/);
});

test('associazioni demo esplicite richiedono simbolo, direzione, data e conto verificati', () => {
  const {root,signalAt}=firstRoot();
  const signalId=root.signals[0].id;
  const facts={ position:{id:123,symbol:'XAUUSD',side:'BUY',openedAt:signalAt+1}, account:7,
    signalId, brokerName:'XAUUSD', verifiedAt:signalAt+10 };
  assert.throws(()=>linkDemoSignal(root,{...facts,position:{...facts.position,side:'SELL'}}),/incompatibili/);
  linkDemoSignal(root,facts);
  assert.equal(root.terminal.demoLinks['7:123'].signalId,signalId);
  assert.equal(root.positions[instrument.id].status,'pending');
});
