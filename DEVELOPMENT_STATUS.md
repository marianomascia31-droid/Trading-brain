# Trading Brain · stato persistente

Il ramo locale `feature/v4-development` parte dalla V3.14 `2baf9b0`. Render serve ancora la V3.14. GitHub Pages è fuori dal rilascio del candidato.

| Versione | Commit o tag locale | Prove registrate | Limiti e ripresa |
|---|---|---|---|
| V3.15 | `96d1245` · `v3.15-development` | Fonti reali BLS e Treasury, fixture DST, latenza e rendimenti sincroni | Guida e calendario vintage comuni per confronti reali |
| V3.16 | `44015f0` · `v3.16-development` | 656 osservazioni reali già note nei fold, confronto su 2.218 M5 Pepperstone | Brier peggiore del riferimento. Inferenza operativa disattivata |
| V3.17 | `0b04ac0` · `v3.17-development` | Fixture OMS, account demo, riconciliazione e Kill Switch paper | Trasporto broker demo e suo OAuth restano interdetti |
| V4.0 | `v4.0-release-candidate` | 296 test Node 22, PWA upgrade, worker e ZIP in Chromium, APK debug compilato e verificato | Verifica fisica Android 15 e firma release prima della pubblicazione |

Il candidato è pronto per la revisione e le prove fisiche. Il pacchetto Android debug e il checksum sono nel workspace sotto `artifacts/`. La compilazione si riproduce con `android/build.sh`, JDK 21, piattaforma Android 35, Build Tools 35.0.0 e una chiave debug privata. Il profilo WebView non importa automaticamente i cookie Chrome. Render va mantenuto sulla V3.14 fino ad approvazione finale.

## Candidato mobile 4.0.1

Dal commit `c5fb959`, il ramo `feature/v4-development` include Dashboard, barra inferiore, sottomenu, grafico a pieno schermo e Strategy Lab compatto. La build debug usa versionCode 40001 e la stessa firma della 4.0.0. La prossima verifica è l’aggiornamento sul telefono Android 15 con la sessione cTrader esistente. [Rapporto UI e prove](docs/v4-mobile-ui.md)

## V4.0.2 RC · Esperienza operativa mobile

Da `0c343a8` su `feature/v4-development`. Checkpoint `c98b61e`. Drawer destro, accessi rapidi personalizzabili, grafico M1 osservativo, catalogo, Signal Center con validità e trasferimento manuale, portafoglio broker in sola lettura predisposto. Il confronto delle 24 configurazioni su OHLC Pepperstone ha prodotto risultati serializzati identici alla 4.0.1. Build debug con firma compatibile e versionCode 40002. Restano da verificare il flusso fisico Android e il portafoglio reale sul gateway compatibile. [Rapporto e procedure](docs/v4-mobile-professional.md)

## V4.0.3 RC · Terminale virtuale

Baseline `919b9ce`, checkpoint `6ef106e` sul ramo `feature/v4-development`. Builder JSON con versioni, assegnazioni indipendenti dal grafico, contesto confermato, esecuzione paper con Bid/Ask cTrader osservati, Trade Monitor, giornale, bridge notifiche con apertura scheda. [Schema, esecuzioni e prerequisiti](docs/v403-virtual-terminal.md)

## V4.0.4 RC · Pepperstone Demo Execution

Candidato da `a80e4b5`. Upgrade OAuth limitato al conto demo, trasporto ufficiale MARKET_RANGE, SL/TP, chiusure e riduzioni, giornale cifrato e riconciliazione, controllo rischio e Kill Switch. Trasporto spento per impostazione predefinita. Il collaudo Pepperstone e il rilascio richiedono autorizzazioni distinte. [Configurazione e rollback](docs/v404-pepperstone-demo.md)

## 4.0.6 RC · Assistente manuale

Sorgenti verificati con gli asset di 4.0.4 (9eb38fe) e 4.0.5 (b659a99). Il client usa il portafoglio demo periodicamente in primo piano e riceve segnali su dati confermati. Accesso ordini negato anche per vecchie app e token con scope trading. Il grant esistente non viene revocato. Nuove connessioni con scope accounts. Il rischio indicativo parte da 0,5% del minore tra saldo ed equity EUR, prima di commissioni e slippage. Verificare sempre margine e condizioni su cTrader. Nessuna garanzia di avvisi con processo sospeso o di rilevare cambiamenti intermedi tra due letture. Firma debug, versionCode 40006. Verifiche mirate in test/manual-v406.test.mjs. Da collaudare sul dispositivo con il feed demo durante la sessione.

## 4.0.7 RC · Avvisi e monitoraggio in lettura

Base bfe215e. Rimosse le sei azioni dal grafico principale, mantenute nel menu Disegni. Segnali e setup in un solo elenco. Lettura conto e portafoglio datate, archivio paper nascosto. Il client sospende subito le valutazioni senza quotazione valida. Un'interruzione isolata inferiore a 60 secondi non genera la coppia disconnessione/ripristino. La causa del caso del 19 dicembre resta da riscontrare sui log.

77 controlli mirati, Chromium 320–480 px e orizzontale, apertura menu e portafoglio simulato. Verifica di parità dei primi tre segnali osservati su finestre di OHLC archiviate Pepperstone M5 con quotazione, FX e saldo di prova. Nessuna prova del canale remoto reale. Firma debug 40007 confrontata con 40006. Vedi docs/monitor-407.md.

## 4.0.8 RC · Momentum Selective

Candidato locale `feature/v408-selective`, basato sulla 4.0.7 pubblicata (`708f275`). Implementazione, regressioni e confronto Pepperstone nel [rapporto 4.0.8](docs/monitor-408.md). Restano il collaudo Telegram su Render e il confronto prospettico con dati Pepperstone indipendenti. Nessuna pubblicazione effettuata.
