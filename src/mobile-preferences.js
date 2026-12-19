export const shortcuts = Object.freeze({
  home: ['Home', 'M3 10 12 3l9 7v10H3z M9 20v-6h6v6'],
  chart: ['Grafico', 'M5 4v4m0 8v4M2 8h6v8H2zM12 2v3m0 6v9M9 5h6v6H9zM19 6v6m0 7v3m-3-10h6v7h-6z'],
  scanner: ['Scanner', 'M4 20V4m0 16h16M8 15l4-5 4 2 4-6'],
  signals: ['Segnali', 'M3 13h4l3-7 4 13 3-6h4'],
  catalog: ['Strategie', 'm12 4 9 5-9 5-9-5zm9 10-9 5-9-5'],
  backtest: ['Lab', 'M9 3h6m-5 0v7l-6 9h16l-6-9V3m-6 12h8'],
  notifications: ['Notifiche','M5 17h14l-2-3V9a5 5 0 0 0-10 0v5z M10 20h4'],
  monitor: ['Posizioni', 'M4 6h16v13H4z M8 6V3h8v3 M4 11h16'],
  journal: ['Risultati', 'M4 19h16m-14-2v-6m6 6V5m6 12V8'],
  capital: ['Capitale', 'M3 6h18v13H3z M3 9h18m-6 6h3'],
  macro: ['Macro', 'M5 5h14v15H5z M8 3v4m8-4v4M5 10h14m-10 4h3m2 0h2'],
  research: ['AI', 'M7 7h10v10H7z M9 3v4m6-4v4m-6 10v4m6-4v4 M3 9h4m-4 6h4m10-6h4m-4 6h4']
});
export const defaultShortcuts = Object.freeze(['chart', 'signals', 'monitor', 'notifications']);
export function normalizeShortcuts(values) {
  const valid = Array.isArray(values) ? [...new Set(values.filter(value => Object.hasOwn(shortcuts, value)))] : [];
  return valid.length && valid.length <= 5 ? valid : [...defaultShortcuts];
}

export const drawerGroups = [
  ['Impostazioni', [['Connessione e fonte dati','connection'],['Strategie','catalog'],['Mercati','scanner'],['Rischio e capitale','capital']]],
  ['Avanzate', [['Strategie personalizzate','terminal'],['Analisi','analysis'],['Strategy Lab','backtest'],['Replay','replay'],['Preferenze','settings']]]
];
