# Trading Brain V3.5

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

## Market Intelligence V3.2

Il pannello **Market Intelligence** è espandibile. Struttura, livelli, BOS e CHoCH si attivano separatamente sul grafico. Le etichette `I` ed `E` indicano scala interna ed esterna. Il pannello descrive il mercato e non interviene nelle decisioni operative della baseline V2.

- **Struttura.** Un pivot richiede un massimo o minimo strettamente superiore o inferiore alle barre su entrambi i lati. I profili Reattiva, Standard e Selettiva usano rispettivamente 1/3, 2/5 e 3/8 barre per lato per le scale interna/esterna. Gli estremi uguali in pivot distinti sono EH/EL. HH+HL indica struttura rialzista, LH+LL ribassista, combinazioni miste laterale. Prima di due pivot per lato la struttura è indeterminata. Una chiusura oltre l’ultimo pivot disponibile produce BOS nella direzione del bias o CHoCH se lo contraddice. Il primo break senza bias è BOS. Ogni pivot può essere rotto una sola volta.
- **Tempi ed eventi.** `pivotAt` è il tempo della barra pivot. `candleAt` e `confirmedAt` identificano la barra e la chiusura che rendono osservabile l’evento. `observedAt` è l’ora in cui l’app lo riceve, anche in caso di recupero. Il grafico posiziona lo swing sulla **barra di conferma**. Il bootstrap storico usa l’ora reale di ricezione del batch. Nella migrazione da IndexedDB V3.1 l’ora di ricezione delle barre preesistenti è sconosciuta e rimane `null`. Eventi già confermati mantengono dati e identificatori. Il modulo conserva fino a 256 swing e 256 rotture per scala e profilo, 256 pattern e 640 barre continue. Una lacuna interrompe i calcoli tra segmenti e lascia intatto l’archivio degli eventi.
- **Livelli.** Il raggruppamento usa un diametro massimo di 0,3 ATR per impostazione predefinita e deduplica i pivot presenti in più scale. Gli estremi di giornata e sessione entrano nei gruppi quando la copertura è completa. Gli estremi delle 20 barre precedenti sono riportati separatamente. La forza è un indice descrittivo basato su contatti distinti, confluenza e anzianità. Le zone sono una fotografia corrente, quindi possono cambiare con ATR, nuovi pivot o nuovi contatti.
- **Momentum e regime.** ADX misura intensità, DMI indica il verso e il rapporto spostamento/percorso misura efficienza. RSI, pendenze EMA20/50 e ROC sono diagnostiche. Un calo di ADX accompagnato da un ROC meno favorevole segnala indebolimento. Il regime distingue trend rialzista/ribassista, laterale e indeterminato. Compressione ed espansione possono prevalere come etichetta, mentre la tendenza resta disponibile separatamente. Il percentile dell’ATR normalizzato usa fino a 100 valori precedenti e almeno 30. Compressione richiede percentile ≤20 e almeno il 15% sotto la mediana. Espansione richiede percentile ≥80 e crescita di almeno il 15% rispetto a cinque barre prima. Le anomalie usano percentile ≥95 e crescita di almeno il 50%, incluso il passaggio da volatilità nulla.
- **Price action.** Impulsi, rifiuti, engulfing e inside bar sono descrizioni OHLC. Breakout e sweep confrontano close e wick con gli estremi delle 20 barre precedenti. Un ritorno dal lato precedente del livello di breakout nella barra seguente è registrato come possibile falso breakout, con proprio ID e riferimento all’evento originario. Le etichette non attribuiscono valore predittivo certo ai pattern.
- **Sessioni.** Le finestre sono 09–18 Tokyo, 08–17 Londra e 08–17 New York in ora locale, ritagliate sul calendario dello strumento. Orari e sovrapposizioni seguono il database IANA del browser. Un range completo richiede copertura senza buchi. Le barre che attraversano i confini sono escluse dagli estremi della finestra, perché OHLC non permette di attribuire i prezzi alle due parti. Su D1 si risolvono gli estremi del giorno di trading, mentre i sottointervalli geografici rimangono non risolti. Restano validi i limiti del calendario V3.1 per chiusure straordinarie e particolarità del provider.

