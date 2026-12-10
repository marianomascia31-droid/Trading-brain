import test from 'node:test';
import assert from 'node:assert/strict';
import { FEATURES, extractFeatures,labelHistory,trainChronological,readResearchModel,researchPrediction } from '../src/research/ml.js';
const hour=3_600_000, day=24*hour, start=Date.UTC(2026,1,1);
const bars=Array.from({length:100},(_,i)=>({t:start+i*300000,end:start+(i+1)*300000,o:100+i/10,c:100.05+i/10,h:101+i/10,l:99+i/10}));
const instrument={brokerSource:'ctrader',brokerCalendar:{zone:'UTC',schedule:[{from:0,to:604800}],holidays:[]}};
test('feature usa solo barre già confermate e tratta fonti mancanti come tali',()=>{
  const at=bars[80].end+60000;
  const feature=extractFeatures(bars,{at,direction:1});
  assert.deepEqual(feature,extractFeatures(bars.slice(0,81),{at,direction:1}));
  assert.equal(feature[FEATURES.indexOf('macroClear')],null);
  assert.equal(extractFeatures(bars.slice(0,30),{at,direction:1}),null);
});
test('label usa apertura eseguibile dopo GRACE e applica attriti simmetrici',()=>{
  const tracked=[];
  const rows=labelHistory(bars,instrument,{costBps:5,horizon:2,step:1,features:(history,params)=>{
    tracked.push(params.at);return Array(FEATURES.length).fill(0);
  }});
  assert.ok(rows.length>10);
  const a=rows[0], b=rows[1], i=bars.findIndex(row=>row.end+60000===a.at);
  assert.equal(a.end,bars[i+3].end+60000);
  assert.ok(Math.abs(a.net+b.net+.001)<1e-8);
  assert.equal(tracked[0],a.at);
});
test('regressione logistica apprende, salva i vincoli cronologici e non opera in live',()=>{
  const rows=Array.from({length:420},(_,i)=>{
    const y=i%2, x=Array(FEATURES.length).fill(null);x[0]=y?1:-1;
    return {at:start+i*hour,end:start+i*hour+30*60000,x,y,net:y?.01:-.01};
  });
  const a=readResearchModel(JSON.stringify(trainChronological(rows,{cutoff:start+30*day,embargo:2*hour})));
  assert.equal(a.walkForward.length,3);
  assert.ok(a.walkForward.every(row=>row.endTraining<row.start-2*hour&&row.metrics.brier<row.metrics.referenceBrier));
  assert.equal(researchPrediction(a,rows[1].x,a.observedThrough).status,'unavailable');
  assert.equal(researchPrediction(a,rows[1].x,a.observedThrough+1,{operational:true}).status,'disabled');
  assert.ok(researchPrediction(a,rows[1].x,a.observedThrough+1).score>50);
  assert.throws(()=>readResearchModel({...a,state:'production'}));
});

test('il modello rifiuta artefatti con parametri o finestre alterati',()=>{
 const raw={version:'tb-logistic/1',state:'research-only',features:[...FEATURES],trainedThrough:0,observedThrough:1,
   model:{mean:FEATURES.map(()=>0),scale:FEATURES.map(()=>0),weights:Array(FEATURES.length*2).fill(0),bias:0,prior:.5}};
 assert.throws(()=>readResearchModel(raw),/modello/i);
});
