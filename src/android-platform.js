import { alertRoute, alertText } from './live/alerts.js';

export const androidShell = /\bTradingBrainAndroid\//.test(globalThis.navigator?.userAgent ?? '');
let port, notificationPermission='default', exportBusy=false, waiting=null, permissionReply;
const alertReplies=new Map(), actions=new Map();
let nextAction=0;
const post=payload=>{
  if(!port)throw Error('Collegamento Android non disponibile');
  port.postMessage(JSON.stringify(payload));
};

if(androidShell && globalThis.addEventListener) globalThis.addEventListener('message',event=>{
  if(port||event.data!=='TradingBrainAndroid'||!event.ports?.[0]||
    (event.origin && event.origin!=='null' && event.origin!==location.origin))return;
  port=event.ports[0];
  port.onmessage=({data})=>{
    let message;
    try{message=JSON.parse(data);}catch{return;}
    if(message.type==='permission'||message.type==='permissionResult'){
      notificationPermission=message.value;
      if(message.type==='permissionResult')permissionReply?.(message.value);
    }else if(message.type==='notifyAck')alertReplies.get(message.id)?.(message.ok, message.reason);
    else if(message.type==='actionAck')actions.get(message.id)?.(message.ok, message.reason);
    else if(message.type==='exportAck')waiting?.(message.value);
    else if(message.type==='section'){
      const known = ['macro', 'signals', 'connection', 'capital', 'notifications', 'monitor'];
      const route = known.includes(message.value) ? message.value : message.value === 'market' ? 'macro' : 'signals';
      if (typeof message.positionId === 'string') globalThis.dispatchEvent(new CustomEvent('trading-brain-notice',
        { detail: message.positionId }));
      globalThis.dispatchEvent(new CustomEvent('trading-brain-route', { detail: route }));
    }
  };
  post({type:'hello'});
});

export const nativeAlerts={
  id:'android-local', available:()=>notificationPermission==='granted',
  async requestPermission(){
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{permissionReply=null;resolve(notificationPermission);},20000);
      permissionReply=value=>{clearTimeout(timer);permissionReply=null;resolve(value);};
      try{post({type:'askPermission'});}catch(error){clearTimeout(timer);permissionReply=null;reject(error);}
    });
  },
  async send(event){
    const channel=event.type==='test'?'test':event.type==='macro'?'market':
      ['feed','loss','goal','connection','halt'].includes(event.type)?'system':'signals';
    return new Promise((resolve,reject)=>{
      const done=(ok, reason)=>{
        clearTimeout(timer);
        alertReplies.delete(event.id);
        if(ok)resolve();else reject(Error(reason || 'Notifica Android non confermata'));
      };
      const timer=setTimeout(()=>done(false),6000);
      alertReplies.set(event.id,done);
      try{post({type:'notify',id:event.id,channel,route:alertRoute(event.type),positionId:event.positionId,...alertText(event)});}catch{done(false);}
    });
  }
};

async function exportStep(payload, expected) {
  return new Promise((resolve,reject)=>{
    const done=error=>{
      clearTimeout(timer);
      waiting=null;
      if(error)reject(error);else resolve();
    };
    const timer=setTimeout(()=>done(Error('Android non ha confermato il trasferimento')),15000);
    waiting=value=>done(value===expected?null:Error('Preparazione del file non riuscita'));
    try{post(payload);}catch(error){done(error);}
  });
}

export async function saveAndroidFile(name, blob) {
  if(exportBusy)throw Error('Salvataggio già in corso');
  if(blob.size<=0||blob.size>48*1024*1024)throw Error('File vuoto o superiore al limite Android di 48 MiB');
  exportBusy=true;
  let opened=false;
  try{
    await exportStep({type:'exportStart'},'start');
    opened=true;
    for(let i=0;i<blob.size;i+=64*1024){
      const bytes=new Uint8Array(await blob.slice(i,i+64*1024).arrayBuffer());
      let binary='';
      for(const byte of bytes)binary+=String.fromCharCode(byte);
      await exportStep({type:'exportChunk',data:btoa(binary)},'chunk');
    }
    await exportStep({type:'exportFinish',name},'finish');
  }catch(error){
    if(opened)try{post({type:'exportAbort'});}catch{}
    throw error;
  }finally{exportBusy=false;}
}

export function androidAction(type, text) {
  return new Promise((resolve, reject) => {
    const id = String(++nextAction);
    const finish = (ok, reason) => {
      clearTimeout(timer);
      actions.delete(id);
      if (ok) resolve(); else reject(Error(reason || 'Azione Android non disponibile'));
    };
    const timer = setTimeout(() => finish(false, 'Android non ha confermato l’azione'), 3000);
    actions.set(id, finish);
    try { post({ type, id, text }); } catch (error) { finish(false, error.message); }
  });
}