Per un replay creare uno stato per strumento e timeframe con `createMarketIntelligence(instrument, timeframe, options)` da `src/intelligence/context.js`, poi chiamare `updateMarketIntelligence(state, bars, observedAt)` in ordine di disponibilità e leggere `marketContext(state, { asOf, profile })`. Passare solo barre finali e usare l’ora di disponibilità del provider o un ritardo documentato. Uno stato già avanzato rifiuta snapshot retrodatati. Ogni snapshot è serializzabile e riporta versione, serie, qualità, dati e motivazioni. Per confrontare timeframe diversi, mantenere stati distinti e allineare gli snapshot allo stesso orario di osservazione. La V3.3 applica questo contratto alla lettura multi-timeframe. Il backtester completo rimane un’evoluzione successiva.

## Multi-Timeframe Intelligence V3.3

Il pannello **Analisi multi-timeframe** mostra tutte le serie M5, M15, H1, H4 e D1 dello strumento selezionato, anche quando il grafico mostra un solo intervallo. Visualizza scenario, direzione guida, conflitti, condizioni di conferma e invalidazione, struttura, regime, momentum e orari di chiusura e osservazione per ciascuna serie. La cache, il budget, il profilo e le personalizzazioni dei ruoli sono salvati in IndexedDB. Il nuovo motore produce contesto. I segnali della baseline V2 continuano a usare i dati diretti e il flusso della V3.1.

| Ruolo | Intraday | Scalping |
|---|---|---|
| Contesto generale | D1 | — |
| Direzione strutturale | H4 | H1 |
| Contesto operativo | H1 | M15 |
| Setup | M15 | M5 |
| Trigger | M5 | — |

I ruoli sono modificabili nel pannello e devono usare intervalli distinti, dal più ampio al più breve. Direzione strutturale e setup sono obbligatori. La struttura guida determina il verso. Una struttura generale o operativa contraria genera conflitto. Un contromovimento inferiore con difesa superiore intatta può descrivere un pullback. Breakout, CHoCH, momentum, volatilità e vicinanza ai livelli modulano interpretazione, qualità del contesto e qualità del setup. Non si sommano voti tra timeframe correlati e le etichette descrivono condizioni osservate.

### Dati, verifica e quote

- Ogni snapshot usa un unico orario di osservazione. Ogni batch diretto usa solo barre che risultavano già chiuse da almeno 60 secondi all’avvio della richiesta. L’ora effettiva di ricezione resta distinta. Il cursore avanza su una sequenza continua. Serie mancanti, degradate o con meno di 44 candele continue non sostengono uno scenario per i ruoli richiesti.
- Un aggregato locale richiede copertura integrale senza buchi, allineamento al calendario e **tre confronti concordanti** di orari e OHLC con barre dirette distinte per coppia di timeframe. Le barre d’origine sono native. Gli ETF usano ancoraggio alla seduta, D1 usa l’intera seduta e i bucket intraday non ETF usano griglia UTC entro la sessione. Le barre a cavallo di un confine incompatibile restano escluse. Una divergenza azzera la verifica e può degradare il contesto, preservando gli eventi già prodotti. La verifica richiede un riscontro nativo almeno ogni 24 ore. Se una combinazione non è verificabile, si usano le serie dirette disponibili.
- L’app prova il ciclo a intervalli di tre minuti e alla ripresa. Per la parte multi-timeframe richiede solo serie mancanti, degradate, in ritardo o da rivalidare. La richiesta operativa del grafico o di una posizione viene condivisa con il contesto quando coincide. Il budget è comune alle schede della stessa origine e include le pagine di recupero. Il valore iniziale è 6 richieste per minuto e 700 in 24 ore mobili, con 180 riservate al flusso operativo. Questi sono limiti **locali configurabili**. Il piano Twelve Data può avere altri limiti, crediti diversi o simboli e timeframe indisponibili. Il codice gestisce HTTP 429 con pausa condivisa e `Retry-After` quando leggibile, e applica un intervallo crescente agli errori di accesso.
- La cache è locale all’origine e le richieste in corso sono deduplicate nella singola scheda. Un’altra applicazione o dispositivo può consumare la quota della stessa chiave. La riserva riduce la competizione locale e, se si esaurisce anche il tetto operativo, gli aggiornamenti devono attendere. Le convenzioni reali di aggregazione e i permessi del piano vanno verificati con un feed autenticato.

