export const profiles = {
  reattiva: { internal: 1, external: 3 },
  standard: { internal: 2, external: 5 },
  selettiva: { internal: 3, external: 8 }
};

export function createStructure({ internal, external } = profiles.standard) {
  if (!Number.isInteger(internal) || !Number.isInteger(external) || internal < 1 || external <= internal || external > 50) {
    throw new RangeError('Sensibilità swing non valida');
  }
  const scale = span => ({ span, high: null, low: null, direction: 'unknown', bias: 'unknown', swings: [], breaks: [] });
  return { internal: scale(internal), external: scale(external) };
}

function append(records, event) {
  records.push(event);
  if (records.length > 256) records.shift();
}

function classify(side, price, old) {
  if (!old) return side === 'high' ? 'SH' : 'SL';
  if (price > old.price) return side === 'high' ? 'HH' : 'HL';
  if (price < old.price) return side === 'high' ? 'LH' : 'LL';
  return side === 'high' ? 'EH' : 'EL';
}

export function advanceStructure(structure, bars, observedAt) {
  const bar = bars.at(-1), previous = bars.at(-2);
  if (!bar) return;
  for (const [scope, scale] of Object.entries(structure)) {
    const timing = { candleAt: bar.t, confirmedAt: bar.end, observedAt };
    const crossed = (side, direction) => {
      const pivot = scale[side];
      if (!previous || !pivot || pivot.broken || direction * (previous.c - pivot.price) > 0 ||
          direction * (bar.c - pivot.price) <= 0) return;
      const trend = direction > 0 ? 'up' : 'down';
      const type = ['up', 'down'].includes(scale.bias) && scale.bias !== trend ? 'CHoCH' : 'BOS';
      append(scale.breaks, { id: scope + ':' + type + ':' + pivot.id, scope, type, direction: trend,
        pivotId: pivot.id, price: pivot.price, close: bar.c, ...timing });
      scale[side] = { ...pivot, broken: true };
      scale.bias = trend;
    };
    crossed('high', 1);
    crossed('low', -1);

    const span = scale.span;
    if (bars.length < 2 * span + 1) continue;
    const window = bars.slice(-2 * span - 1), candidate = window[span];
    for (const [side, field, sign] of [['high', 'h', 1], ['low', 'l', -1]]) {
      const price = candidate[field];
      if (!window.every((other, index) => index === span || sign * (price - other[field]) > 0)) continue;
      const pivot = { id: scope + ':' + side + ':' + candidate.t, scope, side, price,
        classification: classify(side, price, scale[side]), pivotAt: candidate.t, ...timing };
      append(scale.swings, pivot);
      scale[side] = pivot;
    }
    const high = scale.high?.classification, low = scale.low?.classification;
    scale.direction = !high || !low || high === 'SH' || low === 'SL' ? 'unknown' :
      high === 'HH' && low === 'HL' ? 'up' : high === 'LH' && low === 'LL' ? 'down' : 'range';
    if (scale.bias === 'unknown' && ['up', 'down'].includes(scale.direction)) scale.bias = scale.direction;
  }
}
