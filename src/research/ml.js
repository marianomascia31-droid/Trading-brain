import { atr, ema, rsi } from '../indicators.js';
import { GRACE, hasGap } from '../market.js';

export const MODEL_VERSION = 'tb-logistic/1';
export const FEATURES = Object.freeze(['side','ret1','ret5','ret20','rsi','atrPct','emaDistance','adx','dmi','structure',
  'breakout','compression','hourSin','hourCos','spread','macroClear','intermarketStable','technical']);
const minutes=60_000;
const clamp=value=>Math.max(-12,Math.min(12,value));
const sigmoid=value=>1/(1+Math.exp(-value));
const ready=(row,at)=>!row.displayOnly&&!row.provisional&&Math.max(row.end+GRACE,row.availableAt??0)<=at;
const finite=value=>Number.isFinite(value)?value:null;

export function extractFeatures(history, { at, direction, context, intelligence, score } = {}) {
  const bars=history.slice(-140).filter(row=>ready(row,at));
  if(![1,-1].includes(direction)||bars.length<64||bars.some(row=>!(row.c>0)))return null;
  const last=bars.at(-1), prices=bars.map(row=>row.c);
  const c=context?.asOf<=at && context?.lastBar?.end===last.end && context?.dataQuality?.status==='good'?context:null;
  const minute=(last.end/minutes)%1440, angle=2*Math.PI*minute/1440;
  const move=distance=>Math.log(last.c/prices.at(-1-distance));
  const structure=c?.structure?.internal?.direction;
  return [direction,move(1),move(5),move(20),finite(rsi(prices).at(-1)),finite(atr(bars).at(-1)/last.c),
    finite(ema(prices,20).at(-1)/ema(prices,50).at(-1)-1),finite(c?.momentum?.adx),
    finite(c?.momentum?.plusDI-c?.momentum?.minusDI),structure==='up'?1:structure==='down'?-1:structure==='range'?0:null,
    c?Number(c.patterns.some(row=>row.type==='breakout'&&row.confirmedAt===last.end&&row.observedAt<=at)):null,
    c?Number(c.volatility.compression):null,Math.sin(angle),Math.cos(angle),finite(last.spreadTicks),
    intelligence?.scores.macro==null?null:intelligence.scores.macro/100,
    intelligence?.scores.intermarket==null?null:intelligence.scores.intermarket/100,finite(score)];
}

export function labelHistory(bars,instrument,{horizon=6,costBps,start=-Infinity,end=Infinity,step=3,features=extractFeatures}={}) {
  if(!Number.isInteger(horizon)||horizon<1||horizon>100||!Number.isFinite(costBps)||costBps<0||
    !Number.isInteger(step)||step<1)throw RangeError('Orizzonte, passo o costi di etichettatura non validi');
  const rows=[];
  let segment=0;
  for(let i=0;i<bars.length;i++){
    const bar=bars[i], previous=bars[i-1];
    if(previous&&hasGap(instrument,previous.end,bar.t))segment=i;
    const at=Math.max(bar.end+GRACE,bar.availableAt??0);
    if(i-segment<63||i%step||at<start||at>=end||!ready(bar,at))continue;
    let entry=i+1;
    while(bars[entry]&&bars[entry].t<at)entry++;
    const exit=entry+horizon-1;
    if(exit>=bars.length)continue;
    const path=bars.slice(i+1,exit+1);
    if(path.some((row,j)=>row.displayOnly||row.provisional||hasGap(instrument,j?path[j-1].end:bar.end,row.t)))continue;
    const available=Math.max(bars[exit].end+GRACE,bars[exit].availableAt??0);
    if(available>=end||!(bars[entry].o>0)||!(bars[exit].c>0))continue;
    const period=bars.slice(Math.max(segment,i-139),i+1);
    for(const direction of [1,-1]){
      const x=features(period,{at,direction});
      if(!x)continue;
      const net=direction*(bars[exit].c/bars[entry].o-1)-costBps/10_000;
      rows.push({at,end:available,x,y:Number(net>0),net});
    }
  }
  return rows;
}

