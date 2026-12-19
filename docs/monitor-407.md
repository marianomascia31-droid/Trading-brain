# Monitor facoltativo 4.0.7

L'app invia avvisi Android locali se abilitati in primo piano. Per la consegna remota è disponibile Telegram Bot API [sendMessage](https://core.telegram.org/bots/api#sendmessage). Non è FCM. I messaggi passano per Telegram e includono simbolo, prezzi, rischio stimato e variazioni di posizione. Usare solo una chat privata controllata dal proprietario.

1. Creare un bot personale con @BotFather e aprire la chat privata con /start. Identificare il proprio ID chat numerico mediante getUpdates in un ambiente sicuro. Non condividere il token o inserirlo in URL nel browser.
2. Inserire esclusivamente nei segreti server TB_TELEGRAM_BOT_TOKEN e TB_TELEGRAM_CHAT_ID. Verificare che il conto demo già vincolato dal gateway sia quello previsto. Non occorrono permessi trading.
3. Sul dispositivo connesso a cTrader selezionare mercato, timeframe operativo e rischio. In Notifiche aprire Avvisi Telegram e controllare il riepilogo prima di attivare. Questo monitor usa solo Core Momentum Original, una coppia strumento/timeframe e la soglia salvata al momento dell'attivazione. È indipendente da Avvia/Ferma sul grafico. Per cambiare o fermare usare Ferma Telegram nella stessa sezione. Fermare prima di scollegare il conto.
4. Verificare la data dell'ultimo ciclo. Abilitare su Android le notifiche della chat Telegram e controllare un evento effettivo con schermo bloccato. Non è stato eseguito il collaudo con token reale.

Il processo Node usa la stessa sessione demo, le barre validate e il motore originale in modalità solo segnali. Ogni 30 secondi verifica portafoglio e condizioni, acquisisce lo storico alla chiusura utile con periodo di conferma. Nessuna apertura retroattiva all'avvio o dopo lacune. Riavviando, ricostruisce la sottoscrizione cifrata dal vault. Senza una sessione valida si ferma. Indicazioni sulle protezioni basate su livelli e prezzi osservati, conferme di chiusura solo con esecuzione broker. Può perdere cambiamenti fra letture. La deduplicazione Redis precede l'invio, quindi una consegna ambigua può andare persa. Avvisi locali e Telegram sono due canali distinti.

[Render Free](https://render.com/docs/free) può sospendersi dopo 15 minuti senza traffico in entrata. Timer e WebSocket client verso cTrader non garantiscono continuità. Per continuità usare una sola istanza Node sempre attiva, senza tenere in vita Render artificialmente. L'opzione più semplice è un'istanza web senza sospensione sul servizio attuale previa autorizzazione. Controllare budget Upstash e traffico. Nessun servizio acquistato.

Rollback applicativo del gateway tramite ripristino di bfe215e, che mantiene il blocco ordini. Per Android evitare downgrade distruttivi, ricompilare la base con versionCode superiore e stessa firma.
