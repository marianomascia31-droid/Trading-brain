# Trading Brain 4.0.4 RC · Pepperstone Demo Execution

Candidato locale basato su `a80e4b5`. APK debug con package `it.tradingbrain.app` e versionCode `40004`.

## Dati e operatività

La Home mostra saldo, equity, P&L flottante, margine e posizioni quando il gateway li restituisce. Gli importi provengono dal conto autenticato. Il valore di 1.199,37 EUR riferito dall’utente non viene usato come capitale configurato. La sezione Trade continua a mostrare storico, posizioni, esecuzioni e pendenti del broker separatamente dal paper.

- **Solo segnali** elabora il piano e mostra le indicazioni. **Demo con conferma** richiede una conferma distinta per ogni ingresso. **Demo automatico** richiede una conferma di avvio e abilita i segnali nuovi per 15 minuti. Il processo deve restare in primo piano e avere dati affidabili. Ferma disabilita gli ingressi e le uscite automatiche, mentre gli ordini protettivi già confermati restano presso cTrader.
- L’assistente acquisisce i mercati assegnati dal catalogo o dal Builder. Il timeframe automatico usa il trigger prescritto dalla strategia oppure M5 per la baseline; per gli strumenti con trigger libero si può scegliere un timeframe. Le condizioni di uscita personalizzate e le invalidazioni del catalogo vengono valutate su barre confermate quando la posizione broker è stata collegata. La protezione principale rimane SL/TP lato broker. La chiusura parziale e le modifiche a SL/TP sono comandi manuali esplicitamente confermati.
- Gli ingressi usano esclusivamente il WebSocket demo ufficiale, ordini `MARKET_RANGE` con `IMMEDIATE_OR_CANCEL`, prezzo limite di slippage e SL/TP relativi inclusi nello stesso messaggio. Il backend verifica la protezione effettiva nella posizione restituita. Se la posizione è osservata ma la protezione non è verificabile, segnala «Protezione non confermata», sospende nuovi ingressi e permette di verificare o chiudere dalla piattaforma.
- Il volume è calcolato in centesimi di unità con minimi e incrementi del broker. L’ingresso richiede distanze di stop e target in punti, quotazioni sotto i 15 secondi, un conto EUR con modalità hedged e condizioni di margine e costo verificabili. Il calcolo supporta le tariffe per lotto denominate in USD o nella valuta quotata. Tariffe non interpretate, quota effettiva o campi essenziali assenti bloccano l’ingresso e sono segnalati. Margine specifico del volume da `ProtoOAExpectedMarginReq`. Gli stop normali non garantiscono il prezzo di esecuzione in caso di gap.
- I limiti dell’assistente sono rischio fino allo 0,5% dell’equity e al massimo 5 EUR per ingresso, 10 EUR aggregati, 8 EUR per esposizione considerata correlata, perdita giornaliera 15 EUR UTC, drawdown osservato 5%, tre perdite consecutive, cinque ingressi giornalieri e due posizioni. Il motore assume prudenzialmente correlazione piena in assenza di una matrice verificata. L’allocazione può usare al massimo metà dell’equity come limite per il margine del nuovo ordine, con l’ulteriore vincolo del margine libero.
- Upstash conserva i comandi e il consenso attivo per conto. Ogni comando è prenotato con un lease atomico prima del WebSocket. Un duplicato restituisce il risultato del comando originale. Un timeout conserva lo stato ambiguo, blocca nuovi ingressi e attende la riconciliazione. Un ingresso è riconciliato tramite il `clientOrderId`, l’esecuzione e le protezioni della posizione. Per una chiusura o modifica senza evento correlato si mostra soltanto lo stato verificato presso il broker. L’assenza di prove non provoca un reinvio. Le riconciliazioni ancora ambigue richiedono il controllo manuale del conto.
- Ferma scrive un arresto in Upstash utilizzabile durante l’elaborazione del gateway. Il controllo viene riletto prima di inoltrare nuovi ordini automatici. Un comando già partito può completarsi. Ferma non liquida le posizioni e non revoca l’autorizzazione OAuth.

