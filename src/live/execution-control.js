export const modeOf=root=>root.executionControl?.mode==='signals'?'signals':'paper';
export const paperHalted=root=>root.executionControl?.halted===true;
export function updateExecution(root,{mode,halted},at) {
  if(!['signals','paper'].includes(mode)||typeof halted!=='boolean'||!Number.isFinite(at))throw RangeError('Controllo esecuzione non valido');
  root.executionControl={mode,halted,at};
  if(mode==='paper' && root.demoAssistant)root.demoAssistant=null;
}
export function paperEmergency(root,action,at) {
  if(!Number.isFinite(at)||!['stop','cancel','close'].includes(action))throw RangeError('Azione di emergenza non valida');
  updateExecution(root,{mode:modeOf(root),halted:true},at);
  let count=0;
  if(action==='stop')return count;
  for(const [instrument,position] of Object.entries(root.positions)){
    if(action==='cancel'&&position.status==='pending'){
      root.operations.push({...position,status:'cancelled',cancelReason:'Annullamento esplicito · Kill Switch'});
      delete root.positions[instrument];count++;
    }
    if(action==='close'&&position.status==='open'&&!position.exitIntent){
      position.exitIntent={reason:'KILL_SWITCH_PAPER',observedAt:at};
      count++;
    }
  }
  return count;
}
