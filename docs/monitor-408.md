# Trading Brain 4.0.8 RC · Momentum Selective

Candidato server su `feature/v408-selective`, basato sulla 4.0.7 (`708f275`). Il motore Telegram della 4.0.7 poteva raggiungere 80 con trend, pullback, RSI e volatilità, anche senza breakout. Il suo identificativo cambiava a ogni candela. La formula di Core Momentum Original è preservata.

## Regole sperimentali

- H1 deve essere direzionale, con ADX ≥ 20 e DMI e pendenze EMA20/50 concordi. M15 richiede una rottura di un pivot confermato e una struttura compatibile. Le chiusure M5 devono superare il livello M15 e l'estremo delle dieci candele precedenti, con corpo, RSI, DMI e ROC coerenti. La compressione e la volatilità anomala escludono l'ingresso.
- Servono 64 M5, 32 M15 e 55 H1 confermate, senza lacune di mercato aperto nel warm-up. L'analisi usa la finestra causale e il calendario broker. Il trigger M5 scade alla chiusura M5 successiva.
- Stop a 1,5 ATR e target a 3 ATR rispetto alla chiusura M5. Il preventivo usa ask per BUY e bid per SELL. Spread massimo pari al 10% della distanza dallo stop e R/R lordo minimo 1,5 al prezzo osservato. Lotto e rischio teorico derivano dal dimensionamento esistente. Se calendario, quote, specifiche o portafoglio non sono verificabili, il server restituisce NO TRADE.
- Dopo un segnale, il setup resta bloccato fino a un'invalidazione M15. Il riarmo richiede una nuova rottura M15 successiva. Il segnale opposto richiede anche un CHoCH confermato dopo il segnale precedente.
- Il cursore e lo stato M15 sono persistiti per conto e strumento nel vault esistente. Prima della consegna il gateway rilegge le posizioni broker, ricalcola il preventivo e verifica scadenza, sessione e freschezza. Una posizione aperta sullo strumento impedisce un nuovo ingresso.
- Telegram include lato, strumento, strategia, score tecnico, orario italiano, scadenza, ingresso, spread, stop, target, R/R, lotto, rischio e motivazione. Il gateway acquisisce il diritto di invio con una scrittura atomica prima di chiamare Telegram. Un timeout ambiguo può quindi perdere una notifica. Il server privilegia la deduplicazione rispetto a un reinvio incerto.

## Confronto Pepperstone XAU/USD

Dati OHLC nativi M5, M15 e H1 già osservati. Delle 2.218 M5 del segmento di riferimento, 1.487 osservazioni erano idonee per entrambi i motori dopo i requisiti comuni di sessione, warm-up e freschezza. Prima e ultima valutazione comune il 2 dicembre 2026 alle 08:01 UTC e il 9 dicembre 2026 alle 21:56 UTC. Il confronto usa soglia 80, capitale teorico 1.000 EUR, rischio 1%, spread simulato di 0,20 USD/oz e cambio simulato di 0,90 EUR/USD. Portafoglio inizialmente vuoto e mantenuto vuoto per il confronto dei segnali.

| Metrica | Original | Selective |
|---|---:|---:|
| Segnali | 264 | 5 |
| BUY / SELL | 128 / 136 | 5 / 0 |
| Segnali con score esattamente 80 | 218 | 1 |
| Cambi di direzione a distanza di 5 minuti | 1 | 0 |
| Esiti osservabili a 30 minuti | 263 | 5 |
| Variazione media a 30 minuti nella direzione del segnale, al netto dello spread simulato (USD/oz) | −2,285 | +18,030 |

La variazione a 30 minuti è misurata dalla chiusura M5 di riferimento. Le finestre possono sovrapporsi. Il calcolo esclude stop, target, commissioni e slippage e non ricostruisce le esecuzioni. Cinque segnali tutti BUY sono insufficienti a dimostrare un miglioramento. I SELL sono stati verificati con serie sintetiche. I motivi più frequenti di esclusione sono struttura M15 incompatibile (534) e H1 laterale o non allineato (399).

Gli archivi disponibili non contengono un campione Pepperstone indipendente per tutte e tre le serie. Il confronto prospettico accetta export nativi verificabili dal 1° gennaio 2027 UTC e rifiuta l'archivio impiegato qui. La verifica indipendente richiede un nuovo campione non utilizzato per definire le regole.

```bash
python scripts/compare408.py storico.csv calendario.json development
python scripts/compare408.py storico-nuovo.csv calendario.json prospective
```

## Verifiche e rilascio

111 test mirati superati su Node 24, comprese 7 regressioni Selective. Verifiche di causalità, scadenza, lacune, riarmo, ritardo del portafoglio, deduplicazione dopo riavvio e conservazione della baseline. Telegram e gateway del candidato sono stati verificati localmente con fixture. Restano da verificare la consegna effettiva e la latenza su Render e Telegram. Render Free può sospendere il processo e perdere la finestra utile di un segnale.

Al rilascio, attivare `TB_TELEGRAM_STRATEGY=selective` sul gateway per il monitor già configurato in M5. Senza la variabile resta attivo Original e la rimozione della variabile ripristina Original dopo il riavvio. Il candidato non richiede un nuovo APK. La strategia Selective opera sul canale Telegram server e la schermata Android 4.0.7 conserva il nome e il motore della strategia locale. La connessione cTrader è in sola lettura.
