import { BrokerConfigurationError, createBrokerServer, readSettings } from './server.js';

try {
  const settings = readSettings();
  const portValue = process.env.PORT?.trim() || '8780';
  const port = Number(portValue);
  if (!/^\d+$/.test(portValue) || port < 1 || port > 65535) throw new BrokerConfigurationError('PORT deve essere un intero da 1 a 65535');
  const server = createBrokerServer(settings);
  server.once('error', error => {
    process.stderr.write('Avvio HTTP Trading Brain fallito (' + (error.code ?? 'errore di ascolto') + ').\n');
    process.exitCode = 1;
  });
  server.listen(port, process.env.BIND?.trim() || '127.0.0.1', () => {
    process.stdout.write('Trading Brain in ascolto sulla porta ' + port + ' · cTrader ' + (settings.enabled ? 'demo' : 'disattivato') + '.\n');
  });
} catch (error) {
  const message = error instanceof BrokerConfigurationError ? error.message : 'Errore imprevisto all’avvio';
  process.stderr.write('Avvio Trading Brain fallito. ' + message + '. Consulta broker/README.md.\n');
  process.exitCode = 1;
}
