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

## Dati e simulazione

- XAU/USD, USA500, US100, US30 e GER40 vengono risolti sul catalogo del conto demo. I nomi ambigui o mancanti richiedono un mapping esplicito. I CFD sono indicati distintamente dagli ETF disponibili tramite Twelve Data.
- Le candele native M1, M5, M15, H1, H4 e D1 usano timestamp UTC e il calendario pubblicato dal broker, comprese le festività presenti nel catalogo. M1 alimenta Opening Pulse osservativo. I cinque timeframe standard restano disponibili per grafico e strategie secondo i ruoli esistenti. L'app evita l'aggregazione locale di barre cTrader finché la corrispondenza delle convenzioni non sarà verificata con serie reali. Con serie incompatibili o mancanti i segnali sono bloccati.
- Il gateway riceve bid e ask tramite sottoscrizioni WebSocket. La pagina visibile aggiorna le quotazioni indicativamente ogni 1,2 secondi. Il valore di latenza stima il ritardo tra timestamp del broker e ricezione gateway. Dipende dalla sincronizzazione degli orologi. L'heartbeat, la riconnessione con ritardo progressivo e la coda mantengono le richieste entro 20 al secondo in totale e distanziano quelle storiche di 250 ms. La piattaforma indica limiti di 50 richieste al secondo non storiche e 5 storiche per connessione.
- Nel pannello broker il saldo proviene dal conto. L'equity è stimata da saldo e P&L netto non realizzato quando entrambi sono disponibili. Le quotazioni e lo spread sono osservati. Il tick visualizzato è dedotto dal numero di cifre del simbolo. Il margine BUY/SELL restituito dal broker è una stima per il lotto minimo. Tariffe, quote valutarie storiche, costi e leva a scaglioni hanno unità e disponibilità diverse. In paper trading e Strategy Lab puoi importare contratto, lotti, precisione, leva del conto quando applicabile e uno spread osservato di recente. Cambio verso EUR, costi e impostazioni delle simulazioni restano espliciti. Lo spread importato rappresenta un'ipotesi fissa del test.
- I registri paper e la cache storica cTrader sono separati per conto demo da Twelve Data. Lo storico V2 e il database Twelve Data restano su GitHub Pages con le impostazioni esistenti. Il browser isola i dati anche per origine. Un CSV cTrader richiede il calendario dello strumento disponibile dal conto per la reimportazione. L'export non include le credenziali.
- I test locali usano risposte cTrader controllate. La verifica con un conto demo deve confermare consenso, connessione WebSocket, profondità storica, convenzione di chiusura H4/D1, calendari, latenza e specifiche di ciascun simbolo.

[Riferimento OAuth cTrader](https://help.ctrader.com/open-api/account-authentication/) · [Protocollo JSON](https://help.ctrader.com/open-api/protocol-buffers-json/) · [Documentazione Open API](https://help.ctrader.com/open-api/) · [Messaggi Open API Spotware](https://github.com/spotware/openapi-proto-messages)
