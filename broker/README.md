# Trading Brain V3.11 · Connessione cTrader demo

Il frontend statico continua a funzionare con Twelve Data su GitHub Pages. Per usare cTrader, il gateway Node serve la stessa applicazione e l'API sullo stesso origin. L'istanza è privata e monoutente. Un computer o server già disponibile con Node.js 22+ è sufficiente. Per l'accesso remoto usa HTTPS e una rete privata o un proxy con accesso riservato. Il gateway tiene aperto un WebSocket verso il server demo sulla porta 5036.

## Configurazione

1. Registra un'app nel portale cTrader Open API e attendi l'approvazione. Registra il redirect HTTPS esatto `<origine>/api/broker/callback`.
2. Imposta queste variabili nel processo server tramite il sistema locale di gestione dei segreti. Evita di riportare le credenziali in config pubbliche, log e terminali condivisi.
3. Avvia `npm run broker:start`, apri l'origine configurata e usa **Connessione broker → Connetti cTrader**. Nel consenso seleziona i conti demo e, al rientro, seleziona il conto e la fonte **cTrader demo**. La scelta del conto resta nella sessione server e il cambio fonte richiede un'azione esplicita.

| Variabile | Valore |
| --- | --- |
| `CTRADER_APP_ORIGIN` | Origine HTTPS dell'istanza. HTTP è ammesso per localhost o 127.0.0.1 durante lo sviluppo |
| `CTRADER_CLIENT_ID` | ID dell'app approvata |
| `CTRADER_CLIENT_SECRET` | Segreto dell'app, solo sul server |
| `CTRADER_DEMO_ACCOUNTS` | Lista di ID Open API demo ammessi, separati da virgola |
| `CTRADER_SYMBOLS` | Oggetto JSON facoltativo per associare un simbolo Trading Brain al nome esatto nel catalogo broker |
| `BIND` e `PORT` | Interfaccia e porta di ascolto. Predefiniti `127.0.0.1` e `8780` |

L'app richiede lo scope `accounts`, verifica il permesso di sola lettura comunicato dall'API e usa solo l'endpoint demo. Il browser riceve un cookie di sessione opaco, HttpOnly e Secure sotto HTTPS. Il gateway conserva i token in memoria e scade la sessione dopo 30 minuti di inattività. Una disconnessione o un riavvio richiede un nuovo login. Le richieste POST controllano l'origine. Disabilita i log delle query della callback sul proxy, dato che includono il codice OAuth monouso. Limita l'accesso al gateway anche a livello di rete. Il frontend e i file statici non contengono token cTrader.

Il callback richiede la restituzione del parametro OAuth `state` e un cookie di correlazione monouso. La guida cTrader illustra un callback con `code` e la restituzione di `state` deve essere verificata sull'app approvata. Il gateway nega il collegamento se la verifica fallisce. Il gateway ammette solo messaggi applicativi necessari alla lettura. Non espone API di invio, modifica o chiusura ordini.

## Render Free · prova del gateway

Scegli un **Web Service** con runtime **Node**, piano **Free** e ramo `feature/trading-brain-v3-core`. Lascia **Root Directory** vuoto, imposta **Build Command** a `node --check broker/start.js && node --check broker/server.js`, **Start Command** a `npm run broker:start` e **Health Check Path** a `/healthz`. Il gateway non ha dipendenze npm da installare.

Imposta `NODE_VERSION=22`, `BIND=0.0.0.0` e, finché l’app cTrader attende approvazione, `CTRADER_ENABLED=false`. Il gateway ascolta sulla `PORT` fornita da Render. Con OAuth disattivato, la pagina e `/healthz` funzionano anche senza `RENDER_EXTERNAL_URL`, `CTRADER_APP_ORIGIN` o credenziali. Quando attivi OAuth, l’origine proviene da `RENDER_EXTERNAL_URL` oppure da `CTRADER_APP_ORIGIN` se imposti un dominio personalizzato.

