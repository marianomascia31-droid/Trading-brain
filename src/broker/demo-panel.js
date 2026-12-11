const labels = {
  accepted:'Stato riconciliato dal broker', partial:'Esecuzione parziale confermata',
  unconfirmed:'Esito ambiguo · riconcilia presso cTrader', unprotected:'Protezione non confermata · verifica subito in cTrader',
  rejected:'Rifiutato dal broker'
};
const isOpening = signal => ['BUY','SELL'].includes(signal.type);
const price = value => Number.isFinite(value) ? String(value) : '—';

export function createDemoPanel({ page, get, choose, stop, record, clock=Date.now, browser=globalThis }) {
  const $ = id => page.getElementById(id);
  const make = (tag,text) => Object.assign(page.createElement(tag),{textContent:text});
  const button = (text,run) => Object.assign(make('button',text),{type:'button',onclick:run});
  let state={}, portfolio, account, observedAt=0, busy=false, loading=false, selection=null, sessionFault=false, activation=0;
  let collaudoAccount=null, collaudoPlan=null, collaudoId=null;
  const attempts = new Set(), unresolved = new Map(), notified = new Set();
  const notice = text => { $('demo-notice').textContent=text; };
  async function call(path, body) {
    const response=await browser.fetch('/api/broker/demo-'+path, {
      method:body===undefined?'GET':'POST', credentials:'same-origin', cache:'no-store',
      signal:AbortSignal.timeout(28000), ...(body===undefined ? {} : {headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
    });
    let payload;
    try{ payload=await response.json(); } catch {}
    if (!response.ok) throw Object.assign(new Error(response.status===404 && path==='control' ?
      'Il gateway in uso non supporta ancora Trading Brain 4.0.4.' : payload?.error ?? 'Gateway demo · HTTP '+response.status), {status:response.status});
    return payload;
  }
  async function stableKey(text) {
    const hash=await browser.crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
    return [...new Uint8Array(hash)].map(value=>value.toString(16).padStart(2,'0')).join('');
  }
  function dialog(title,detail,onApprove) {
    const form=$('demo-confirm');
    if (form.open) return;
    $('demo-confirm-title').textContent=title;
    $('demo-confirm-detail').textContent=detail;
    $('demo-confirm-yes').onclick=()=>{ form.close(); void run(onApprove); };
    form.showModal();
  }
  const collaudoDialog=$('demo-collaudo-dialog'), collaudoForm=$('demo-collaudo-form');
  const collaudoStatus=text=>{ $('demo-collaudo-status').textContent=text; };
  const collaudoActions=()=> $('demo-collaudo-actions');
  const euros=value=>Number.isFinite(value) ? new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR'}).format(value) : '—';
  async function collaudoRun(action) {
    if(busy) return;
    await run(async()=>{
      try { await action(); } catch(error) { collaudoStatus(error.message); }
    });
  }
  function verifyCollaudoAccount() {
    const current=get();
    if(!current.ready || current.account!==collaudoAccount) throw Error('Conto Pepperstone Demo cambiato. Riapri il collaudo.');
    return current;
  }
  async function loadCollaudo() {
    verifyCollaudoAccount();
    let result;
    try { result=await call('collaudo-result',{id:collaudoId}); }
    catch(error) {
      if(error.status!==404) throw error;
      verifyCollaudoAccount();
      collaudoId=null;
      collaudoForm.hidden=false;
      collaudoActions().replaceChildren();
      collaudoStatus('Nessun ordine registrato per questo preventivo. Puoi prepararne uno nuovo.');
      return;
    }
    verifyCollaudoAccount();
    const items=[button('Aggiorna dal broker',()=>collaudoRun(loadCollaudo))];
    if(result.state==='open'){
      const position=result.positionId;
      const protection=result.opening.status==='unprotected' ? ' · Verifica subito le protezioni in cTrader' : '';
      collaudoStatus('Posizione broker '+position+' · '+result.volumeUnits+' unità · ingresso '+price(result.entry)+
        ' · SL '+price(result.stop)+' · TP '+price(result.target)+protection);
      if(result.closing?.status!=='unconfirmed') items.push(button('Chiudi collaudo',()=>dialog(
        'Conferma chiusura Pepperstone Demo','Chiudi la posizione broker '+position+'?',
        ()=>collaudoAction(()=>call('collaudo-close',{id:collaudoId,confirmClose:true})))));
    } else if(result.state==='closed'){
      collaudoForm.hidden=false;
      collaudoStatus('Posizione '+result.positionId+' chiusa · P&L netto '+euros(result.net)+' · lordo '+euros(result.gross)+
        ' · swap '+euros(result.swap)+' · commissioni '+euros(result.commission)+' · conversione '+euros(result.conversionFee));
    } else if(result.state==='awaiting-history'){
      collaudoStatus('Posizione assente tra le aperte. In attesa delle esecuzioni complete per il P&L.');
    } else {
      if(result.state==='rejected') collaudoForm.hidden=false;
      collaudoStatus(labels[result.state] ?? 'Stato ordine in attesa di riconciliazione.');
    }
    const ambiguous=result.closing?.status==='unconfirmed' ? result.closing.id :
      result.opening.status==='unconfirmed' ? result.opening.id : null;
    if(ambiguous) items.push(button('Riconcilia ordine',()=>collaudoRun(
      ()=>collaudoAction(()=>call('reconcile',{id:ambiguous})))));
    collaudoActions().replaceChildren(...items);
  }
  async function collaudoAction(action) {
    verifyCollaudoAccount();
    collaudoActions().replaceChildren(button('Aggiorna dal broker',()=>collaudoRun(loadCollaudo)));
    try { await action(); } catch(error) {
      collaudoStatus(error.message+' · Verifica il registro prima di un nuovo preventivo.');
      return;
    }
    await loadCollaudo();
  }
  $('demo-collaudo').onclick=()=>{
    if(busy || collaudoDialog.open) return;
    collaudoDialog.showModal();
    void collaudoRun(async()=>{
      const current=get();
      if(collaudoAccount!==current.account) { collaudoPlan=null; collaudoId=null; }
      collaudoAccount=current.account;
      collaudoForm.hidden=true;
      collaudoActions().replaceChildren();
      verifyCollaudoAccount();
      const control=await call('control');
      verifyCollaudoAccount();
      if(!control.permitted){
        collaudoStatus('La sessione Pepperstone è in sola lettura.');
        if(control.consentRequired) collaudoActions().append(button('Autorizza trading demo',()=>$('demo-oauth').click()));
        return;
      }
      collaudoId=(control.orders??[]).find(row=>row.purpose==='collaudo-demo')?.id ?? collaudoId;
      collaudoForm.elements.symbol.replaceChildren(...current.demoSymbols.map(symbol=>new Option(symbol,symbol)));
      if(collaudoId) await loadCollaudo();
      else {
        collaudoForm.hidden=false;
        collaudoStatus('Conto Pepperstone Demo verificato. Scegli strumento e direzione.');
      }
    });
  };
  collaudoForm.onsubmit=event=>{
    event.preventDefault();
    void collaudoRun(async()=>{
      verifyCollaudoAccount();
      collaudoActions().replaceChildren();
      const plan=await call('collaudo-preview',{symbol:collaudoForm.elements.symbol.value,
        side:collaudoForm.elements.side.value,confirmManual:true});
      verifyCollaudoAccount();
      collaudoPlan=plan;
      const detail=plan.symbol+' '+plan.side+' · '+plan.volumeUnits+' unità · ingresso indicativo '+price(plan.reference)+
        ' · SL '+price(plan.stop)+' · TP '+price(plan.target)+' · margine '+euros(plan.margin)+' · rischio '+euros(plan.cash);
      collaudoStatus(detail+' · Scade alle '+new Date(plan.expiresAt).toLocaleTimeString('it-IT'));
      collaudoActions().append(button('Conferma apertura…',()=>dialog('Apri collaudo Pepperstone Demo',detail,async()=>{
        if(collaudoPlan!==plan || clock()>=plan.expiresAt) throw Error('Preventivo scaduto. Preparane uno nuovo.');
        collaudoId=plan.id;
        collaudoForm.hidden=true;
        collaudoPlan=null;
        await collaudoAction(()=>call('order',{id:plan.id,confirmCollaudo:true}));
      })));
    });
  };
  async function run(action) {
    if (busy) return;
    busy=true;
    try { await action(); } catch(error) { notice(error.message); }
    finally { busy=false; render(); }
  }
  async function sync() {
    const current=get();
    if (loading || !current.ready || !current.account || !current.visible) return;
    loading=true;
    const id=current.account;
    if (account!==id) { state={}; portfolio=null; observedAt=0; account=id; attempts.clear(); unresolved.clear(); notified.clear(); }
    try {
      const status = await call('control');
      if(get().account!==id || !get().ready) return;
      const armWasActive=state.mode;
      state=status;
      if (armWasActive && !state.mode && get().assistant?.mode==='automatic') notice('Finestra demo terminata o Kill Switch attivo.');
      if (sessionFault) void record({id:'broker-connection|'+id+'|'+clock(),type:'brokerConnection',
        reason:'Gateway Pepperstone di nuovo raggiungibile',at:clock()}).catch(()=>{});
      sessionFault=false;
      if (clock()-observedAt>=18_000) {
        try {
          const response=await browser.fetch('/api/broker/portfolio?account='+encodeURIComponent(id),{
            credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(14000)
          });
          if (response.ok && get().account===id && get().ready) {
            portfolio=await response.json(); observedAt=clock();
            for (const exit of portfolio.exits ?? []) {
              const event='broker-exit|'+id+'|'+exit.id;
              if (exit.closedAt<=observedAt && observedAt-exit.closedAt<120000 && !notified.has(event)) {
                notified.add(event);
                void record({id:event,type:exit.cause==='stop'?'brokerStop':exit.cause==='target'?'brokerTarget':'brokerClose',instrument:exit.symbol,direction:exit.side,exit:exit.exit,
                  reason:'Esecuzione di chiusura letta dallo storico Pepperstone demo',at:exit.closedAt}).catch(()=>{});
              }
            }
          }
        } catch { /* The public state remains visible when the portfolio is temporarily unavailable. */ }
      }
    } catch (error) {
      state={}; portfolio=null;
      if (!sessionFault) {
        notice(error.message);
        sessionFault=true;
        if (error.status!==404) void record({id:'broker-connection|'+id+'|'+clock(),type:'brokerConnection',
          reason:'Gateway Pepperstone non disponibile',at:clock()}).catch(()=>{});
      }
    } finally { loading=false; render(); }
  }
  function active(mode, current) {
    return current.ready && current.visible && state.permitted && state.account===current.account &&
      state.mode===mode && state.until>clock() && current.assistant?.mode===mode;
  }
  const eligible = (signal,current) => isOpening(signal) && signal.demo?.account===current.account &&
    signal.observedAt>=current.assistant?.at && signal.observedAt<=clock() && clock()<signal.demo.expiresAt;
  async function dispatch(signal, mode) {
    const current=get();
    if(!active(mode,current) || !eligible(signal,current)) throw Error('Modalità ferma o segnale scaduto.');
    const id=await stableKey(current.account+'|'+signal.id);
    if(attempts.has(id)) throw Error('Comando già inviato. Usa Riconcilia.');
    attempts.add(id);
    const intent={ id,action:'open',mode,side:signal.type,symbol:signal.instrument,issuedAt:signal.observedAt,
      expiresAt:signal.demo.expiresAt,riskPercent:signal.demo.riskPercent,reference:signal.reference,
      stop:signal.manual.stop,target:signal.manual.target };
    if(!active(mode,get())) throw Error('Assistente fermo prima dell’invio.');
    return send(intent, signal);
  }
  async function send(intent, signal) {
    const current=get(), chosen=current.account;
    if (!current.ready || !state.permitted || chosen!==state.account) throw Error('Conto demo da verificare.');
    unresolved.set(intent.id,{ id:intent.id,status:'unconfirmed',action:intent.action,signal });
    try {
      const result=await call('order',intent);
      if (get().account!==chosen) return;
      if (!['unconfirmed','unprotected'].includes(result.status)) unresolved.delete(intent.id);
      if (signal && result.positionId && ['accepted','partial'].includes(result.status)) {
        await remember(result,signal);
      } else if (['close','partial-close'].includes(intent.action) && result.brokerExecution) {
        await record({id:'broker-command|'+result.id,type:'brokerClose',
          reason:'Chiusura o riduzione confermata da Pepperstone demo',at:clock()});
      }
      notice(labels[result.status] ?? 'Controlla il registro ordini.');
    } catch(error) {
      if ([400,401,403,409,422].includes(error.status)) unresolved.delete(intent.id);
      notice(unresolved.has(intent.id) ? 'Esito non ottenuto. Riconcilia il comando prima di qualsiasi nuovo invio.' : error.message);
    }
    observedAt=0;
    await sync();
  }
  async function remember(result,signal) {
    const current=get();
    await record({id:'broker-command|'+result.id,type:'brokerOpen', instrument:signal.instrument,direction:signal.type,
      positionId:signal.positionId, brokerPosition:result.positionId,reference:result.entry,stop:result.stop,target:result.target,
      reason:'Esecuzione confermata da Pepperstone demo',at:clock()}, {result,signal,account:current.account});
  }
  $('demo-oauth').onclick=()=>dialog('Autorizza Pepperstone demo',
    'Sulla pagina cTrader seleziona esclusivamente il conto demo già collegato. Al ritorno l’assistente sarà fermo.',
    async()=>{
      const result=await call('authorize',{});
      const authorize=new URL(result.authorize);
      if(authorize.origin!=='https://id.ctrader.com' || authorize.pathname!=='/my/settings/openapi/grantingaccess/' ||
        authorize.searchParams.get('scope')!=='trading') throw Error('Indirizzo OAuth cTrader non valido');
      browser.location.assign(authorize.href);
    });
  $('demo-start').onclick=()=>{
    const mode=$('demo-mode').value;
    if(mode==='signals') return run(async()=>{
      if(state.permitted && state.mode) await call('stop',{});
      state.mode=null;
      await choose(mode,0);
      notice('Assistente attivo · solo segnali.');
    });
    const risk=Number($('demo-risk').value);
    if(!(risk>0 && risk<=.5)) return notice('Rischio ammesso da 0 a 0,5% dell’equity demo.');
    dialog(mode==='automatic'?'Avvia Demo automatico':'Avvia Demo con conferma',
      (mode==='automatic'?'Autorizzi l’invio automatico per 15 minuti dei segnali nuovi validi.':'Ogni ingresso richiede una conferma separata.')+
      ' Il rischio richiesto è '+risk+'%. Controlla mercati e strategia prima di attivare.',
      async()=>{
        if(!state.permitted) throw Error('Prima autorizza il conto e verifica il gateway.');
        await choose('prepare',risk);
        const attempt=++activation;
        const armed=await call('arm',{mode,confirm:true});
        try {
          if(attempt!==activation) throw Error('Avvio annullato.');
          await choose(mode,risk);
        }
        catch(error) { await call('stop',{}).catch(()=>{}); throw error; }
        Object.assign(state,armed);
        notice('Modalità demo attiva fino a '+new Date(armed.until).toLocaleTimeString('it-IT')+'.');
      });
  };
  $('demo-stop').onclick=async()=>{
    activation++;
    state.mode=null;
    try {
      const tasks=[stop()];
      if(state.permitted) tasks.push(call('stop',{}).then(value=>{
        if(!value.halted) throw Error('Arresto del gateway non confermato.');
      }));
      await Promise.all(tasks);
      notice('Assistente fermo. Le protezioni rimangono presso il broker.');
    } catch (error) { notice(error.message); }
    finally { render(); }
  };
  $('demo-refresh').onclick=()=>{ observedAt=0; void sync(); };
  function editProtection(position, mode) {
    const dialogBox=$('demo-protect');
    if (dialogBox.open) return;
    const form=$('demo-protect-form'), fields=form.elements;
    fields.stop.value=position.stop ?? '';
    fields.target.value=position.target ?? '';
    fields.volume.value='';
    $('demo-protect-title').textContent=mode==='amend'?'Modifica protezioni demo':'Chiusura parziale demo';
    fields.stop.closest('label').hidden=fields.target.closest('label').hidden=mode!=='amend';
    fields.volume.closest('label').hidden=mode!=='partial-close';
    form.onsubmit=event=>{
      event.preventDefault();
      const values=mode==='amend' ? {stop:Number(fields.stop.value),target:Number(fields.target.value)} :
        {volume:Math.round(Number(fields.volume.value)*100)};
      dialogBox.close();
      dialog('Conferma operazione demo',position.symbol+' · '+position.id,
        async()=>send({id:browser.crypto.randomUUID(),action:mode,positionId:position.id,...values}));
    };
    dialogBox.showModal();
  }
  function render() {
    const current=get();
    const mode=current.assistant?.mode;
    const valid = current.ready && state.account===current.account;
    $('demo-oauth').hidden = !(current.ready && state.configured && state.consentRequired);
    $('demo-mode').disabled=!current.ready;
    $('demo-start').disabled=!current.ready || busy;
    $('demo-stop').disabled=!current.ready && !mode;
    const cash=new Intl.NumberFormat('it-IT',{style:'currency',currency:current.summary?.currency ?? 'EUR'});
    const money=value=>Number.isFinite(value)?cash.format(value):'—';
    const availablePortfolio=current.ready && account===current.account && portfolio;
    const float = availablePortfolio?.positions && availablePortfolio.positions.every(row=>Number.isFinite(row.pnl)) ?
      availablePortfolio.positions.reduce((sum,row)=>sum+row.pnl,0) : null;
    $('demo-facts').textContent = current.ready ? 'Saldo '+money(current.summary?.balance)+' · Equity '+money(current.summary?.equity)+
      ' · P&L flottante '+money(float)+
      (availablePortfolio ? ' · Posizioni '+availablePortfolio.positions.length+' · Margine usato '+money(availablePortfolio.usedMargin)+
        ' · Portafoglio letto alle '+new Date(availablePortfolio.at).toLocaleTimeString('it-IT') : '') :
      'Collega e seleziona il conto cTrader demo.';
    $('demo-assistant').textContent = mode==='signals' && current.ready ? 'Assistente attivo · solo segnali' :
      valid && active(mode,current) ? 'Assistente attivo · '+(mode==='automatic'?'Demo automatico':'Demo con conferma') : 'Assistente demo fermo';
    $('demo-plan').textContent = 'Strategia e mercati · '+(current.plan || 'nessun mercato assegnato');
    if ($('view-home').hidden) return;
    const panel=$('demo-actions');
    if(panel.contains(page.activeElement)) return;
    const signal=valid && current.signals.findLast(item=>eligible(item,current));
    const actions=[];
    if(signal && active('manual',current)) actions.push(button('Conferma '+signal.type+' '+signal.instrument,
      ()=>dialog('Invia ordine Pepperstone demo',signal.type+' '+signal.instrument+
      ' · SL '+price(signal.manual?.stop)+' · TP '+price(signal.manual?.target),
      async()=>dispatch(signal,'manual'))));
    for (const row of availablePortfolio?.positions ?? []) {
      const item=make('p',row.symbol+' · '+row.side+' · '+row.units+' unità · '+money(row.pnl)+' · SL '+price(row.stop)+' · TP '+price(row.target));
      if(valid && state.permitted) item.append(
        button('Chiudi',()=>dialog('Chiudi posizione Pepperstone demo',row.symbol+' · '+row.id,
          async()=>send({id:browser.crypto.randomUUID(),action:'close',positionId:row.id}))),
        button('Parziale',()=>editProtection(row,'partial-close')),
        button('SL/TP',()=>editProtection(row,'amend')));
      actions.push(item);
    }
    for (const row of availablePortfolio?.orders ?? []) {
      actions.push(make('p','Ordine pendente · '+row.symbol+' · '+row.side+' · '+row.units));
      if(valid && state.permitted) actions.push(button('Annulla '+row.id,()=>dialog('Annulla ordine pendente demo',row.symbol,
        async()=>send({id:browser.crypto.randomUUID(),action:'cancel',orderId:row.id}))));
    }
    if (valid) for (const entry of [...(state.orders ?? []),...unresolved.values()]
      .filter((item,i,all)=>all.findIndex(row=>row.id===item.id)===i).slice(0,8)) {
      const item=make('p',(entry.action ?? 'Comando')+' · '+(labels[entry.status] ?? entry.status));
      if(['unconfirmed','unprotected'].includes(entry.status)) item.append(button('Riconcilia',()=>run(async()=>{
        const result=await call('reconcile',{id:entry.id});
        const signal=unresolved.get(entry.id)?.signal;
        if(!['unconfirmed','unprotected'].includes(result.status)) unresolved.delete(entry.id);
        if(signal && result.positionId && ['accepted','partial'].includes(result.status)) await remember(result,signal);
        notice(labels[result.status] ?? result.status);
        await sync();
      })));
      actions.push(item);
    }
    panel.replaceChildren(...actions);
  }
  return { render, sync, async tick() {
    const current=get();
    if (busy || loading || !active('automatic',current)) return;
    const exit=current.exits.find(item=>item.at>=current.assistant.at && item.at<=clock() && clock()-item.at<=120000);
    if (exit && portfolio?.positions.some(item=>item.id===exit.positionId)) {
      const id=await stableKey('close|'+current.account+'|'+exit.positionId+'|'+exit.at);
      if(!attempts.has(id) && !state.orders?.some(item=>item.id===id) && !busy && active('automatic',get())) {
        return run(async()=>{ attempts.add(id); await send({id,action:'close',mode:'automatic',positionId:exit.positionId}); });
      }
    }
    const signals=current.signals.filter(item=>eligible(item,current)).slice(-8).reverse();
    for(const signal of signals) {
      const key=await stableKey(current.account+'|'+signal.id);
      if(attempts.has(key) || state.orders?.some(item=>item.id===key)) continue;
      if (busy) return;
      return run(async()=>dispatch(signal,'automatic'));
    }
  }};
}
