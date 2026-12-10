import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReleaseSchedule, parseTreasury, parseBlsSeries, macroFeed } from '../broker/macro.js';
import { intelligenceAssessment, intermarketContext } from '../src/research/intelligence.js';
const at=Date.parse('2026-03-08T10:00Z');
const ics=value=>'BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:1\nDTSTART;TZID=US-Eastern:'+value+
  '\nSUMMARY:Consumer Price Index\nEND:VEVENT\nEND:VCALENDAR';
test('BLS riconosce DST, ignora date impossibili e non presume il consenso',()=>{
  const [event]=parseReleaseSchedule(ics('20260309T083000'),at);
  assert.equal(new Date(event.scheduledAt).toISOString(),'2026-03-09T12:30:00.000Z');
  assert.equal(event.importance,'high');
  assert.equal(event.consensus,undefined);
  assert.throws(()=>parseReleaseSchedule(ics('20260308T023000'),at));
});
test('Treasury distingue i campi mancanti e data di disponibilità',()=>{
  const rows=parseTreasury('Date,"2 Yr","10 Yr"\n03/07/2026,3.8,4.2\n03/06/2026,,0\n03/09/2026,5,6',at);
  assert.deepEqual(rows,[{date:'2026-03-07',knownAt:at,y2:3.8,y10:4.2}]);
});
test('provider cache richieste concorrenti e segnala degradazione indipendente',async()=>{
  let calls=0;
  const read=macroFeed(async url=>{
    calls++;
    return url.includes('bls')?new Response(ics('20260309T083000')):new Response('unavailable',{status:503});
  },()=>at,{observations:false});
  const [a,b]=await Promise.all([read(),read()]);
  assert.equal(a,b);
  assert.equal(calls,2);
  assert.equal(a.calendar.status,'ready');
  assert.equal(a.treasury.status,'unavailable');
  assert.equal(await read(),a);
});
test('eventi pubblicati dopo la decisione non possono bloccare segnali retroattivamente',()=>{
  const scheduledAt=at+120000, live={fetchedAt:at+1,expiresAt:at+400000,calendar:{status:'ready',
    events:[{id:'one',currency:'USD',importance:'high',knownAt:at+1,scheduledAt}]}};
  assert.equal(intelligenceAssessment({mode:'technical',at,score:80}).scores.decision,80);
  const before=intelligenceAssessment({mode:'macro',at,live,instrument:'XAU/USD'});
  assert.equal(before.degraded,true);
  assert.equal(before.blocked,false);
  assert.equal(intelligenceAssessment({mode:'macro',at:at+1,live,instrument:'XAU/USD'}).blocked,true);
  assert.equal(intelligenceAssessment({mode:'macro',at:at+1,live,instrument:'GER40',requireData:true}).blocked,true);
});
test('rendimenti confrontati sullo stesso intervallo, controllando conferma e freschezza',()=>{
  const step=300000;
  const bars=Array.from({length:80},(_,i)=>({t:at+i*step,end:at+(i+1)*step,c:100+i%7+i/10}));
  const observed=bars.at(-1).end+60000;
  assert.equal(intermarketContext(bars,{a:bars},observed).markets[0].series[2].correlation,1);
  assert.equal(intermarketContext(bars,{a:bars.slice(0,-1)},observed).status,'unavailable');
  assert.equal(intermarketContext(bars,{a:bars},observed+31*60000).status,'unavailable');
});

test('BLS via API separa periodo mensile e istante osservato, esclude annuali e futuri',()=>{
 const id='CUSR0000SA0';
 const text=JSON.stringify({status:'REQUEST_SUCCEEDED',Results:{series:[{seriesID:id,data:[
   {year:'2026',period:'M04',value:'10'},{year:'2026',period:'M03',value:'11'},
   {year:'2026',period:'M02',value:'12'},{year:'2025',period:'M13',value:'20'}
 ]}]}});
 assert.deepEqual(parseBlsSeries(text,id,at).rows,[{period:'2026-03',value:11},{period:'2026-02',value:12}]);
 assert.equal(parseBlsSeries(text,id,at).knownAt,at);
});