Dopo l’approvazione, registra nel portale cTrader l’URL HTTPS effettivo del servizio seguito da `/api/broker/callback`. Inserisci `CTRADER_CLIENT_ID`, `CTRADER_CLIENT_SECRET` e `CTRADER_DEMO_ACCOUNTS` nelle variabili del servizio, quindi imposta `CTRADER_ENABLED=true`. Usa gli ID conto Open API demo. Il browser accede al frontend sullo stesso indirizzo HTTPS del gateway. Il controllo `/healthz` verifica il processo HTTP. La connessione in uscita a Spotware sulla porta 5036 va verificata in una sessione demo.

Render Free sospende un servizio dopo 15 minuti senza traffico in ingresso. La sessione cTrader risiede in memoria. Sospensione o riavvio comportano un nuovo accesso. L’indirizzo Render è pubblico. Le letture broker richiedono il cookie di sessione e l’autorizzazione del conto demo.

[Riferimento Web Service](https://render.com/docs/web-services) · [Health check](https://render.com/docs/health-checks) · [Limiti del piano Free](https://render.com/docs/free)

## Dati e simulazione

- XAU/USD, USA500, US100, US30 e GER40 vengono risolti sul catalogo del conto demo. I nomi ambigui o mancanti richiedono un mapping esplicito. I CFD sono indicati distintamente dagli ETF disponibili tramite Twelve Data.
- Le candele native M1, M5, M15, H1, H4 e D1 usano timestamp UTC e il calendario pubblicato dal broker, comprese le festività presenti nel catalogo. M1 alimenta Opening Pulse osservativo. I cinque timeframe standard restano disponibili per grafico e strategie secondo i ruoli esistenti. L'app evita l'aggregazione locale di barre cTrader finché la corrispondenza delle convenzioni non sarà verificata con serie reali. Con serie incompatibili o mancanti i segnali sono bloccati.
- Il gateway riceve bid e ask tramite sottoscrizioni WebSocket. La pagina visibile aggiorna le quotazioni indicativamente ogni 1,2 secondi. Il valore di latenza stima il ritardo tra timestamp del broker e ricezione gateway. Dipende dalla sincronizzazione degli orologi. L'heartbeat, la riconnessione con ritardo progressivo e la coda mantengono le richieste entro 20 al secondo in totale e distanziano quelle storiche di 250 ms. La piattaforma indica limiti di 50 richieste al secondo non storiche e 5 storiche per connessione.
- Nel pannello broker il saldo proviene dal conto. L'equity è stimata da saldo e P&L netto non realizzato quando entrambi sono disponibili. Le quotazioni e lo spread sono osservati. Il tick visualizzato è dedotto dal numero di cifre del simbolo. Il margine BUY/SELL restituito dal broker è una stima per il lotto minimo. Tariffe, quote valutarie storiche, costi e leva a scaglioni hanno unità e disponibilità diverse. In paper trading e Strategy Lab puoi importare contratto, lotti, precisione, leva del conto quando applicabile e uno spread osservato di recente. Cambio verso EUR, costi e impostazioni delle simulazioni restano espliciti. Lo spread importato rappresenta un'ipotesi fissa del test.
- I registri paper e la cache storica cTrader sono separati per conto demo da Twelve Data. Lo storico V2 e il database Twelve Data restano su GitHub Pages con le impostazioni esistenti. Il browser isola i dati anche per origine. Un CSV cTrader richiede il calendario dello strumento disponibile dal conto per la reimportazione. L'export non include le credenziali.
- I test locali usano risposte cTrader controllate. La verifica con un conto demo deve confermare consenso, connessione WebSocket, profondità storica, convenzione di chiusura H4/D1, calendari, latenza e specifiche di ciascun simbolo.

[Riferimento OAuth cTrader](https://help.ctrader.com/open-api/account-authentication/) · [Protocollo JSON](https://help.ctrader.com/open-api/protocol-buffers-json/) · [Documentazione Open API](https://help.ctrader.com/open-api/) · [Messaggi Open API Spotware](https://github.com/spotware/openapi-proto-messages)

## Diagnostica dello storico in V3.11.1

La selezione cTrader demo e il timeframe vengono conservati su questo dispositivo. Se il gateway perde la sessione, il grafico mantiene le ultime candele salvate per quel conto, quando disponibili. Il passaggio a Twelve Data richiede una selezione esplicita. Un nuovo avvio del gateway può richiedere di riconnettere il conto demo, perché la sessione OAuth è in memoria.

In **Diagnostica** si distinguono assenza di storico, scadenza della richiesta, errori HTTP del gateway, rifiuto Open API e validazione delle candele. I prezzi Bid e Ask mostrati sopra il grafico hanno un timestamp proprio. Le candele arrivano dallo storico cTrader e sono confermate solo dopo la chiusura del rispettivo intervallo e il margine di conferma. Se il calendario del broker è assente o una barra non ricade nella seduta, i prezzi OHLC validi restano consultabili sul grafico e le barre incompatibili sono escluse dal motore.

## Calendario cTrader in V3.11.2

Il gateway ottiene gli orari settimanali, il fuso e le festività da `ProtoOASymbolByIdRes` per il conto demo attivo. Pubblica il calendario normalizzato e lo stato della sua acquisizione in **Connessione broker** e **Diagnostica**. Gestisce fusi IANA e gli equivalenti Windows supportati, applicando le transizioni DST e le chiusure comunicate dal broker. Un errore sui dettagli simbolo lascia disponibili grafico e quotazioni. Il gateway ritenta la lettura; in assenza di un calendario interpretabile, le barre restano consultabili e il motore sospende l'uso operativo.

Strategy Lab e Replay calcolano lo storico di riscaldamento tenendo conto delle aperture effettive. La cache OHLC cTrader distingue le versioni del calendario e il CSV preserva sia il bucket canonico sia il timestamp del primo tick. Per test storici datati, la copertura di festività e orari dipende dalle informazioni che il broker rende disponibili al momento della lettura.

## Sincronizzazione multi-timeframe in V3.11.3

Il pannello identifica le serie native cTrader e il traffico storico effettivo del gateway. M1 è una serie ausiliaria per la diagnostica e Opening Pulse. I cinque timeframe decisionali mantengono i ruoli esistenti. Il gateway espone richieste storiche inviate, coda e pausa Open API; lo scheduler sospende le letture storiche fino alla scadenza del blocco. Le richieste cTrader sono separate dal budget Twelve Data.

Per H1, H4 e D1 il primo tick nativo non viene forzato su una griglia UTC. Una candela nativa successiva può documentare una chiusura anticipata. In assenza di questa evidenza, si attende almeno l'intervallo nominale, con una stima conservativa al cambio di ora legale e il normale margine di conferma. La freschezza usa la prossima chiusura prevista rispetto al calendario del broker. La stima cambia quando arriva una nuova barra e non crea una candela.

L'aggiornamento ricostruisce le cache di analisi H1/H4/D1 dal broker e conserva il registro del conto demo. Strategy Lab mantiene distinti provider, conto e calendario. Il CSV riporta l'eventuale timestamp nativo che documenta una chiusura anticipata.

## Connessione persistente · V3.13.1

Render Free usa un filesystem effimero. Un database PostgreSQL gratuito di Render scade dopo 30 giorni e il piano gratuito Key Value di Render non conserva i dati ai riavvii. Il gateway supporta **Upstash Redis Free** via HTTPS REST. Configura un database di proprietà del tuo account sul piano Free. Il database provvisorio senza account di Upstash scade dopo 72 ore. Al momento della verifica il piano Free indica 250 MB e 500.000 comandi al mese. [Render Free](https://render.com/docs/free) · [Prezzi Upstash](https://upstash.com/pricing/redis) · [REST API](https://upstash.com/docs/redis/features/restapi)

Nel servizio web esistente, apri **Environment** su Render e aggiungi insieme le tre variabili segrete:

| Variabile | Valore |
| --- | --- |
| `CTRADER_VAULT_URL` | URL HTTPS REST del database Upstash, con dominio `.upstash.io` |
| `CTRADER_VAULT_TOKEN` | Token REST con permesso di scrittura del database |
| `CTRADER_VAULT_KEY` | Chiave casuale alfanumerica di 32 caratteri generata da Render, oppure chiave da 32 byte in Base64URL senza padding (43 caratteri) |

Da smartphone puoi usare direttamente il generatore di segreti di Render. HKDF-SHA-256 deriva le chiavi di cifratura e firma da entrambi i formati. Se hai già attivato la persistenza con una chiave Base64URL, mantieni quel valore per continuare a leggere i record esistenti. Per generare una chiave Base64URL localmente, usa `node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64url'))"`. Conserva la stessa chiave in tutti i riavvii e aggiornamenti del servizio. Inserisci i valori solo nei secret di Render. La configurazione OAuth esistente, il callback e la lista dei conti demo restano gli stessi.

Con tutte e tre le variabili assenti continua a funzionare la connessione temporanea precedente. L'interfaccia indica quale modalità è attiva. Dopo l'attivazione, collega cTrader una volta. La V3.13 precedente custodiva i token in RAM e il nuovo processo non può trasferirli. Seleziona un conto se ce n'è più di uno. La scelta successiva si ripristina automaticamente dallo stesso browser. Un browser senza il cookie di sessione richiede un nuovo collegamento.

Upstash riceve solo un record cifrato con AES-256-GCM. Il browser riceve un identificatore opaco firmato nel cookie HttpOnly, SameSite=Lax e Secure in produzione. Le chiavi di firma e cifratura sono derivate separatamente. La scadenza dell'archivio e del cookie viene estesa durante l'uso. Lo storage del browser conserva la selezione della fonte e le impostazioni del grafico. La disconnessione volontaria elimina il record lato server.

Il refresh usa il token più recente verificato nell'archivio. Una lease Redis e un aggiornamento atomico proteggono la rotazione tra istanze. Se una risposta di salvataggio va persa, il gateway verifica lo stato remoto e riprova la stessa scrittura. Un'interruzione dell'archivio genera un errore temporaneo, mentre un refresh esplicitamente revocato invalida la sessione. Se il processo muore dopo la rotazione da parte di cTrader e prima di qualsiasi salvataggio, il nuovo token non è recuperabile dal gateway. In questo caso, o se il cookie o la chiave sono persi, serve una nuova autorizzazione.

Il pulsante **Aggiorna applicazione** verifica e attiva il nuovo service worker senza cancellare IndexedDB, le preferenze o il cookie. Render Free può sospendere il processo inattivo. Il ripristino parte alla prima visita, attendendo l'avvio del servizio. La persistenza conserva la connessione autorizzata, mentre il processo sospeso non riceve quotazioni.

## Storico cTrader · V3.13.2

In V3.13.1 il cambio D1 era acquisito con una sola richiesta. Un risultato con `hasMore=true` finiva nello stesso messaggio usato per calendario mancante e righe respinte. La V3.13.2 segue il cursore verso le pagine precedenti, verifica la coerenza della coppia e unisce le barre prima di calcolare le chiusure. I prezzi FX entrano nel backtest soltanto dopo chiusura e margine di conferma. Se il cambio disponibile non copre il periodo, una stima fissa richiede una scelta esplicita.

Lo storico dello strumento controlla le barre effettive anche nelle zone già esaminate in cache. Il calendario esclude le chiusure previste. I buchi in sessione vengono richiesti separatamente e quelli che il provider non copre restano visibili nel risultato. L'avanzamento mostra cambio D1, pagine, recuperi e candele acquisite prima del periodo per il warm-up. La diagnostica riporta timeframe, intervallo UTC e motivo quando una richiesta fallisce.

Per eseguire un preset di Strategy Lab, selezionalo, conferma le ipotesi di simulazione accanto al pulsante e premi **Calcola backtest**. Fonte e conferma rimangono selezionate durante i test successivi nella stessa vista.
