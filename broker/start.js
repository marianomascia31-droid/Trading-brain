import { createBrokerServer, readSettings } from './server.js';

try {
  const settings = readSettings();
  const port = Number(process.env.PORT ?? 8780);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error();
  createBrokerServer(settings).listen(port, process.env.BIND ?? '127.0.0.1', () => {
    process.stdout.write('Backend Trading Brain cTrader demo avviato.\n');
  });
} catch {
  process.stderr.write('Configurazione cTrader incompleta o non valida. Consulta broker/README.md.\n');
  process.exitCode = 1;
}
