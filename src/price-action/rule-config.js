const pending = Object.freeze({
  'structure-flow': ['allineamento', 'rottura', 'ritracciamento', 'trigger', 'invalidazione', 'stop', 'target', 'uscita', 'score'],
  'opening-pulse': ['strumenti e calendario', 'trigger', 'buffer e spread', 'invalidazione', 'stop', 'target', 'uscita temporale', 'score']
});

export function studyRuleConfiguration(id, metadata = {}) {
  if (!Object.hasOwn(pending, id)) throw new RangeError('Modulo osservativo sconosciuto');
  return {
    id, schemaVersion: 1, revision: 1, status: 'awaiting-rules',
    source: 'Requisiti preliminari V3.8', reference: typeof metadata.reference === 'string' ? metadata.reference.trim() || null : null,
    pending: [...pending[id]], executionEnabled: false
  };
}