### Contratto per Strategy Engine e backtester

Creare uno stato per strumento con `createMultiData(instrument)` da `src/multi-timeframe/data.js`. Passare batch canonici diretti a `ingestNative(state, frame, { bars, requestedAt, observedAt })` in ordine di disponibilità. Leggere `multiTimeframeContext(state, asOf, { profile, roles })` da `src/multi-timeframe/analysis.js`. Il risultato serializzabile include `version`, `observedAt`, `roles`, `frames`, `scenario`, `confluence`, `conflicts`, `levels`, `dataQuality`, `reasons` e `invalidation`. Per riprodurre uno snapshot precedente occorre ripartire da uno stato anteriore e riprodurre i batch allora disponibili. Le barre migrate dall’archivio operativo diventano osservabili per il nuovo motore al momento della migrazione.

## Anteprima V3.3 e diagnostica

`npm run preview:package -- <radice-staging>` prepara `<radice-staging>/preview/` con il solo frontend: `index.html` e `src/`. I moduli JavaScript usano percorsi relativi e funzionano alla radice del progetto o sotto `/Trading-brain/preview/`. Il pacchetto non include test, dati di prova o credenziali.

Il sito esistente usa GitHub Pages da `main:/`. Per affiancare V3.3 a V2, preparare un ramo di deploy basato su `origin/main`, eseguire il packager indicando la radice della sua copia di lavoro e verificare che il diff aggiunga soltanto `preview/`. Dopo revisione e approvazione, integrare **solo quel commit di pubblicazione** su `main`. Il file V2 `index.html` alla radice e la configurazione Pages possono rimanere invariati. L’indirizzo previsto è `https://marianomascia31-droid.github.io/Trading-brain/preview/`.

La build di anteprima usa un nome distinto per la chiave e un database IndexedDB separato, quindi inserire o rimuovere una chiave nell’anteprima non modifica la chiave o l’archivio della V2. Entrambe le pagine di GitHub Pages appartengono alla stessa origine: i nomi separati evitano sovrascritture, ma non costituiscono un confine di sicurezza tra script della stessa origine.

Per verificare Twelve Data dal telefono, aprire l’anteprima in Chrome Android, toccare **Chiave**, incollare la propria chiave e confermare. Aprire **Diagnostica feed** e scegliere uno strumento consentito dal proprio piano. Verificare che compaiano la risposta del provider, gli intervalli dell’ultima candela ricevuta e confermata e la freschezza dei cinque timeframe. Confrontare i singoli errori se una serie è indisponibile. Il budget mostrato è quello locale e conta anche le richieste fallite. Si può lasciare **OFF**: l’acquisizione e la diagnostica funzionano con gli ingressi sospesi. Per rimuovere la chiave, toccare nuovamente **Chiave** e confermare a campo vuoto.

## Hotfix XAU/USD V3.3.1

La V3.3 rifiutava tutto il batch se una singola candela cadeva fuori dalla seduta New York usata per l’operatività. La scheda pubblica di Twelve Data presenta XAU/USD come strumento aggregato con copertura indicata 24/7 e mostra date del fine settimana nello storico. La V2 disegnava direttamente gli OHLC usando le etichette del provider. L’hotfix mantiene il modello New York come filtro operativo prudenziale, separato dalla ricezione e dal grafico.

