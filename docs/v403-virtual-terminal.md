# Trading Brain 4.0.3 RC

Candidato sul ramo `feature/v4-development` dalla 4.0.2, commit `919b9ce`.

## Flusso operativo

1. Apri **Strategie e monitoraggio** dalla Home. Per iniziare con una strategia già presente, scegli la strategia nel catalogo. Nel Builder seleziona **Strategia attiva nel catalogo** e applicala a uno o più mercati. La modalità multi-strategia del catalogo rimane una scelta disponibile.
2. Per una strategia personalizzata prepara una bozza guidata, modifica il JSON o importa un file. Salva e associa la versione a un mercato. Puoi assegnare più versioni o strategie personalizzate allo stesso mercato. Una posizione già aperta mantiene la sua versione.
3. Scegli **Solo segnali** oppure **Paper automatico cTrader**. Il paper richiede il conto demo connesso, il modello capitale paper attivo e specifiche configurate per gli strumenti. Il Kill Switch richiede il ripristino esplicito dalla schermata Paper.
4. Avvia il monitoraggio. Il grafico che stai guardando non determina mercati e timeframe dell’assistente. **Trade** mostra le posizioni virtuali e il portafoglio broker in sezioni distinte. **Risultati** mostra il giornale paper, con accessi separati al backtest e al demo. **Ferma** sospende gli ingressi futuri e lascia monitorare le uscite aperte con il feed disponibile.

La barra inferiore propone Home, Grafico, Segnali, Trade e Risultati. Strategy Builder, catalogo, Strategy Lab, AI, Macro e strumenti avanzati restano nel drawer. Gli archivi e le assegnazioni sono separati per fonte dati e conto demo. Per spostare una definizione tra archivi usa il JSON esportato.

## Formato dichiarativo

```json
{
  "schema": "trading-brain.strategy/1",
  "id": "esempio-contesto",
  "version": 1,
  "name": "Esempio di sintassi",
  "frame": "M5",
  "entry": {
    "buy": {
      "op": "and",
      "args": [
        {"op": "session", "is": "london"},
        {"op": "structure", "is": "up", "frame": "H1", "scale": "internal"},
        {"op": "gte", "args": [{"op": "field", "field": "rsi", "period": 14}, 55]}
      ]
    },
    "sell": false
  },
  "exit": {
    "buy": {"op": "lt", "args": [{"op": "field", "field": "rsi"}, 45]},
    "sell": false
  },
  "risk": {
    "stopAtr": 2,
    "targetR": 3,
    "minimumRR": 1,
    "riskFactor": 0.75,
    "validSeconds": 120,
    "targets": [0.5, 1],
    "fractions": [0.5, 0.5],
    "breakEvenR": 1,
    "trailingATR": 1.5
  }
}
```

L’esempio descrive la sintassi. La bozza generata di default contiene condizioni di ingresso disattivate. Il parser verifica schema, tipi, proprietà, profondità e dimensione del file. I nodi sono interpretati da operatori espliciti. L’identificativo contiene al massimo 40 caratteri alfanumerici minuscoli o trattini. Importare una versione già salvata restituisce un errore. **Salva revisione** incrementa la versione dopo aver selezionato la strategia nella libreria. **Duplica** crea un nuovo identificativo.

- Logica `and`, `or`, `not`. Confronti `gt`, `gte`, `lt`, `lte`, `eq`. Formule `add`, `sub`, `mul`, `div`. Dati mancanti, divisioni per zero e risultati non finiti rendono la regola non valutabile, anche sotto `not`.
- Campi `open`, `high`, `low`, `close`, `ema`, `sma`, `rsi`, `atr`, `natr`, `roc`, `stdev`, `adx`, `dmiPlus`, `dmiMinus`, `previousHigh`, `previousLow`, `support`, `resistance`. Il periodo predefinito è 14 per gli indicatori configurabili. `natr` e `roc` sono percentuali. `stdev` è la deviazione standard della finestra con divisore N.
- `structure` accetta `up`, `down`, `range`, `unknown`, con scala `internal` o `external`. `regime` aggiunge `compression` ed `expansion`. `session` accetta `asia`, `london`, `newYork`, `market`.
- Timeframe strategici M5, M15, H1, H4 e D1. M1 continua a essere osservativo. Il warm-up deriva dai nodi e si basa su candele confermate, serie continue e calendario. Le guide con dati successivi alla chiusura del trigger non sono utilizzabili. Per strategie personalizzate sullo stesso frame, direzioni opposte producono NO TRADE. In caso di accordo prevale la prima assegnazione. Su timeframe differenti vale la prima decisione temporalmente disponibile. Per ogni mercato esiste al massimo una posizione o intenzione paper. Catalogo e strategie personalizzate possono lavorare su mercati distinti.
- Lo stop è una distanza in ATR dal riferimento, il target è un multiplo di quella distanza e `riskFactor` può solo ridurre il rischio del profilo paper. `targets` è la distanza frazionaria verso il target finale, l’ultimo valore è 1. Le frazioni di chiusura sommano a 1. Il motore conserva la griglia del broker e salta una parziale incompatibile con il lotto minimo o residuo.

## Modello di esecuzione

