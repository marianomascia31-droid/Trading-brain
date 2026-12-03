# Trading Brain V3.1

Analisi tecnica e posizioni virtuali su un frontend statico in italiano. GitHub Pages può servire la radice del ramo con HTTPS, senza build o dipendenze runtime. Per una prova locale usare `python3 -m http.server 8000` e aprire http://localhost:8000. I moduli richiedono un’origine HTTP(S). I test si eseguono con Node.js 20+ e `npm test`.

## Flusso operativo

1. Inserire una chiave Twelve Data tramite **Chiave**, scegliere strumento e timeframe e verificare stato e orari del feed.
2. **ON** abilita nuovi ingressi sul grafico attivo. **OFF** mantiene le posizioni già aperte e il monitoraggio delle uscite sul timeframe d’origine. Un ingresso ancora in attesa di conferma viene annullato esplicitamente e resta consultabile.
3. Il badge espande i contributi e mostra lo **score tecnico** della baseline, espresso in punti su 100. Lo score non è una probabilità. La soglia 70/80/90 vale per decisioni successive alla sua modifica e non cambia gli eventi già pubblicati.
4. **Registro** mostra motivi, prezzi di riferimento, fill teorici e chiusure. Un cambio di strumento o timeframe cambia la vista. Le posizioni aperte e il cooldown appartengono allo strumento e seguono il timeframe d’origine.

SPY e QQQ sono ETF USA che replicano rispettivamente S&P 500 e Nasdaq-100. I feed configurati sono questi ETF, EUR/USD spot e XAU/USD spot. CFD e indici cash non sono collegati.

## Dati e finalizzazione

- Twelve Data `time_series` è richiesto in UTC e, per gli ETF, senza sessione estesa. L’adattatore verifica identità della serie, date e OHLC, rimuove duplicati identici e rifiuta quelli discordanti. L’ultima barra entra nel motore quando il suo intervallo di mercato è terminato da almeno 60 secondi **al momento della richiesta**. La finalizzazione è dedotta dal calendario e dall’orologio del client. L’API usata non viene trattata come una fonte di flag di finalità.
- L’app prova un aggiornamento ogni tre minuti e alla ripresa o al ritorno della rete. C’è una richiesta in corso per serie. La finestra di recupero cresce in base alla sospensione e può usare fino a quattro pagine consecutive, nei limiti del piano. Le lacune irrisolte, lo storico insufficiente e i dati obsoleti sospendono gli ingressi. I segmenti precedenti a un buco possono ancora confermare uscite di protezione, se sono consecutivi e validi. Il bootstrap crea lo storico senza aprire posizioni. Le barre ancora aperte sono mostrate come provvisorie.
- Sono modellate la sessione ordinaria USA con festività ricorrenti e chiusure anticipate comuni, la sessione FX con confine alle 17 di New York e la pausa giornaliera del metallo spot. Le festività speciali o le convenzioni di aggregazione diverse del provider richiedono verifica e possono bloccare le serie. Il limite di recupero evita richieste illimitate. In caso di lacuna irrisolta l’app conserva la posizione e l’ultimo cursore e segnala la sospensione. Un calendario autorevole e il controllo dell’orologio del dispositivo rimangono necessari per uso operativo.
- Le candele confermate già accettate rimangono stabili. Le correzioni rilevate nel segmento di sovrapposizione sospendono gli ingressi di quel batch e non modificano segnali o operazioni. Al rientro, il motore recupera le uscite di protezione dallo storico consecutivo e non crea nuovi BUY/SELL per barre chiuse prima del rientro o del cambio vista. Sul grafico un CLOSE recuperato resta associato alla barra di accadimento, mentre nel registro compare anche l’orario effettivo di pubblicazione.
- Android e altri browser possono sospendere del tutto JavaScript a schermo spento o a scheda chiusa. Il recupero alla riapertura dipende dalla disponibilità e continuità del feed. La pagina non è un monitor attivo a browser chiuso.

## Policy per posizioni virtuali

La strategia conserva pesi, filtri, soglie, distanze ATR e le cinque barre di cooldown della V2. Usa 64 barre minime per avere tutti i 50 campioni ATR precedenti validi e una finestra deterministica di massimo 300 barre. ATR nullo blocca l’ingresso e RSI piatto vale 50 per convenzione.

Un BUY/SELL è pubblicato sulla candela confermata, con close di riferimento. Se resta in attesa, il fill teorico usa l’open della prima candela del timeframe con apertura pari o successiva all’osservazione del segnale, appena quella candela è confermata. SL e TP sono ancorati al fill con l’ATR del segnale. Una protezione può scattare già nella barra del fill. Lo score opposto, rilevato su una chiusura fresca anche con ingressi OFF, prenota un’uscita teorica all’open ammissibile successivo. Lo stop e il target già attivi hanno precedenza quando il prezzo di apertura è oltre i livelli.

| Evento | Fill teorico |
|---|---|
| Apertura oltre lo stop | Prezzo di apertura, inclusa la perdita da gap. |
| Apertura oltre il target | Prezzo del target, senza accredito del miglioramento da gap. |
| Stop e target toccati nella stessa barra, apertura tra i livelli | Stop prioritario. Il percorso intrabar è sconosciuto. |
| Singolo livello toccato | Livello corrispondente. |
| Score opposto con apertura tra i livelli | Apertura ammissibile successiva al rilevamento. |

I fill sono simulati su OHLC e non includono ancora spread, commissioni o slippage aggiuntivo. Per i tocchi senza timestamp esatto, il registro usa la barra e l’orario di osservazione senza inventare un istante del fill.

## Moduli, archivio e sicurezza

- `src/market.js` e `src/feed.js` definiscono calendario, validazione, acquisizione e recupero. Un adattatore futuro può implementare `read({ instrument, frame, limit, now, signal, before })` e fornire barre canoniche ordinate. L’adattatore attuale chiama direttamente Twelve Data.
- `src/indicators.js`, `src/strategy.js`, `src/engine.js` e `src/positions.js` separano formule, strategia, segnali e policy di posizione. `processBatch(state, observation)` è condivisibile con un futuro replay. Il chiamante deve passare soltanto dati osservabili ai timestamp indicati. Un backtester completo non è incluso.
- `src/storage.js` salva configurazione, segnali, operazioni e fino a 5.000 barre confermate per serie in IndexedDB. Segnali e posizioni sono aggiornati insieme in una transazione serializzata anche fra schede della stessa origine. In caso di mancato salvataggio, nessuna nuova decisione viene mostrata come pubblicata. L’archivio è specifico al browser e all’origine, può essere rimosso dal browser o dall’utente e non si sincronizza con altri dispositivi.
- `src/app.js` e `src/chart.js` implementano controlli, registro e grafico. Le annotazioni grafiche sono locali alla sessione della pagina.

La chiave fornita dall’utente è salvata in `localStorage` per l’origine corrente e inviata in HTTPS come parametro richiesto dall’adattatore. Può essere letta da script della stessa origine e risultare visibile negli strumenti di rete del browser. Lasciare vuoto il prompt per rimuoverla. Usare un’origine fidata e una chiave dedicata. L’HTML statico su Pages non fornisce autenticazione applicativa e chiunque possa raggiungere il sito può caricare il frontend. Archivio e chiave restano sul singolo browser. Un futuro backend privato può custodire la chiave e fornire dati autenticati attraverso il contratto dell’adattatore.
