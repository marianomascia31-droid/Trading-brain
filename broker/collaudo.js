const form = document.querySelector('form');
const output = document.querySelector('[role=status]');
const button = form.querySelector('button');
async function request(path, data) {
  const response = await fetch('/api/broker/' + path, {
    cache: 'no-store', credentials: 'same-origin', signal: AbortSignal.timeout(28000),
    ...(data === undefined ? {} : { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(data) })
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error ?? 'Richiesta al gateway non riuscita.');
  return result;
}
async function check() {
  const status = await request('status');
  if (!status.connected || !status.tradingAuthorized) throw Error('Apri Trading Brain in questo browser e verifica l’autorizzazione del conto Pepperstone Demo.');
  for (const symbol of Object.keys(status.symbols ?? {})) form.elements.symbol.add(new Option(symbol,symbol));
  if (!form.elements.symbol.options.length) throw Error('Catalogo Pepperstone Demo non ancora disponibile.');
  output.textContent = 'Conto Pepperstone Demo verificato. Scegli strumento e direzione.';
  button.disabled = false;
}
form.addEventListener('submit',async event=>{
  event.preventDefault();
  if (button.disabled) return;
  button.disabled = true;
  output.textContent = 'Verifica di quote, volume minimo, margine e protezioni…';
  try {
    const control = await request('demo-control');
    if (!control.permitted || control.mode==='automatic') throw Error('Conto non autorizzato o modalità automatica attiva.');
    if (control.mode!=='manual') await request('demo-arm',{mode:'manual',confirm:true});
    const data = await request('demo-collaudo-preview',{symbol:form.elements.symbol.value,side:form.elements.side.value});
    const euros = new Intl.NumberFormat('it-IT',{style:'currency',currency:'EUR'});
    output.textContent = [
      data.id, data.symbol+' '+data.side, 'Volume minimo: '+data.volumeUnits+' unità',
      'Prezzo di riferimento: '+data.reference, 'Stop loss: '+data.stop, 'Take profit: '+data.target,
      'Rischio stimato: '+euros.format(data.cash), 'Margine stimato: '+euros.format(data.margin),
      'Valido fino alle '+new Date(data.expiresAt).toLocaleTimeString('it-IT'),
      'Preventivo preparato. Nessun ordine inviato.'
    ].join('\n');
  } catch(error) { output.textContent = error.message; }
  finally { button.disabled = false; }
});
check().catch(error=>{ output.textContent = error.message; });