Il trigger su candela confermata produce un’intenzione con scadenza. La gestione quote dell’assistente usa Bid/Ask cTrader verificati dopo l’intenzione, al massimo 15 secondi vecchi, nel calendario del mercato aperto. Il prezzo utile per BUY è l’Ask e per SELL il Bid. Per valorizzare ingressi, uscite e margine, il motore capitale esistente riceve il medio con lo spread osservato e applica slippage e costi configurati. Un eventuale cambio corrente utilizzabile ha precedenza sul cambio configurato per la simulazione. Gap allo stop sono trattati al prezzo osservato con costi. I target vengono quotati in modo conservativo quando il lato di uscita li raggiunge. Un campione di quote può saltare un livello tra due letture, soprattutto durante interruzioni.

Le condizioni di uscita su candele confermate diventano un’intenzione da eseguire su una quotazione successiva. Le posizioni già registrate nella modalità precedente mantengono il proprio modello di ciclo. Il giornale aggrega gli esiti virtuali realmente contabilizzati. Mostra il drawdown dalle valutazioni osservate, senza stimare perdite durante intervalli non osservati. Le ultime 5.000 rilevazioni alimentano la curva locale. Il picco e il drawdown persistiti conservano la storia osservata anche oltre la finestra della curva. I prelievi, depositi e movimenti sul conto broker non entrano nei risultati paper.

Il portafoglio usa le letture Open API demo. Le associazioni vengono confermate dall’utente confrontando conto, alias, direzione e tempo di apertura compatibile con la validità del segnale. È un collegamento verificabile tra record, non una conferma che il segnale abbia causato l’esecuzione. Le chiusure broker già collegate continuano a mostrare il riferimento quando il gateway restituisce l’ID posizione. Una posizione storica con orario originario assente non viene abbinata automaticamente.

## Android e notifiche

Il bridge invia la notifica dopo il permesso e il ritorno del focus, entro un’attesa limitata. Restituisce una risposta distinta se il canale è disabilitato o se l’app non è in primo piano. Le notifiche di apertura, chiusura, stop, target e invalidazione usano l’identità della posizione e aprono la scheda pertinente nel Signal Center. Il passaggio conserva il percorso anche quando il bridge deve ancora completare l’handshake.

Sono supportati solo monitoraggio in primo piano e avvisi locali. Android e Render Free possono sospendere il processo. Non è stato aggiunto un servizio foreground o un push remoto. cTrader resta in sola lettura. Il portafoglio esposto con l’API candidata richiede la versione corrispondente del gateway e l’autentica sessione Pepperstone. Le strategie personalizzate sono valutate in modo deterministico nel motore live. Lo Strategy Lab continua a confrontare le strategie e i preset preesistenti. L’integrazione delle regole personalizzate nel worker storico richiede un motore di esecuzione causale compatibile con il livello di granularità dei dati storici.

## Moduli

- `src/terminal/strategy.js`, `execution.js`, `journal.js`, `panel.js` implementano schema, valutazione, esecuzione quote, archivio e interfaccia.
- `src/engine.js`, `src/positions.js`, `src/capital/paper.js`, `src/institutional/profit.js` condividono la macchina a stati, il capitale, i costi e le parziali.
- `src/app.js` collega feed e watchlist. `src/live/` raccoglie monitor, segnali e avvisi. `src/android-platform.js` e `MainActivity.java` gestiscono il bridge e la consegna nativa.

## Verifiche del candidato

| Prova | Evidenza |
| --- | --- |
| Suite Node 22 | 313 test, inclusi schema, versioni, scadenze delle osservazioni, BUY/SELL, TP parziale, stop con gap, contabilità e associazione verificabile |
| Flusso terminale Chromium con gateway fixture | Strategia salvata e assegnata, warm-up, BUY con Bid/Ask successivo al segnale, TP1, TP finale, eventi collegati, registro, CSV e NO TRADE sul catalogo |
| Layout Chromium | 320, 360, 375, 390, 412, 430 e 480 px. Orizzontale a 844×390 e testo al 135% a 320, 390 e 844 px |
| Migrazione PWA 4.0.2 → 4.0.3 in Chromium | Fonte e conto fixture, chiave Twelve Data di test, impostazioni, profilo, posizione, storico e cache M5/H4 preservati |
| Regressione su archivio Pepperstone | 24 configurazioni XAU/USD sul segmento comune. Identico SHA-256 dei risultati serializzati, `ca5190fa7fa2a32095a5de42999feb2da0735323eb3a6305ee6e046ca5eb275c` |
| Build Android | APK debug con Android API 35, package `it.tradingbrain.app`, versionCode `40003`, stesso certificato della 4.0.2. Controllo dell’integrità e degli asset incorporati |
| Bridge nativo | Protocollo di permesso, esito positivo/negativo, ID posizione e instradamento verificati con un canale di prova. Rimane il collaudo di focus, canali e comportamento del sistema sul dispositivo Android |

Il test sui prezzi Pepperstone usa lo storico già acquisito e verifica la riproducibilità delle simulazioni esistenti. Le nuove esecuzioni Bid/Ask del terminale sono state verificate end-to-end con fixture. Restano da verificare su un dispositivo fisico l’aggiornamento sopra la 4.0.2, la notifica di prova e il monitoraggio con quotazioni demo reali. Il candidato resta locale. Il ramo seguito da Render e GitHub Pages non sono stati aggiornati.
