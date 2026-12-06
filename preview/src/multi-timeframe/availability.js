const unavailable = new Set(['missing', 'warming', 'degraded']);

export function contextAvailability(snapshot, at) {
  if (!snapshot?.roles || !Number.isFinite(at) || !Number.isFinite(snapshot.observedAt) || snapshot.observedAt > at) {
    return { kind: 'missing', reason: 'Snapshot multi-timeframe assente al momento della decisione' };
  }
  const frames = snapshot.confluence.missing;
  const blocked = frames.map(frame => {
    const entry = snapshot.frames[frame];
    const status = unavailable.has(entry?.data.status) ? entry.data.status : !entry?.context ? 'missing' : null;
    return { frame, status, data: entry?.data };
  }).filter(row => row.status);
  if (blocked.length) {
    const kind = ['missing', 'warming', 'degraded'].find(status => blocked.some(row => row.status === status));
    const labels = { missing: 'Timeframe assente', warming: 'Warm-up insufficiente', degraded: 'Feed degradato' };
    const details = blocked.map(({ frame, status }) => frame + ' ' + labels[status]).join(', ');
    return { kind, reason: details, blocked };
  }
  if (snapshot.confluence.majorConflict) return { kind: 'conflict', reason: 'Conflitto tra i timeframe strutturali' };
  return ['up', 'down'].includes(snapshot.direction) ? { kind: 'valid' } : { kind: 'neutral' };
}
