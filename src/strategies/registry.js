const direction = value => value === 'up' ? 1 : value === 'down' ? -1 : 0;
const reject = (excluded, ...satisfied) => ({ excluded, satisfied });
const note = (side, anchor, trigger, reason, targets) => ({ direction: side, anchor, trigger, reason, targets });
const pivot = (context, side) => {
  const scale = context.structure.internal;
  const point = side > 0 ? scale.low : scale.high;
  return point?.broken ? null : point?.price;
};

const rules = (id, name, regimes, conditions, trigger, invalidation, stop, target, assess) => ({
  id, name, version: id + '/1.0', regimes, timeframes: ['structure', 'setup', 'trigger ?? setup'],
  conditions, optional: ['Momentum di conferma sul trigger', 'Condizione di volatilità compatibile sul trigger'],
  trigger, invalidation, stop, target, ratio: 'Distanza al target / distanza allo stop',
  scoring: '70 per le condizioni obbligatorie · +15 momentum · +15 volatilità', assess
});

export const strategies = [
  rules('trend', 'Trend Following', ['up', 'down'],
    ['Struttura guida direzionale', 'Contesto allineato e pivot di difesa'],
    'BOS sul trigger nella direzione guida', 'Close oltre il pivot di difesa',
    'Pivot di difesa con margine ATR', 'Primo livello opposto oltre il riferimento', input => {
      const { side, guide, snapshot, latestBreak } = input;
      if (!side) return reject('Struttura guida senza direzione');
      if (guide.trend !== snapshot.direction) return reject('Trend guida diverso dalla struttura', 'Struttura guida direzionale');
      if (snapshot.confluence.directional !== 'aligned') return reject('Confluenza direzionale non allineata', 'Struttura guida direzionale', 'Trend guida coerente');
      const anchor = pivot(input.trigger, side) ?? snapshot.confluence.defense?.price;
      return note(side, anchor, latestBreak('BOS', side), 'Struttura e trend guida concordi');
    }),
  rules('pullback', 'Pullback', ['up', 'down', 'compression'],
    ['Difesa guida intatta', 'Rifiuto recente o contromovimento inferiore'],
    'BOS o CHoCH di ripartenza sul trigger', 'Close oltre l’estremo del ritracciamento',
    'Swing del ritracciamento con margine ATR', 'Primo livello opposto oltre il riferimento', input => {
      const { side, snapshot, trigger, patterns, latestBreak, reference } = input;
      const defense = snapshot.confluence.defense?.price;
      const anchor = pivot(trigger, side);
      if (!side) return reject('Struttura guida senza direzione');
      if (input.guide.structure.external[side > 0 ? 'low' : 'high']?.broken || !Number.isFinite(defense) || side * (reference - defense) <= 0) {
        return reject('Livello di difesa guida assente o violato', 'Struttura guida direzionale');
      }
      if (!(snapshot.confluence.pullback || patterns('rejection', side, false))) return reject('Contromovimento e rifiuto recente assenti', 'Difesa guida intatta');
      if (!Number.isFinite(anchor) || side * (anchor - defense) < 0) return reject('Swing del ritracciamento assente o oltre la difesa guida', 'Difesa guida intatta', 'Rifiuto recente o contromovimento inferiore');
      return note(side, anchor, latestBreak('BOS', side) || latestBreak('CHoCH', side), 'Difesa guida intatta e ritracciamento osservato');
    }),
  rules('breakout', 'Breakout', ['up', 'down', 'range', 'expansion', 'unknown'],
    ['Livello significativo già noto', 'Verso compatibile con la struttura guida'],
    'Close oltre il livello con pattern breakout confermato', 'Close di rientro oltre il livello rotto',
    'Livello della rottura con margine ATR', 'Primo livello opposto oltre il riferimento', input => {
      const event = input.patterns('breakout');
      const side = direction(event?.direction) || input.side;
      const boundary = side > 0 ? input.trigger.levels.previousHigh : input.trigger.levels.previousLow;
      if (!side) return reject('Nessuna direzione di breakout osservabile');
      if (input.side && input.side !== side) return reject('Breakout opposto alla struttura guida', 'Direzione del breakout osservabile');
      if (!Number.isFinite(boundary)) return reject('Estremo delle 20 barre precedenti assente', 'Direzione compatibile con la struttura guida');
      const distance = side * (boundary - input.reference);
      if (event?.reference === boundary && distance < 0) {
        return note(side, boundary, true, 'Close oltre l’estremo delle 20 barre precedenti');
      }
      return distance >= 0 && distance <= 0.35 * input.atr ?
        note(side, pivot(input.trigger, side), false, 'Prezzo vicino all’estremo delle 20 barre precedenti') :
        reject('Close senza breakout confermato e fuori dalla zona di avvicinamento', 'Estremo delle 20 barre precedenti noto', 'Direzione compatibile con la struttura guida');
    }),
  rules('reversal', 'Reversal', ['up', 'down', 'range', 'expansion', 'unknown'],
    ['CHoCH esterno recente sulla guida', 'Livello di rottura difeso'],
    'BOS o CHoCH concorde sul trigger', 'Close di recupero oltre il livello del CHoCH',
    'Livello del CHoCH con margine ATR', 'Primo livello opposto oltre il riferimento', input => {
      const event = input.snapshot.confluence.reversalBreak;
      const side = direction(event?.direction);
      if (event?.type !== 'CHoCH' || !side || !Number.isFinite(event.confirmedAt) || event.confirmedAt > input.snapshot.observedAt ||
          event.observedAt > input.snapshot.observedAt) return reject('CHoCH esterno recente e osservabile assente');
      if (side * (input.reference - event.price) <= 0) return reject('Prezzo rientrato oltre il livello del CHoCH', 'CHoCH esterno recente sulla guida');
      return note(side, event.price, input.latestBreak('BOS', side) || input.latestBreak('CHoCH', side),
        'Cambio di carattere esterno e livello di rottura difeso');
    }),
  rules('range', 'Range Trading', ['range'],
    ['Lateralità guida', 'Prezzo vicino a un solo bordo del range'],
    'Rifiuto del bordo confermato in chiusura', 'Close oltre il bordo difeso',
    'Bordo del range con margine ATR', 'Bordo opposto del range', input => {
      const { guide, reference, atr, patterns, snapshot } = input;
      const low = guide.structure.external.low, high = guide.structure.external.high;
      if (!snapshot.confluence.range) return reject('Lateralità non confermata');
      if (!low || !high || low.broken || high.broken || high.price <= low.price) return reject('Bordi strutturali del range assenti o violati', 'Lateralità guida');
      const distance = 0.35 * atr;
      const atLow = reference >= low.price && reference - low.price <= distance;
      const atHigh = reference <= high.price && high.price - reference <= distance;
      if (atLow === atHigh) return reject('Prezzo lontano dai bordi o bordi sovrapposti', 'Lateralità guida', 'Bordi strutturali intatti');
      const side = atLow ? 1 : -1;
      const touched = atLow ? input.trigger.lastBar?.l <= low.price : input.trigger.lastBar?.h >= high.price;
      return note(side, atLow ? low.price : high.price, touched && patterns('rejection', side), 'Prezzo al bordo di una lateralità confermata',
        [atLow ? high.price : low.price]);
    }),
  rules('compression-breakout', 'Compression Breakout', ['compression', 'expansion'],
    ['Compressione nella barra precedente', 'Verso compatibile con la struttura guida'],
    'Espansione corrente e breakout confermato', 'Close di rientro nel range precedente',
    'Bordo della compressione con margine ATR', 'Primo livello opposto oltre il riferimento', input => {
      const { trigger, patterns, side: guideSide, reference } = input;
      if (!trigger.previousVolatility?.compression && !trigger.volatility.compression) return reject('Compressione recente assente');
      const event = patterns('breakout');
      const side = direction(event?.direction) || guideSide;
      if (!side || guideSide && side !== guideSide) return reject('Direzione assente o opposta alla guida', 'Compressione recente');
      const boundary = side > 0 ? trigger.levels.previousHigh : trigger.levels.previousLow;
      const confirmed = trigger.previousVolatility?.compression && trigger.volatility.expansion &&
        event?.reference === boundary && side * (reference - boundary) > 0;
      return note(side, confirmed ? boundary : pivot(trigger, side), confirmed,
        confirmed ? 'Espansione e rottura dopo la compressione' : 'Compressione recente in attesa di espansione e rottura');
    })
];

export const plannedStrategies = Object.freeze([
  { id: 'uno-due-trend', name: 'Uno Due Trend', status: 'awaiting-rules' },
  { id: 'starnuto', name: 'Starnuto', status: 'awaiting-rules' },
  { id: 'structure-flow', name: 'Structure Flow', status: 'awaiting-rules', analysis: true },
  { id: 'opening-pulse', name: 'Opening Pulse', status: 'awaiting-rules', analysis: true }
]);
