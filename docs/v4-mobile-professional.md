# Trading Brain 4.0.2 RC

Candidato locale sul ramo `feature/v4-development` a partire da `0c343a8`. Il checkpoint di implementazione è `c98b61e`. La build è destinata al collaudo Android. La produzione resta sul ramo e sulla versione già in uso.

## Flusso mobile

- Header compatto con stato connessione, notifiche e drawer destro. La WebView applica gli inset di sistema una sola volta. La barra inferiore propone Home, Grafico, Scanner, Segnali e Strategie. Le preferenze permettono da uno a cinque accessi. Gli sottomenu aprono schermate e controlli esistenti.
- La Dashboard rende visibili fonte, saldo ed equity disponibili e distingue il portafoglio demo dal conto paper. Usa i prezzi Bid/Ask ricevuti e mini grafici da candele effettive disponibili nella watchlist. Gli eventi provengono dal Macro Center esistente.
- Nel grafico sono disponibili ricerca per nome, simbolo e alias, categorie, preferiti, recenti, pulsanti dei timeframe e nome della strategia. M1 cTrader è un grafico osservativo e lascia intatto il trigger operativo. Il prezzo medio Bid/Ask viene etichettato e diventa «Ultima candela» in assenza di una quotazione fresca.
- Il catalogo mantiene la selezione manuale, il selettore di regime sperimentale e le raccomandazioni tecniche dei setup effettivamente osservati dal motore. I profili Sessione e Swing sono indicazioni analitiche. La V4.0.2 conserva i profili esecutivi precedenti.
- Il Signal Center conserva la scheda del segnale e mostra i prezzi, i livelli, il rischio paper, i costi e le motivazioni se disponibili. Per indicare un ingresso valutabile richiede un feed confermato, Bid/Ask coerenti e aggiornati entro 15 secondi, livelli protettivi coerenti e una finestra temporale valida. Per la scheda mobile vale al massimo la finestra causale di cinque minuti, o una scadenza strategica più breve. I prezzi di entrata restano riferimenti. Lo stato di una posizione paper è associato mediante ID. I valori che precedono lo snapshot di versione possono essere assenti.
- Il comando Android apre l’app cTrader installata tramite il launcher ufficiale. Le varianti identificate sono cTrader e Pepperstone cTrader. La copia individuale dei parametri è subordinata a una seconda verifica di freschezza e stato. La scheda è copiabile anche per consultazione storica e riporta il suo stato. [cTrader Mobile](https://help.ctrader.com/ctrader-mobile/) · [Pepperstone cTrader](https://www.pepperstone.com/en/platforms/ctrader/)
- Il monitoraggio usa la pianificazione live esistente. Ferma sospende la rotazione della watchlist e i nuovi ingressi. Restano pianificate le uscite paper e gli aggiornamenti del grafico selezionato. Il centro notifiche offre preferenze e invio di prova. Android conserva i canali locali e la deduplicazione.
- Lo Strategy Lab mantiene tutti e sei i preset, il worker e lo ZIP. La navigazione temporanea verso una vista operativa lascia continuare il backtest e mantiene la sospensione delle normali richieste live durante l’elaborazione.
- Il calcolatore riusa il dimensionamento avanzato configurato per il paper trading, compresi costi e vincoli di margine e lotto minimo. È una stima relativa alle specifiche configurate. Il margine esposto dal portafoglio demo deriva invece dai dati che il broker restituisce. Il rischio teorico può essere superato da gap o esecuzioni peggiori.

## Moduli interessati

| Area | File |
| --- | --- |
| Interfaccia | `index.html`, `mobile.css`, `src/mobile-shell.js`, `src/mobile-preferences.js`, `src/app.js` |
| Segnali e monitoraggio | `src/live/professional.js`, `src/live/mobile-operational.js`, `src/live/alerts.js`, `src/live/panel.js`, `src/live/scheduler.js` |
| Dati broker | `broker/model.js`, `broker/protocol.js`, `broker/session.js`, `broker/server.js`, `src/broker/client.js`, `src/market.js` |
| Pacchetti e simulazione | `src/simulation/panel.js`, `pwa-assets.js`, `scripts/package-preview.mjs`, `android/build.sh`, `android/AndroidManifest.xml`, `MainActivity.java`, `src/android-platform.js` |
| Verifica | `test/professional-mobile.test.mjs`, `test/mobile-shell.test.mjs`, `test/master-android.test.mjs`, `test/live-v37.test.mjs`, `scripts/verify-mobile-ui.mjs` |

## Verifiche e riproducibilità

- Suite Node 22 con 307 test superati, di cui 300 preesistenti e 7 regressioni su scorciatoie, ricerca, freschezza, scadenza, sospensione e portafoglio demo. Le funzioni del bridge Android sono state esercitate con un canale di messaggi di test.
- Chromium con gateway fixture a 320, 360, 375, 390, 412, 430 e 480 px. Orizzontale a 844×390 e testo al 135% a 320, 390 e 844 px. Controllo dell’overflow, dei menu, del pulsante Indietro, dei touch target, del grafico, dei pannelli, della scheda segnale e dei controlli dei preset.
- Aggiornamento PWA 4.0.1 → 4.0.2 nello stesso profilo Chromium. Conservati fonte cTrader, conto fixture, chiave Twelve Data di test, timeframe, soglia, profilo, posizione, segnale, registro e cache M5/H4.
- Confronto su OHLC Pepperstone XAU/USD allegato con calendario originale. Importate 2.743 barre M5, 942 M15 e 276 H1, comprese le barre di warm-up. Stesso periodo, capitale, costi e segmento comune, 24 scenari. SHA-256 dei risultati serializzati identico tra 4.0.1 e 4.0.2 (`ca5190fa7fa2a32095a5de42999feb2da0735323eb3a6305ee6e046ca5eb275c`). È una prova di regressione delle simulazioni archiviate, con ipotesi di esecuzione. Due esecuzioni singole sul cloud hanno misurato 24,1 e 22,2 secondi, rispettivamente 204.260 e 186.136 KiB di picco RSS. Queste misure non stabiliscono un vantaggio prestazionale e non misurano il consumo di batteria.
- APK debug firmato per Android API 35. Pacchetto `it.tradingbrain.app`, versionName 4.0.2, versionCode 40002. Certificato SHA-256 identico a 4.0.1. Installazione sopra la 4.0.1 prevista se il dispositivo usa lo stesso pacchetto e certificato. La prova fisica di installazione, inclusi inset, tastiera, permessi, notifica e avvio di cTrader, resta da svolgere.

### Strategy Lab con gateway fixture

Tutti i preset hanno completato un avvio automatico dopo un’unica accettazione iniziale delle ipotesi e hanno prodotto uno ZIP utilizzabile. I tempi includono l’acquisizione e il worker del browser di prova.

| Preset | Configurazioni restituite | Richieste OHLC | Pagine FX D1 | Tempo |
| --- | ---: | ---: | ---: | ---: |
| Globale | 24 | 5 | 8 | 56,7 s |
| Momentum | 82 | 0 | 0 | 112,2 s |
| Fusion | 7 | 0 | 0 | 18,3 s |
| Rischio e margine | 9 | 0 | 0 | 38,6 s |
| Fuori campione | 48 | 8 | 7 | 266,5 s |
| Ottimizzazione | 21 | 0 | 0 | 23,9 s |

I conteggi a zero indicano riuso della cache nel flusso di prova. Il test fuori campione resta il più oneroso. Queste durate sono del Chromium cloud e non stimano le prestazioni del telefono o le quote Pepperstone.

Il gateway Render già attivo ha risposto HTTP 200 su `/healthz`. La verifica riguarda la disponibilità HTTP pubblica e non include una nuova autenticazione OAuth o l’accesso al conto.

## Limiti del candidato

Il gateway candidato implementa esclusivamente letture Open API per posizioni, ordini pendenti e chiusure, con controllo del conto demo, coalescenza e cache breve. Le chiusure mostrate coprono fino a sette giorni e 100 esecuzioni, con indicazione esplicita di eventuale troncamento. Le specifiche aggiuntive per Forex e Argento appaiono soltanto per identificativi univocamente riconosciuti nel catalogo broker. La versione di Render già in linea deve essere mantenuta durante il collaudo. Il nuovo Trade Monitor broker e il catalogo esteso richiedono un gateway compatibile prima di poter essere usati con il conto Pepperstone reale. [cTrader Open API messages](https://help.ctrader.com/open-api/messages/)

Le notifiche locali partono con l’app attiva. Monitoraggio Android in background e push remoto continuo non sono implementati. Il portafoglio demo rimane in SCOPE_VIEW. Inferenza ML operativa e invio ordini restano disattivati. Le raccomandazioni tecniche non costituiscono validazione indipendente. La validità del broker reale, il costo esatto di alcune operazioni, il P&L giornaliero aggregato del broker e il margine residuo effettivo comunicato direttamente dal broker richiedono dati ulteriori. Nella scheda segnale, l’intervallo di ingresso viene mostrato solo se registrato dalla strategia. I profili Sessione e Swing sono per ora una guida, e non esistono statistiche validate su ogni mercato.

## Installazione e rollback

Aprire l’APK sul dispositivo Android e scegliere **Aggiorna** con Trading Brain 4.0.1 già installata. Verificare che siano conservati conto e fonte cTrader, watchlist, preferenze, capitale paper e operazioni. Provare il collegamento a cTrader dalla schermata Connessione e il passaggio da una scheda con quotazione fresca. Prima di disinstallare o tentare un downgrade, esportare ciò che serve. Android blocca normalmente l’installazione di un versionCode inferiore sopra uno superiore. Un rollback distribuibile dovrebbe ricompilare il contenuto precedente con la stessa firma e un versionCode superiore.
