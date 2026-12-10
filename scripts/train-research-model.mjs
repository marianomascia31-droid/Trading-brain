import { readFile,writeFile } from 'node:fs/promises';
import { instrumentFor } from '../src/market.js';
import { importCsv } from '../src/simulation/data.js';
import { baseline,strongest } from '../src/strategy.js';
import { createMarketIntelligence,updateMarketIntelligence,marketContext } from '../src/intelligence/context.js';
import { extractFeatures,labelHistory,trainChronological } from '../src/research/ml.js';

const [input,output,symbol,frame,dateFrom,dateTo,friction]=process.argv.slice(2);
if(!input||!output||!symbol||!frame||!dateFrom||!dateTo||friction==null)throw Error(
  'Uso: node scripts/train-research-model.mjs storico.csv modello.json XAU/USD M5 2026-10-05 2026-11-19 COSTI_BPS');
const instrument=instrumentFor(symbol);
if(!instrument)throw Error('Strumento non configurato');
const start=Date.parse(dateFrom),end=Date.parse(dateTo),costBps=Number(friction);
if(!Number.isFinite(start)||!Number.isFinite(end)||start>=end)throw Error('Intervallo non valido');
const dataset=importCsv(await readFile(input,'utf8'),instrument,frame,end+86_400_000);
const tracker=createMarketIntelligence(instrument,frame);
let cachedAt=null,context,technical;
const calculated=labelHistory(dataset.series[frame],instrument,{start,end,costBps,features:(history,params)=>{
  if(cachedAt!==params.at){
    updateMarketIntelligence(tracker,history,params.at);
    context=marketContext(tracker,{asOf:params.at});
    technical=baseline.evaluate(history);
    cachedAt=params.at;
  }
  const score=params.direction>0?technical?.buy.score:technical?.sell.score;
  if(!technical || strongest(technical).direction!==params.direction || score<80)return null;
  return extractFeatures(history,{...params,context,score});
}});
const artifact=trainChronological(calculated,{dataset:symbol+' '+frame+' '+dateFrom+'–'+dateTo+
  ' UTC · orizzonte 6 barre · costi '+costBps+' bps · candidati Original ≥80'});
await writeFile(output,JSON.stringify(artifact,null,2)+'\n',{mode:0o600,flag:'wx'});
console.log(JSON.stringify({version:artifact.version,observations:calculated.length,state:artifact.state,walkForward:artifact.walkForward},null,2));
