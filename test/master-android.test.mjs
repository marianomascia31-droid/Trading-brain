import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('manifest Android dispone di identificativo separato, target 35 e permessi minimi',async()=>{
  const text=await readFile(new URL('../android/AndroidManifest.xml',import.meta.url),'utf8');
  assert.match(text,/package="it.tradingbrain.app"/);
  assert.match(text,/android:targetSdkVersion="35"/);
  assert.match(text,/android:versionCode="40003"/);
  assert.match(text,/com\.spotware\.ct/);
  assert.match(text,/com\.pepperstoneuk\.ct/);
  assert.match(text,/android:versionName="4.0.3"/);
  assert.match(text,/android:usesCleartextTraffic="false"/);
  assert.match(text,/POST_NOTIFICATIONS/);
  assert.doesNotMatch(text,/READ_EXTERNAL_STORAGE|SCHEDULE_EXACT_ALARM|FOREGROUND_SERVICE|AccessibilityService/);
});
test('bridge Android conferma chunk, gestisce permission e instrada una notifica',async()=>{
  const nav=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'Test TradingBrainAndroid/4.0.3'}});
  const old=globalThis.addEventListener;
  let listen;
  globalThis.addEventListener=(_type,fn)=>{listen=fn;};
  try{
    const {androidAction,androidShell,nativeAlerts,saveAndroidFile}=await import('../src/android-platform.js?bridge-test');
    assert.equal(androidShell,true);
    const calls=[];
    const channel={
      postMessage(raw) {
        const data=JSON.parse(raw);
        calls.push(data);
        const messages={hello:['permission','denied'],askPermission:['permissionResult','granted'],
          exportStart:['exportAck','start'],exportChunk:['exportAck','chunk'],exportFinish:['exportAck','finish']};
        const response=messages[data.type];
        if(data.type==='notify')queueMicrotask(()=>this.onmessage({data:JSON.stringify({type:'notifyAck',id:data.id,ok:true})}));
        if(data.type==='copyTrade'||data.type==='openCtrader')queueMicrotask(()=>this.onmessage({data:JSON.stringify({
          type:'actionAck',id:data.id,ok:data.type==='copyTrade',reason:'cTrader non rilevato'
        })}));
        if(response)queueMicrotask(()=>this.onmessage({data:JSON.stringify({type:response[0],value:response[1]})}));
      }
    };
    listen({data:'TradingBrainAndroid',origin:'',ports:[channel]});
    assert.equal(await nativeAlerts.requestPermission(),'granted');
    await nativeAlerts.send({id:'stop-1',type:'stop',at:100,instrument:'XAU/USD'});
    await saveAndroidFile('test.csv',new Blob(['foo']));
    assert.deepEqual(calls.map(item=>item.type),['hello','askPermission','notify','exportStart','exportChunk','exportFinish']);
    assert.equal(calls.find(item=>item.type==='notify').channel,'signals');
    assert.equal(calls.find(item=>item.type==='notify').route,'signals');
    assert.equal(calls.find(item=>item.type==='exportChunk').data,'Zm9v');
    await androidAction('copyTrade','123.45');
    assert.equal(calls.at(-1).text,'123.45');
    await assert.rejects(androidAction('openCtrader'),/cTrader non rilevato/);
    await assert.rejects(saveAndroidFile('empty.zip',new Blob()),/48 MiB/);
  }finally{
    Object.defineProperty(globalThis,'navigator',nav);
    if(old)globalThis.addEventListener=old;else delete globalThis.addEventListener;
  }
});