- M5, M15, H1 e H4 usano l’apertura in UTC richiesta a Twelve Data oppure rispettano un offset esplicito. Un bucket XAU/USD a cavallo della pausa non viene accorciato per farlo risultare confermato prima.
- D1 usa la data del provider come etichetta. L’opzione `timezone` vale per gli intervalli intraday. Per XAU/USD una data fuori dal calendario supportato o una zona giornaliera dichiarata incompatibile resta consultabile sul grafico.
- Le candele con OHLC validi e orari incompatibili sono etichettate **solo grafico**. Rimangono fuori da conferma, EMA operative, aggregazione e segnali. OHLC incoerenti, timestamp impossibili o futuri e duplicati discordanti vengono esclusi. La validazione blocca i nuovi segnali se l’ultima candela è solo grafico o se il batch contiene record strutturalmente invalidi. I controlli di continuità e freschezza restano attivi.
- La diagnostica distingue HTTP, errori applicativi Twelve Data e validazione locale, contando le righe solo grafico e quelle scartate. Un errore durante il recupero storico conserva i prezzi già ricevuti dall’ultima richiesta.

## Strategy & Decision Engine V3.4

La modalità predefinita **Baseline V2** continua a usare le regole originali sul timeframe selezionato. **Multi-strategia sperimentale** serve per validazione e paper trading. Usa il trigger del profilo multi-timeframe (o il setup se il trigger è disattivato), anche quando il grafico mostra un altro timeframe. Le impostazioni consentono di abilitare singole strategie, cambiare margine ATR, R/R e score minimi e attivare il trailing. Il cambio di modalità conserva le posizioni e le loro regole di uscita. I nuovi setup richiedono una chiusura successiva al cambio di configurazione. Il registro comune continua a gestire una sola posizione virtuale per strumento, anche tra modalità diverse.

| Strategia | Condizioni e trigger principali |
|---|---|
| Trend Following | Trend e struttura guida concordi, difesa strutturale e BOS corrente sul trigger nella stessa direzione. |
| Pullback | Difesa guida intatta, rifiuto recente o contromovimento inferiore, swing di difesa e BOS/CHoCH di ripartenza. |
| Breakout | Close oltre il massimo o minimo delle 20 barre precedenti e rottura compatibile con la struttura guida. |
| Reversal | CHoCH esterno recente sulla guida, tenuta del livello attraversato e BOS/CHoCH inferiore concorde con la nuova direzione. |
| Range Trading | Range strutturale, prezzo vicino a un solo bordo, test del bordo con la wick e rifiuto al close. Target al bordo opposto. |
| Compression Breakout | Barra precedente in compressione, espansione attuale e breakout confermato dallo stesso trigger. |

`src/strategies/registry.js` dichiara regimi, ruoli, condizioni, conferme, stop, target, trigger, invalidazione, regole di score e versione per ciascuna strategia. Il registro riserva le estensioni Uno Due Trend e Starnuto, ancora senza regole. Il decisore restituisce **NO TRADE**, setup in formazione, confermato o invalidato. Con una posizione esistente restituisce stato in attesa di apertura o aperto. Il motore richiede dati confermati per tutti i ruoli configurati e una candela trigger diretta coerente con lo snapshot. In caso di conflitto strutturale oppure conferme in direzioni opposte, restituisce NO TRADE. In caso di conferme nello stesso verso seleziona lo score maggiore e, a parità, una precedenza fissa documentata nel codice. Ogni strategia assegna 70 punti alle condizioni obbligatorie e al trigger e può aggiungere 15 per momentum e 15 per volatilità. I punteggi non si sommano tra strategie o timeframe e una conferma già obbligatoria non viene riutilizzata come bonus di volatilità nella strategia Compression Breakout. Lo score è tecnico e non calibrato come probabilità.

### Rischio e simulazione

