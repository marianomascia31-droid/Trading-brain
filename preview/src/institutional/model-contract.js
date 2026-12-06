export const MODEL_SCHEMA = Object.freeze({ version: 'fusion-features/1', features: ['natr', 'momentum', 'displacement', 'equilibriumDistance', 'costToStop', 'correlation'] });

export function modelFeatures({ instrument, frame, observedAt, horizonBars, inputs }) {
  if (!(Number.isFinite(observedAt) && Number.isInteger(horizonBars) && horizonBars > 0 && horizonBars <= 500)) throw RangeError('Orizzonte del modello non valido');
  const features = Object.fromEntries(MODEL_SCHEMA.features.map(key => {
    const input = inputs?.[key];
    return [key, input && Number.isFinite(input.value) && Number.isFinite(input.availableAt) && input.availableAt <= observedAt ? input.value : null];
  }));
  return { schema: MODEL_SCHEMA.version, instrument, frame, observedAt, horizonBars, features };
}

export function modelResult(input, prediction) {
  if (!prediction || prediction.schema !== input.schema || prediction.observedAt !== input.observedAt ||
      prediction.horizonBars !== input.horizonBars || typeof prediction.version !== 'string' ||
      !Number.isFinite(prediction.score)) return { status: 'unavailable' };
  // No trading integration or probability presentation. Calibration is evaluated offline on disjoint data.
  return { status: 'research', score: prediction.score, modelVersion: prediction.version, horizonBars: input.horizonBars };
}