Riferimenti ufficiali per OAuth, eventi e prezzi. [Autorizzazione Open API](https://help.ctrader.com/open-api/account-authentication/) · [Messaggi Open API](https://help.ctrader.com/open-api/messages/) · [Definizioni Open API](https://github.com/spotware/openapi-proto-messages)

## Messa in servizio su Render

La build candidata è predisposta per il gateway esistente. Comandi, piano, URL HTTPS, callback, applicazione cTrader, credenziali e vault restano quelli già configurati. Il candidato non è stato pubblicato. L’abilitazione richiede la tua approvazione.

1. Prima della distribuzione annota il commit attivo su Render. Distribuisci il candidato con `CTRADER_EXECUTION_ENABLED=false`. Verifica `/healthz`, il ripristino del conto in sola lettura e l’avvio della 4.0.4. La versione disattivata rifiuta i comandi demo.
2. Quando approvato, configura `CTRADER_EXECUTION_ACCOUNT` con l’ID Open API del solo conto Pepperstone demo già presente in `CTRADER_DEMO_ACCOUNTS`, quindi imposta `CTRADER_EXECUTION_ENABLED=true`. Il gateway richiede HTTPS, vault esistente e allowlist valida.
3. Dalla Home tocca **Autorizza trading demo**. Il flusso riusa il callback esistente e chiede `scope=trading`. Nella pagina ufficiale seleziona esclusivamente il conto demo. Se cTrader restituisce più conti, il gateway usa solo la voce con l’ID configurato e richiede `SCOPE_TRADE`, l’identificazione Pepperstone e una risposta di autenticazione con lo stesso ID dal WebSocket demo. Una voce configurata dichiarata live viene respinta. Il token del provider resta cifrato lato server e viene salvato nella sessione esistente solo dopo la verifica. Il trasporto rifiuta qualsiasi comando destinato a un ID diverso. Al ritorno le modalità di invio richiedono un avvio esplicito.
4. Per il primo ordine effettivo serve un’autorizzazione separata. Il test iniziale va eseguito in **Demo con conferma** su un solo mercato, dopo aver verificato saldo, valuta, quote, minimi e margine. Sul primo segnale valido approva il singolo ordine dopo aver controllato direzione e SL/TP. Verifica nella app cTrader demo ID posizione, volume e protezioni. Poi conferma la chiusura e confronta esecuzione, costi e saldo con la riconciliazione. L’assenza di un segnale idoneo rinvia il test.

### Arresto e rollback

Usa **Ferma** e controlla posizioni e ordini direttamente in cTrader. In Render imposta `CTRADER_EXECUTION_ENABLED=false` per disabilitare il trasporto senza cambiare segreti, callback o vault. Per ripristinare il codice precedente, ridistribuisci il commit annotato. Se il token è già stato aggiornato a `SCOPE_TRADE`, la versione precedente in sola lettura richiede la riconnessione OAuth con scope account. Un rollback applicativo non liquida né annulla automaticamente ordini broker.

### Collaudo indipendente dalle strategie

La pagina `/demo-collaudo` legge il conto demo autorizzato nel browser corrente. Richiede il consenso manuale e prepara un preventivo del volume minimo con quotazioni, budget, margine e protezioni. Il preventivo scade dopo un minuto. La preparazione non contatta il canale ordini e non crea una posizione. L’eventuale invio richiede un’autorizzazione separata e il comando del preventivo esatto, con una nuova validazione in tempo reale. L’identificativo `collaudo-` distingue la prova nel registro del gateway e nel riferimento del broker. Dopo l’apertura confrontare ID posizione, volume, SL e TP in cTrader. Dopo la chiusura confrontare prezzi, P&L lordo, swap, commissioni di apertura e chiusura ed eventuale costo di conversione nello storico Pepperstone, usando lo stesso ID posizione.

## Notifiche Android

Il test usa un canale dedicato ad alta importanza e il bridge restituisce il risultato di consegna. Dalla schermata Notifiche puoi aprire direttamente la pagina delle autorizzazioni Android. Audio, banner e visualizzazione dipendono anche dalle impostazioni di sistema e da Non disturbare. Gli avvisi broker usano esecuzioni riconciliate. Stop e target vengono distinti quando il broker restituisce un ordine di chiusura attribuibile con certezza a uno dei due livelli, altrimenti viene indicata una chiusura broker generica.

Render Free può sospendere il gateway e Android può sospendere la WebView. Le decisioni automatiche e le notifiche locali sono verificate a software attivo. Gli ordini protettivi già confermati sono gestiti da Pepperstone; nessun processo locale o del gateway può garantire monitoraggio o notifiche a schermo spento.

## Evidenze e limiti

I test HTTP usano il vero gateway contro un WebSocket e un Upstash di prova. Coprono OAuth, rifiuto di conto live o grant esteso, prezzi obsoleti, consenso, BUY, SELL, protezioni, parziale, chiusura, kill switch, caduta della connessione e riconciliazione senza reinvio. Le pretese di esecuzione si riferiscono al protocollo di prova. La disponibilità dei campi, l’accettazione dell’ordine e il saldo del conto Pepperstone richiedono il collaudo effettivo autorizzato. La consegna della notifica sul telefono resta da verificare fisicamente.

### Verifiche di regressione del candidato

- Suite Node 22 con i 313 test precedenti e 7 prove aggiuntive, compresi i sottocasi di integrazione.
- Chromium a 320, 360, 375, 390, 412, 430 e 480 px, più il layout orizzontale a 844×390 e testo al 135%. Verificati avvio e arresto in Solo segnali, schermata di consenso automatico e annullamento della conferma.
- Migrazione PWA 4.0.3 → 4.0.4 nello stesso profilo Chromium. Conservati fonte, conto di prova, posizione paper, impostazioni, storico e cache M5/H4.
- Le 24 configurazioni confrontate sull’archivio OHLC Pepperstone hanno mantenuto lo stesso hash dei risultati quantitativi delle versioni precedenti. Questo verifica la regressione delle strategie esistenti, mentre il trasporto ordini è stato provato separatamente con un gateway e un WebSocket di prova.
- APK compilato e verificato con lo stesso certificato della 4.0.3. Per il collaudo fisico usa **Aggiorna** sul dispositivo con la versione precedente installata.
