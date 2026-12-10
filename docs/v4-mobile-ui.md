# Trading Brain · candidato mobile 4.0.1

Il lavoro parte dal commit `c5fb959` sul ramo locale `feature/v4-development`. Prima del redesign la barra superiore scorreva orizzontalmente e il grafico condivideva spazio con pannelli operativi, analisi e configurazione. Il redesign separa le destinazioni principali dagli approfondimenti e concentra il grafico sul prezzo e sui controlli immediati.

## Navigazione e interfaccia

| Destinazione | Contenuto |
|---|---|
| Home | Equity e P&L paper effettivi, connessione, posizioni, setup, calendario e accessi rapidi |
| Mercati | Scanner, watchlist, priorità e collegamento all’intermarket |
| Grafico | Strumento, timeframe, prezzo, fonte, segnale e selettore strategia. Disegni e analisi hanno accessi dedicati |
| Segnali | Trade Monitor, setup, registro e diagnostica decisionale |
| Altro | Intelligenza, Strategie e ricerca, Operatività e Sistema con schermate dedicate |

La barra inferiore contiene cinque pulsanti fissi. Si può raggiungere Strategy Lab o Capitale direttamente da Home. Replay è in Altro → Strategie e ricerca. La diagnostica è raggiungibile da Sistema o toccando lo stato del feed sul grafico. Le azioni base del grafico sono disponibili accanto alle candele e il dettaglio resta espandibile. Lo schermo intero rimuove la navigazione e mantiene il comando di uscita. Android inoltra Indietro al dialogo, al selettore, allo schermo intero o alla cronologia delle schermate, secondo lo stato corrente.

Strategy Lab mette in evidenza il preset Globale e mantiene gli altri cinque preset e l’avvio a un clic. La configurazione manuale e le opzioni avanzate sono espandibili. I risultati restano una tabella sui display ampi e diventano righe compatte con etichette sui display stretti. Connessione distingue il provider, il conto salvato, lo stato della sessione e l’eventuale errore. Quotazioni, specifiche e diagnostica completa sono apribili separatamente. La schermata mostra la chiave Twelve Data quando il provider selezionato la richiede.

Palette scura predefinita e tema persistente, colori semantici, gerarchia di superfici, target minimi di 44 CSS px per le azioni principali, focus visibile e form con controlli contenuti nella larghezza. Nei test è emersa anche una collisione nel DOM tra il pulsante che pianifica la chiusura paper e quello che chiude il dialogo capitale. I due pulsanti ora hanno identificativi distinti. Le regole decisionali, i calcoli finanziari e i protocolli del broker restano nei moduli esistenti.

## Evidenze

- **Regressioni Node 22.** 300 test, inclusi i 296 precedenti. Quattro verifiche nuove coprono destinazioni e stato della navigazione, identificativi e pannelli, comandi del grafico e presentazione dello stato broker.
- **Chromium.** 23 schermate e cinque destinazioni visibili a 320, 360, 375, 390, 412, 430 e 480 px, più 844 × 390 in orizzontale. Prova al 135% a 320, 390 e 844 px. Sono stati misurati sia l’elemento radice sia lo scorrimento delle schermate. Prove aggiuntive per Indietro, selettore strumenti, disegni, zoom, schermo intero e dialog. I PNG del grafico mostrano dati sintetici della fixture.
- **Preset e ZIP.** Gateway cTrader di prova, acquisizione fixture, worker e firma iniziale ZIP verificati. Globale 24 scenari (44 s), Momentum 82 (112 s), Fusion 7 (23 s), Rischio e margine 9 (11 s), Fuori campione 48 (211 s), Ottimizza strategie 21 (23 s). Sono tempi di collaudo nel workspace e dipendono da dataset e dispositivo.
- **Aggiornamento web.** Passaggio effettivo in Chromium dalla shell locale V4.0.0 a V4.0.1 via service worker. Verificati chiave Twelve Data, conto e fonte cTrader di prova, profilo, soglia, posizione, registro, segnale e cache M5/H4.
- **Android.** APK compilato con SDK 35. Il pacchetto `it.tradingbrain.app` passa da versionCode 40000 a 40001. Il certificato debug coincide con quello della build 4.0.0, quindi Android consente l’aggiornamento della stessa installazione firmata. Nel workspace non sono disponibili emulatore o telefono collegato. Installazione sopra la vecchia APK, gesto Indietro, tastiera, scala Android effettiva e ripristino del conto Pepperstone reale restano da verificare sul telefono.
- **Produzione.** Render continua a servire la V3.14. Il gateway e gli archivi esistenti conservano la propria configurazione. La funzione macro dell’APK mantiene il limite della RC finché il backend V4 non è pubblicato.

## Riproduzione

Per il collaudo visuale in Chromium con Node 22 o successivo eseguire `LAYOUT_ONLY=1 node scripts/verify-mobile-ui.mjs`. Per eseguire solo la catena dei sei preset usare `PRESETS_ONLY=1 node scripts/verify-mobile-ui.mjs`. I PNG vengono salvati in `artifacts/android-ui/`. Il collaudo usa un gateway locale e una sessione demo sintetica.

Per la build usare `android/build.sh`, JDK 21, SDK 35, Build Tools 35.0.0 e la chiave debug privata del candidato precedente. Installare il nuovo APK sopra quello esistente con l’installer Android o con `adb install -r` se disponibile. La prova fisica deve verificare conservazione dei dati e della sessione nella stessa installazione.
