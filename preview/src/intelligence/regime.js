export function classifyRegime(momentum, volatility) {
  const { adx, efficiency, direction } = momentum;
  const trend = adx === null || efficiency === null ? 'unknown' :
    adx >= 25 && efficiency >= 0.35 && direction !== 'neutral' ? direction :
    adx < 20 && efficiency <= 0.3 ? 'range' : 'unknown';
  const regime = volatility.expansion ? 'expansion' : volatility.compression ? 'compression' : trend;
  const reasons = [];
  if (trend === 'up' || trend === 'down') reasons.push('ADX ≥ 25, percorso efficiente e direzione DMI coerente');
  if (trend === 'range') reasons.push('ADX < 20 e spostamento netto ridotto rispetto al percorso');
  if (trend === 'unknown') reasons.push(adx === null ? 'Storico insufficiente per ADX' : 'Criteri direzionali non convergenti');
  if (volatility.compression) reasons.push('ATR normalizzato nel quintile inferiore e almeno 15% sotto la mediana');
  if (volatility.expansion) reasons.push('ATR normalizzato elevato e in aumento');
  if (volatility.abnormal) reasons.push('Variazione di volatilità anomala rispetto alla finestra osservata');
  return { regime, trend, direction: trend === 'up' || trend === 'down' ? trend : 'neutral', reasons };
}
