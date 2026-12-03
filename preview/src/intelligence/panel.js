const regime = {
  up: 'Rialzista', down: 'Ribassista', range: 'Laterale', unknown: 'Indeterminato',
  compression: 'Compressione', expansion: 'Espansione della volatilità', neutral: 'Neutrale'
};
const quality = { empty: 'Assenti', incomplete: 'Incompleti', degraded: 'Degradati', good: 'Continui' };
const pattern = {
  impulse: 'Impulso', rejection: 'Rifiuto', engulfing: 'Engulfing', inside: 'Inside bar',
  breakout: 'Breakout confermato', sweep: 'Possibile liquidity sweep', falseBreakout: 'Possibile falso breakout'
};
const display = (value, digits = 1) => value == null ? '—' : value.toFixed(digits);
const time = value => new Date(value).toLocaleString('it-IT');

export function createIntelligencePanel(panel, redraw) {
  const selector = panel.querySelector('select');
  const controls = [...panel.querySelectorAll('input[type="checkbox"]')];
  panel.addEventListener('toggle', redraw);
  panel.addEventListener('change', redraw);
  return {
    selection() {
      return { open: panel.open, profile: selector.value,
        layers: Object.fromEntries(controls.map(input => [input.value, input.checked])) };
    },
    render(context, price) {
      const content = panel.querySelector('#intelligence-content');
      if (!panel.open) return;
      if (!context?.dataQuality.confirmedBars) {
        content.textContent = 'In attesa di candele confermate.';
        return;
      }
      const lines = [];
      const add = (name, value) => {
        const row = document.createElement('div'), label = document.createElement('b');
        label.textContent = name + ' · ';
        row.append(label, value);
        lines.push(row);
      };
      const { momentum, volatility, structure, levels, session } = context;
      add('Regime', regime[context.regime] + ' · tendenza ' + regime[context.trend].toLowerCase());
      add('Struttura', 'Interna ' + regime[structure.internal.direction].toLowerCase() +
        ' · esterna ' + regime[structure.external.direction].toLowerCase());
      const event = [...structure.external.breaks, ...structure.internal.breaks].sort((a, b) => b.confirmedAt - a.confirmedAt)[0];
      if (event) add('Ultima rottura', event.type + ' ' + price(event.price) + ' · conferma ' + time(event.confirmedAt) +
        (event.observedAt === null ? ' · ricezione storica sconosciuta' : ' · ricevuta ' + time(event.observedAt)));
      const levelText = level => level ? price(level.price) + ' (' + level.tests + ' test)' : '—';
      add('Livelli vicini', 'Supporto ' + levelText(levels.supports[0]) + ' · resistenza ' + levelText(levels.resistances[0]));
      add('Estremi delle ultime 20 barre precedenti', price(levels.previousHigh) + ' / ' + price(levels.previousLow));
      add('Momentum', 'ADX ' + display(momentum.adx) + ' · +DI ' + display(momentum.plusDI) +
        ' · −DI ' + display(momentum.minusDI) + ' · RSI ' + display(momentum.rsi) + ' · ROC ' + display(momentum.roc, 2) +
        '% · EMA20/50 ' + display(momentum.ema20Slope, 3) + '% / ' + display(momentum.ema50Slope, 3) +
        '% per barra' + (momentum.weakening ? ' · in indebolimento' : ''));
      add('Volatilità', 'ATR normalizzato ' + display(volatility.natr, 3) + '% · percentile ' + display(volatility.percentile) +
        (volatility.abnormal ? ' · anomala' : ''));
      add('Price action', context.patterns.map(item => pattern[item.type] + (item.direction === 'neutral' ? '' :
        ' ' + regime[item.direction].toLowerCase())).join(', ') || 'Nessun pattern sull’ultima chiusura');
      const coverage = { partial: 'parziale', upcoming: 'in attesa', unavailable: 'non disponibile',
        unresolved: 'non risolvibile su D1', complete: 'completo' };
      const range = item => item?.high == null ? (coverage[item?.status] ?? '—') : price(item.high) + ' / ' + price(item.low) +
        (item.complete ? '' : ' (parziale)');
      const active = session.named.filter(item => item.active);
      add('Sessione', active.map(item => item.label).join(' / ') || 'Nessuna finestra attiva');
      add('Massimo / minimo', 'Giornata ' + range(session.currentTradingDay) + ' · precedente ' + range(session.previousTradingDay));
      if (session.previousSession) add('Ultima sessione chiusa', session.previousSession.label + ' · ' + range(session.previousSession));
      for (const named of session.named) {
        if (named.current.length) add(named.label, range(named.current.at(-1)));
      }
      add('Dati', quality[context.dataQuality.status] + ' · ' + context.dataQuality.confirmedBars + ' barre nel contesto' +
        (context.dataQuality.feedStatus ? ' · ' + context.dataQuality.feedStatus : ''));
      add('Motivi', context.reasons.join('. '));
      content.replaceChildren(...lines);
    }
  };
}
