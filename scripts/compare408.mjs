import {readFileSync} from 'node:fs';
import {confirmedSeries,evaluate,evidence} from '../broker/selective.js';
import {baseline,strongest} from '../src/strategy.js';
import {sizeSignal,sessionIssue} from '../src/live/assistant.js';
const {calendar,rows,start,sample,sha256}=JSON.parse(readFileSync(0,'utf8'));
const symbol='XAU/USD', cfg={symbol,account:1,threshold:80,risk:1,frame:'M5',since:start};
const spec={brokerName:'XAUUSD',calendar,quoteCurrency:'USD',tradeSpec:{minVolume:100,stepVolume:100,maxVolume:100000,lotVolume:10000}};
import {frames,GRACE} from '../src/market.js';
const frameNames=['M5','M15','H1'];
const index={M5:0,M15:0,H1:0}, memory={},cache={}, series={};
const records=[],reasons={},slots={};
const stats={sample,sha256,total:0,common:0,first:null,last:null};
for(const [i,bar] of rows.M5.entries()) {
  const at=Math.max(bar.availableAt,bar.end+60000);
  if(bar.t<start) continue;
  stats.total++;
  if(sessionIssue(spec,at) || at>=bar.end+300000) continue;
  for(const frame of frameNames) {
    const all=rows[frame];
    while(index[frame]<all.length && all[index[frame]].t<=at) index[frame]++;
    // No still-forming OHLC used as a decision input.
    const bars=all.slice(Math.max(0,index[frame]-310),index[frame]).filter(b=>b.availableAt<=at && b.end+60000<=at);
    if(frame!=='M5' && slots[frame]===bars.at(-1)?.t && series[frame]) continue;
    slots[frame]=bars.at(-1)?.t;
    series[frame]=bars.length?confirmedSeries(symbol,spec,frame,{bars},at):[];
  }
  if(series.M5.at(-1)?.t!==bar.t || series.M5.length<64 || series.M15.length<32 || series.H1.length<55) continue;
  if(frameNames.some(f=>series[f].at(-1).end+GRACE+frames[f].ms<=at)) continue;
  stats.common++;
  stats.first??=new Date(at).toISOString();stats.last=new Date(at).toISOString();
  for(const f of ['M15','H1']) if(cache[f+'At']!==series[f].at(-1).end) {
    cache[f+'At']=series[f].at(-1).end;cache[f]=evidence(series[f],f);
  }
  // Controlled spread and sizing fixture, not broker fills or account history.
  const status={selected:1,connected:true,symbols:{[symbol]:spec},account:{at,balance:1000,equity:1000,currency:'EUR'},
    quotes:{[symbol]:{at,bid:bar.c,ask:bar.c+.20}},fx:{USD:{at,rate:.90}}};
  const signal=evaluate(memory,cfg,series,status,{positions:[],at},at,cache);
  reasons[signal.reason]=(reasons[signal.reason]??0)+1;
  const result=baseline.evaluate(series.M5);
  if(!result)continue;
  const choice=strongest(result);
  const side=choice.direction, stop=bar.c-side*1.5*result.atr, target=bar.c+side*3*result.atr;
  const sized=sizeSignal({instrument:symbol,type:side>0?'BUY':'SELL',reference:bar.c,manual:{stop,target}},status,at,cfg.risk);
  if(choice.score>=cfg.threshold && sized.lots) records.push({i,score:choice.score,side:choice.direction,selected:signal.action!=='NO TRADE'});
}
// Outcomes are computed only after the decision pass, with common finite horizons.
function summary(list) {
  const outcomes=list.flatMap(({i,side})=>{
    const ref=rows.M5[i], future=rows.M5[i+6];
    return future?.end-ref.end===1800000 ? [side*(future.c-ref.c)] : [];
  });
  const mean=outcomes.length ? outcomes.reduce((a,b)=>a+b)/outcomes.length : null;
  return {signals:list.length,buy:list.filter(r=>r.side>0).length,score80:list.filter(r=>r.score===80).length,
    flips5m:list.filter((r,i)=>i && list[i-1].side!==r.side && rows.M5[r.i].t-rows.M5[list[i-1].i].t===300000).length,
    valid30m:outcomes.length,mean30m:mean,afterSpread:mean==null?null:mean-.2,positiveAfterSpread:outcomes.filter(x=>x>.2).length};
}
console.log(JSON.stringify({...stats,original:summary(records),selective:summary(records.filter(r=>r.selected)),reasons},null,2));
