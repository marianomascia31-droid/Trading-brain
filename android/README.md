# Trading Brain per Android

L’APK include i file web della versione candidata e li esegue in una WebView dedicata. Canvas, worker, grafico, IndexedDB, replay, Strategy Lab, gestioni paper e impostazioni restano condivisi con la versione web. L’Activity gestisce insets Android 15, icona e splash, persistenza del profilo WebView, notifiche native con canali, accesso a file CSV/JSON e salvataggio dei risultati tramite Storage Access Framework. L’APK usa l’identificativo `it.tradingbrain.app`, versione 4.0.0, codice 40000, minSdk 26 e targetSdk 35.

La shell è servita dagli asset incorporati al solo origin Render previsto. Le richieste al gateway passano in HTTPS e usano i cookie HttpOnly del WebView. Il bridge per notifiche e file usa un canale WebMessage consegnato all’origin dell’app, senza interfaccia JavaScript globale sulle pagine del provider. Gli ambienti Chrome e Android mantengono archivi e cookie distinti. La sessione cTrader di Chrome non viene trasferita nell’APK. Il primo collegamento dell’APK può richiedere l’autorizzazione in sola lettura nello stesso WebView. Il flusso effettivo e gli eventuali redirect ulteriori del provider devono essere verificati sul telefono. I segreti restano lato server.

La shell Android usa i file della build installata. Gli aggiornamenti avvengono installando un APK con la stessa firma e un versionCode superiore. La versione web conserva il proprio service worker. La richiesta BLS da APK dipende dall’endpoint V4.0 candidato del gateway. Finché Render serve V3.14 il calendario live dall’APK può risultare indisponibile. Il paper engine non genera candele fuori rete. Dati già salvati e file importati restano disponibili.

## Compilazione

Servono JDK 21, Android SDK Platform 35, Build Tools 35.0.0 e `zip`. Lo script usa direttamente gli strumenti Android ufficiali per mantenere la build riproducibile senza dipendenze Gradle di terzi.

```bash
export ANDROID_SDK_ROOT=/percorso/android-sdk
export ANDROID_DEBUG_KEYSTORE=/percorso/privato/trading-brain-debug.keystore
android/build.sh
```

Per integrazione CI, `ANDROID_PLATFORM_JAR` e `ANDROID_BUILD_TOOLS` possono indicare direttamente i pacchetti SDK. Con `ANDROID_UNSIGNED=1` si ottiene un APK non installabile da firmare con una chiave release custodita separatamente. La firma debug della consegna è solo per prova. È necessario riutilizzarla per aggiornare la stessa installazione debug. Una futura build release firmata con una chiave differente non può sovrascriverla preservando i dati. Un ripristino Android richiede una nuova build con il contenuto precedente, un versionCode superiore e la stessa firma.

## Installazione e prove sul telefono

1. Scarica l’APK debug e verifica che la sua SHA-256 corrisponda al file di controllo.
2. Apri l’APK con Android. Abilita temporaneamente l’autorizzazione a installare da quella sorgente se richiesta dal sistema.
3. Apri Trading Brain e controlla la versione 4.0.0. Per gli avvisi, usa Segnali e richiedi il permesso Android. Le notifiche sono locali e richiedono che il motore stia elaborando in primo piano. Premendo l’avviso si apre la sezione relativa.
4. Verifica apertura del grafico, importazione CSV, salvataggio di uno ZIP, riapertura di una posizione paper e un test di disconnessione. Verifica cTrader sola lettura quando autorizzato nel profilo dell’APK.

Android può sospendere il processo e la rete. Non sono presenti FCM, Web Push remoto, servizio di monitoraggio in background o installazione silenziosa degli aggiornamenti.