function encode(features,mean,scale){
  return features.flatMap((value,i)=>value===null?[0,1]:[clamp((value-mean[i])/scale[i]),0]);
}
function fit(rows) {
  const mean=FEATURES.map((_,i)=>{
    const actual=rows.map(row=>row.x[i]).filter(Number.isFinite);
    return actual.length?actual.reduce((a,b)=>a+b,0)/actual.length:0;
  });
  const scale=FEATURES.map((_,i)=>{
    const actual=rows.map(row=>row.x[i]).filter(Number.isFinite);
    const sd=Math.sqrt(actual.reduce((sum,n)=>sum+(n-mean[i])**2,0)/Math.max(1,actual.length));
    return sd>1e-10?sd:1;
  });
  const vectors=rows.map(row=>encode(row.x,mean,scale));
  const weights=Array(2*FEATURES.length).fill(0);
  let bias=0;
  for(let epoch=0;epoch<120;epoch++){
    let db=0;
    const grad=weights.map(()=>0);
    for(let i=0;i<rows.length;i++){
      const values=vectors[i],delta=sigmoid(dot(weights,values)+bias)-rows[i].y;
      db+=delta;
      for(let j=0;j<weights.length;j++)grad[j]+=delta*values[j];
    }
    for(let j=0;j<weights.length;j++)weights[j]-=.15*(grad[j]/rows.length+.02*weights[j]);
    bias-=.15*db/rows.length;
  }
  return {mean,scale,weights,bias,prior:rows.reduce((sum,row)=>sum+row.y,0)/rows.length};
}
const dot=(a,b)=>a.reduce((sum,w,i)=>sum+w*b[i],0);
const predict=(model,x)=>sigmoid(model.bias+dot(model.weights,encode(x,model.mean,model.scale)));
function measure(model,rows) {
  let loss=0,brier=0,reference=0,correct=0,accepted=0,net=0,shift=0;
  for(const row of rows){
    const p=predict(model,row.x);
    loss-=Math.log(Math.max(1e-9,row.y?p:1-p));
    brier+=(p-row.y)**2;
    reference+=(model.prior-row.y)**2;
    correct+=Number((p>=.5)===Boolean(row.y));
    if(p>=.5){accepted++;net+=row.net;}
    const v=encode(row.x,model.mean,model.scale);
    shift+=v.filter((x,i)=>i%2===0&&Math.abs(x)>3).length;
  }
  const n=rows.length;
  return {observations:n,brier:brier/n,referenceBrier:reference/n,logLoss:loss/n,accuracy:correct/n,
    accepted,meanAcceptedNet:accepted?net/accepted:null,featureOutsideTrainScale:shift/(n*FEATURES.length)};
}

export function trainChronological(rows,{embargo=60*minutes,dataset='archivio documentato',cutoff=Date.now()}={}) {
  if(!Number.isFinite(embargo)||embargo<0||!Number.isFinite(cutoff)||rows.length>60_000||
    rows.some((row,i)=>!Number.isFinite(row.at)||!Number.isFinite(row.end)||row.end<=row.at||row.end>cutoff||
      ![0,1].includes(row.y)||!Number.isFinite(row.net)||!validVector(row.x)||i>0&&row.at<rows[i-1].at))throw RangeError('Dataset ML non valido');
  const times=[...new Set(rows.map(row=>row.at))];
  if(times.length<200) throw RangeError('Servono almeno 200 istanti indipendenti di osservazione temporale');
  const windows=[.5,.65,.8].map((fraction,index)=>{
    const start=times[Math.floor(times.length*fraction)];
    const end=times[Math.floor(times.length*([.65,.8,1][index]))]??cutoff+1;
    const training=rows.filter(row=>row.end<start-embargo);
    const evaluation=rows.filter(row=>row.at>=start&&row.at<end&&row.end<end);
    if(training.length<100||evaluation.length<30||new Set(training.map(row=>row.y)).size<2)throw RangeError('Finestre ML insufficienti dopo purging ed embargo');
    const model=fit(training);
    return {start,end,endTraining:Math.max(...training.map(row=>row.end)),training:training.length,model,metrics:measure(model,evaluation)};
  });
  const last=windows.at(-1);
  return {version:MODEL_VERSION,features:[...FEATURES],dataset,trainedThrough:last.endTraining,observedThrough:Math.max(...rows.map(row=>row.end)),
    trainedAt:cutoff,state:'research-only',model:last.model,
    walkForward:windows.map(({model,...report})=>report)};
}

const validVector=x=>Array.isArray(x)&&x.length===FEATURES.length&&x.every(value=>value===null||Number.isFinite(value));
export function readResearchModel(value) {
  const input=typeof value==='string'?JSON.parse(value):value;
  const {model}=input??{};
  const vector=(v,n)=>Array.isArray(v)&&v.length===n&&v.every(Number.isFinite);
  if(input?.version!==MODEL_VERSION||input?.state!=='research-only'||!Array.isArray(input.features)||
    input.features.join('|')!==FEATURES.join('|')||!Number.isFinite(input.trainedThrough)||
    !Number.isFinite(input.observedThrough)||input.trainedThrough>input.observedThrough||
    !vector(model?.mean,FEATURES.length)||!vector(model?.scale,FEATURES.length)||model.scale.some(value=>value<=0)||
    !vector(model?.weights,2*FEATURES.length)||!Number.isFinite(model?.bias)||
    !(model.prior>=0&&model.prior<=1)) throw RangeError('Modello di ricerca non valido');
  return input;
}

export function researchPrediction(artifact,vector,at,{operational=false}={}) {
  if(operational)return {status:'disabled',reason:'Modello privo di qualificazione indipendente per uso operativo'};
  if(!artifact||!validVector(vector)||!Number.isFinite(at)||at<=artifact.observedThrough)return {status:'unavailable'};
  return {status:'research',score:Math.round(100*predict(artifact.model,vector))};
}
