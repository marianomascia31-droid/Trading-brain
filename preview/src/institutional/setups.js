export const SETUP_VERSION = 'institutional-setups/1.0';
export const SETUPS = Object.freeze({
  sweep: { name: 'Liquidity Sweep Reversal', ttl: 5, regimes: ['up','down','range','expansion'],
    trigger: 'Chiusura successiva oltre l’estremo opposto della candela di sweep', required: 'Sweep confermato e ritorno oltre il livello di liquidità' },
  imbalance: { name: 'Imbalance Recovery', ttl: 6, regimes: ['up','down','compression','expansion'],
    trigger: 'Chiusura successiva oltre il bordo vicino del gap', required: 'Prima mitigazione di un FVG valido' },
  block: { name: 'Order Block Reaction', ttl: 6, regimes: ['up','down','expansion'],
    trigger: 'Chiusura successiva oltre il bordo vicino del blocco', required: 'Prima mitigazione di un blocco candidato' },
  premium: { name: 'Premium & Discount', ttl: 8, regimes: ['up','down','range'],
    trigger: 'Chiusura successiva oltre l’estremo della candela nella metà favorevole', required: 'Range esterno confermato e candela di reazione nel discount/premium' },
  accumulation: { name: 'Accumulation Expansion', ttl: 5, regimes: ['compression','expansion','up','down','range'],
    trigger: 'Chiusura in espansione oltre il range congelato', required: 'Cinque range recenti compressi rispetto alla mediana precedente' },
  displacement: { name: 'Structural Displacement', ttl: 4, regimes: ['up','down','expansion'],
    trigger: 'Chiusura successiva oltre l’estremo della rottura impulsiva', required: 'BOS o MSS con corpo pari alla soglia ATR' }
});
export function enabledFusionSetups(ids = Object.keys(SETUPS)) {
  if (!Array.isArray(ids) || ids.some(id => !Object.hasOwn(SETUPS, id))) throw new RangeError('Selezione setup Fusion non valida');
  return new Set(ids);
}

export function pruneFusionSetups(book, enabled) {
  for (const id of Object.keys(book.pending)) if (!enabled.has(id)) delete book.pending[id];
}

export const createSetupBook = () => ({ pending: {}, terminal: [], observedIndex: 0 });

export function advanceSetups(book, features, history, settings = {}, onPattern) {
  if (!features || features.index <= book.observedIndex) return [];
  const enabled = enabledFusionSetups(settings.enabled);
  pruneFusionSetups(book, enabled);
  const { bar, index, emitted, equilibrium, dealingRange, side } = features;
  book.observedIndex = index;
  const outcomes = [];
  const finish = (key, pending, state, reason) => {
    const result = { ...pending, state, reason, confirmedAt: bar.end, observedAt: features.observedAt };
    outcomes.push(result);
    book.terminal = [...book.terminal, result].slice(-60);
    delete book.pending[key];
  };
  for (const [key, pending] of Object.entries(book.pending)) {
    const zoneFailed = pending.zoneId && emitted.some(row => row.type === 'zone-invalidated' && row.zoneId === pending.zoneId);
    if (index > pending.expires) finish(key, pending, 'expired', 'Finestra del setup terminata');
    else if (zoneFailed || pending.side && (bar.c - pending.anchor) * pending.side <= 0 ||
        !pending.side && bar.h >= pending.high && bar.l <= pending.low && bar.c < pending.high && bar.c > pending.low) {
      finish(key, pending, 'invalidated', 'Chiusura oltre l’ancora, zona invalidata o espansione ambigua');
    } else if (index > pending.index) {
      const currentSide = pending.side || (bar.c > pending.high ? 1 : bar.c < pending.low ? -1 : 0);
      if (currentSide && (bar.c - (currentSide > 0 ? pending.high : pending.low)) * currentSide > 0 &&
          (key !== 'accumulation' || features.expansion)) {
        const anchor = pending.anchor ?? (currentSide > 0 ? pending.low : pending.high);
        finish(key, { ...pending, side: currentSide, anchor }, 'confirmed', SETUPS[key].trigger);
      }
    }
  }

  function put(key, setup, pattern) {
    if (enabled.has(key)) onPattern?.(key, pattern);
    if (!enabled.has(key) || book.pending[key] || [setup.high, setup.low].some(value => !Number.isFinite(value)) || setup.high <= setup.low) return;
    const ttl = settings.ttl?.[key] ?? SETUPS[key].ttl;
    if (!Number.isInteger(ttl) || ttl < 1 || ttl > 200) throw new RangeError('Durata setup non valida');
    book.pending[key] = { ...setup, key, index, observedAt: features.observedAt, expires: index + ttl };
  }
  for (const event of emitted) {
    if (event.type === 'liquidity-sweep') put('sweep', { side: event.side, anchor: event.extreme, high: bar.h, low: bar.l }, 'Sweep di liquidità');
    if (event.type === 'mitigation') {
      const zone = event.zone, buy = zone.side > 0;
      put(zone.type === 'FVG' ? 'imbalance' : 'block', { side: zone.side, anchor: buy ? zone.low : zone.high,
        high: zone.high, low: zone.low, zoneId: zone.id }, 'Mitigazione ' + zone.type);
    }
  }
  if (equilibrium != null && dealingRange && (side > 0 && bar.c < equilibrium || side < 0 && bar.c > equilibrium)) {
    put('premium', { side, anchor: side > 0 ? dealingRange.low : dealingRange.high, high: bar.h, low: bar.l }, 'Reazione nel semirange favorevole');
  }
  if (features.compression && history.length > 5) {
    const recent = history.slice(-6, -1);
    put('accumulation', { side: null, high: Math.max(...recent.map(row => row.h)), low: Math.min(...recent.map(row => row.l)) }, 'Compressione di cinque barre');
  }
  if (features.displacement && emitted.some(row => ['BOS','MSS'].includes(row.type) && row.side === side)) {
    put('displacement', { side, anchor: side > 0 ? bar.l : bar.h, high: bar.h, low: bar.l }, 'BOS/MSS impulsivo');
  }
  return outcomes;
}