- Stop oltre il livello strutturale con margine predefinito pari a 0,25 ATR. Per Trend Following, Pullback, Breakout, Reversal e Compression Breakout il target è il primo livello opposto disponibile oltre il prezzo di riferimento. Se quel livello offre R/R inferiore a 1,5, il setup non apre una posizione. Il target del Range Trading è l’altro bordo.
- Il prezzo di riferimento e lo stop e il target pianificati sono registrati sul segnale. All’apertura teorica ammissibile la posizione viene annullata se il gap attraversa la difesa, il target o lo stop, oppure riduce il rapporto sotto la soglia configurata.
- Stop e target mantengono le regole della V3.1 per gap e ambiguità intrabar. La chiusura oltre il livello strutturale programma un’uscita alla prima apertura ammissibile dopo l’osservazione. Lo stesso vale per due chiusure consecutive del trigger con il medesimo scenario opposto di continuazione o pullback, con contesti pronti. Lo stop e il target già attivi conservano la precedenza nei gap.
- Il trailing è spento per impostazione predefinita. Quando attivo, una chiusura tempestiva può proporre uno stop più protettivo calcolato dall’ATR del segnale. Si applica dalla prima candela con apertura pari o successiva all’osservazione del nuovo stop. Lo stop può muoversi solo a favore della posizione e resta prima del target. Una candela non può far scattare il trailing che ha appena proposto.
- Il modello gestisce posizioni virtuali. Commissioni, spread e slippage restano da modellare nel backtester. Non sono state stimate redditività o probabilità di successo.

### H4, D1 e contratto di replay

Lo storico analitico pronto richiede almeno **44 barre continue**. I pannelli mostrano disponibilità e warm-up. Una serie nativa utilizzabile ha precedenza su una breve coda locale scollegata. Un prefisso nativo arrivato più tardi può ampliare il warm-up se è contiguo, senza ricalcolare gli eventi già prodotti. Se resta un buco, il contesto può ripartire su un nuovo segmento nativo già completo per il warm-up.

Quando serve profondità, il feed può estendere la richiesta fino a 600 barre native H4/D1 o 480 H1. I tentativi di ampliamento per serie sono distanziati di sei ore. Si applicano budget, quote, backoff e policy di recupero esistenti. La valutazione della freschezza tiene conto del calendario e la conferma richiede chiusura e grace. XAU/USD conserva la separazione tra barre operative e «solo grafico». I bucket H4 a cavallo della pausa non vengono accorciati. D1 conserva l’etichetta del provider. In presenza di convenzioni incompatibili o copertura insufficiente Intraday può restare indisponibile.

Per il futuro backtester, riprodurre le osservazioni con `ingestNative()`, calcolare `multiTimeframeContext()` e chiamare `evaluateDecision(snapshot, { at, settings, previous, enabledStrategies })`. Per simulare le posizioni usare `processBatch()` con `entryDecision`, `onDecision` e `contextForExit`, rispettando timestamp di richiesta e ricezione. Il motore richiede che timeframe, close, prezzo di riferimento e orario della decisione coincidano con la candela diretta su cui viene pubblicato un segnale.

## V3.5 · Backtesting e Market Replay

### Diagnostica del live

Nella V3.4 la soglia del toolbar si applicava soltanto alla Baseline. La modalità sperimentale usava un minimo separato (70 se non configurato). In V3.5 il toolbar indica la soglia effettiva del motore selezionato. Il valore sperimentale usa quello della Baseline finché non viene impostato esplicitamente. I valori sperimentali già salvati restano validi. Le condizioni delle sei strategie restano quelle della V3.4. In Scalping i timeframe facoltativi non vengono richiesti prima del trigger, per ridurre la competizione locale con i dati operativi.

Aprire **Decisione live** per controllare timeframe effettivo, soglia, ultimo ciclo, ultima valutazione, prossima chiusura attesa e resoconto per ciascuna strategia. Il prossimo orario è una stima del calendario comprensiva del margine di conferma. Un grafico in movimento può mostrare prezzi provvisori o di un timeframe diverso dal trigger. Posizione aperta, pausa tra operazioni, cache iniziale, candela duplicata o antecedente all’attivazione, lacuna, validazione, warm-up e quote possono produrre cicli senza nuova valutazione. Il motore valuta con ingressi OFF quando il trigger è idoneo. In assenza di condizioni, NO TRADE è un esito valido.

### Dati e controllo del tempo

