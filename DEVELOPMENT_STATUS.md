# Trading Brain · percorso verso V4.0

## Base

Il ramo locale `feature/v4-development` parte da `2baf9b0`. Il ramo remoto seguito da Render serve la V3.14 e `/healthz` risponde HTTP 200. La suite della base ha 276 test. Il deploy precedente V3.13.6 e il commit locale di rollback sono conservati. Lo sviluppo avviene su un ramo separato.

## Checkpoint

| Versione | Stato | Evidenze | Prossimo passaggio |
|---|---|---|---|
| V3.15 | Checkpoint locale `v3.15-development` | 5 test mirati, 9 eventi BLS e 20 righe Treasury da fonti reali | Pipeline cronologica ML |
| V3.16 | Checkpoint locale `v3.16-development` | 3 test mirati, 656 osservazioni reali descrittive, Brier peggiore del riferimento | Motore paper e predisposizione OMS demo |
| V3.17 | Checkpoint locale `v3.17-development` | 6 test su sicurezza, idempotenza, conto demo e Kill Switch paper | Shell Android e build |
| V4.0 | Da avviare | Java 21 disponibile, verifica SDK Android 35 in corso | Build nativa ibrida, notifiche e regressione completa |
