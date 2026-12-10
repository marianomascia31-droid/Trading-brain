import test from 'node:test';
import assert from 'node:assert/strict';
import {createUpstashDemoJournal} from '../broker/demo-journal.js';
test('journal Upstash usa chiavi separate, lease obbligatorio ed errori senza credenziali',async()=>{
  const calls=[];
  const fetcher=async (_url,request)=>{
    assert.equal(request.headers.Authorization,'Bearer fixture');
    const command=JSON.parse(request.body);calls.push(command);
    if(command[0]==='SET')return Response.json({result:'OK'});
    if(command[0]==='EVAL')return Response.json({result:'ok'});
    return Response.json({result:null});
  };
  const journal=createUpstashDemoJournal({url:'https://example.test/',token:'fixture',namespace:'integration'},fetcher);
  await assert.rejects(journal.reserve(8,'id',{status:'unconfirmed'}),/Lease/);
  await journal.exclusive(8,async()=>{
    assert.equal(await journal.unresolved(8),false);
    await journal.reserve(8,'id',{status:'unconfirmed'});
    await journal.complete(8,'id',{status:'partial'});
    await journal.halt(8);
  });
  assert.equal(calls[0][1],'trading-brain:demo:integration:{8}:lease');
  assert.equal(calls.filter(row=>row[0]==='EVAL').length,4);
  assert.equal(calls.some(row=>row.includes('fixture')),false);
});