- Le viste **Mercato live**, **Market Replay** e **Backtesting** hanno stato operativo separato. Durante le due viste storiche il monitoraggio live è sospeso e riprende tornando al mercato live. Dataset e risultati storici restano in memoria, mentre solo le richieste storiche Twelve Data consumano il budget API locale già esistente.
- Il CSV accetta intestazioni `timestamp,open,high,low,close` e separatore virgola o punto e virgola. Si possono aggiungere `symbol,timeframe,available_at`. Timestamp intraday ISO con secondi e offset esplicito, oppure senza offset interpretato come UTC. Per D1 usare la data del provider. I decimali usano il punto. Senza `timeframe` le righe appartengono al timeframe selezionato. Per le strategie sperimentali includere i timeframe richiesti dal profilo, oppure acquisirli da Twelve Data. Una riga OHLC invalida blocca l’importazione, una riga solo grafico è esclusa con avviso.
- L’importazione CSV può specificare `available_at` per simulare la ricezione osservata. In sua assenza, e per Twelve Data storico, si usa chiusura + 60 s. I dati OHLC storici del provider possono includere revisioni e il ritardo reale non è ricostruibile. I dati precedenti al periodo alimentano il warm-up, mentre entrate e replay partono nel periodo selezionato. A parità di orario, i timeframe guida sono assimilati prima del trigger. Le correzioni o candele fuori ordine non possono riscrivere il prefisso già riprodotto.
- L’acquisizione nativa tenta fino a quattro pagine per timeframe. Può fermarsi per quota, piano, copertura, timeout o validazione. Il backtest segnala le serie mancanti e le finestre potenzialmente incomplete. Non genera sorgenti sostitutive. D1 è disponibile come trigger della Baseline. Per un trigger sperimentale H4 la guida è D1. Per trigger più brevi, i ruoli seguono il profilo e vengono riallineati in ordine decrescente al timeframe selezionato.
- Una lacuna programmata dal calendario conserva le regole gap della V3.4. Una lacuna non prevista mentre esiste una posizione sospende la simulazione di quel percorso e congela l’equity all’ultimo valore osservabile. Un nuovo segmento verificato può riseminare l’esecutore quando è piatto, con warm-up e controlli di qualità. Ambiguità stop/target e precedenza restano quelle del motore condiviso.
- Play avanza a una candela al secondo a 1x, con velocità relative 5x, 10x, 50x e 100x. I dati che diventano disponibili nello stesso batch appaiono insieme. Reset ricrea lo stesso stato. Il backtest usa lo stesso percorso di osservazioni e gli stessi motori `processBatch`, `evaluateDecision` e `multiTimeframeContext`, in un Worker separato.

### Esecuzione intrabar simulata, costi e report

Il segnale e il fill teorico seguono la V3.4. La contabilità applica metà spread e slippage avverso su ciascun lato, commissione percentuale e fissa per lato e costo overnight sul nozionale iniziale per passaggio di giorno UTC, inclusi weekend. Il dimensionamento usa frazioni di unità, rischio percentuale sul capitale al fill e perdita teorica allo stop comprensiva delle commissioni e dello spread/slippage modellati, con tetto di nozionale pari al capitale disponibile. Le impostazioni di costo partono da zero, da valorizzare secondo lo strumento. Gap e overnight possono aumentare la perdita effettiva. Se l’istante intrabar di uscita è sconosciuto, il costo temporale usa la chiusura della candela. La curva misura il capitale su chiusure confermate, con posizione valorizzata al netto di una stima dei costi di uscita. Le posizioni aperte a fine periodo restano aperte nel report, senza un CLOSE artificiale.

Il confronto calcola otto percorsi indipendenti, Baseline, ciascuna delle sei strategie e decisore multi-strategia. Statistiche sulle operazioni chiuse e raggruppamenti per strategia, strumento e regime sono separati dal rendimento totale della curva, che può includere una posizione aperta. Campioni sotto 30 operazioni sono marcati insufficienti e un profit factor senza perdite è indicato come non definito. I due export CSV contengono cronologia delle operazioni e riepilogo. Nessuna metrica attribuisce affidabilità o probabilità di successo a una strategia.
