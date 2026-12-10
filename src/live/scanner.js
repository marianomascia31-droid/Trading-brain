import { isMomentum, requiresMomentumGuide } from '../momentum/variants.js';
import { strategyLabel } from '../strategies/names.js';
import { isPriceStudy } from '../price-action/modules.js';
import { expectedTrigger } from '../decision-diagnostics.js';
import { marketContext } from '../intelligence/context.js';
import { instrumentFor, seriesKey } from '../market.js';
import { dataStatus } from '../multi-timeframe/data.js';
import { baseline, strongest } from '../strategy.js';
import { evaluateDecision } from '../strategies/decision.js';

export function radarObservation(snapshot, previous, options) {
  const observedAt = snapshot?.observedAt;
  const frame = snapshot?.roles.trigger ?? snapshot?.roles.setup;
  const trigger = snapshot?.frames[frame]?.data;
  if (trigger?.status !== 'ready' || previous?.frame === frame && previous.candleCloseAt >= trigger.lastCloseAt) return null;
  const result = evaluateDecision(snapshot, { ...options, at: observedAt, previous });
  return { ...result, frame, observedAt, candleCloseAt: trigger.lastCloseAt, direction: snapshot.direction,
    regime: snapshot.frames[snapshot.roles.structure]?.context?.regime ?? null };
}

export function baselineObservation(history, threshold, entryIssue) {
  const result = baseline.evaluate(history);
  if (!result) return null;
  const choice = strongest(result);
  return { score: choice.score, reason: choice.score < threshold ? 'Score tecnico sotto la soglia Baseline' :
    entryIssue?.(choice, result) ?? 'Soglia tecnica raggiunta; operatività soggetta ai controlli del motore' };
}

export function describeScanner(root, id, frame, radarFrame, experimental, asOf, entryAllowed = true) {
  const instrument = instrumentFor(id);
  const archive = root.multiTimeframe?.[id];
  const momentum = isMomentum(root.decisionMode);
  if (root.decisionMode === 'momentum-scalping') radarFrame = 'M5';
  else if (momentum && !requiresMomentumGuide(root.decisionMode)) radarFrame = frame;
  const trigger = experimental || momentum ? radarFrame : frame;
  const now = Math.max(asOf, archive?.asOf ?? 0);
  const data = archive ? dataStatus(archive, trigger, now) : null;
  const display = archive?.series[trigger]?.display?.at(-1);
  const observation = root.radar?.[id];
  const radarData = archive ? dataStatus(archive, radarFrame, now) : null;
  const radar = observation && radarData?.status === 'ready' &&
    observation.candleCloseAt === radarData.lastCloseAt ? observation : null;
  const structuralFrame = archive && [root.multiRoles?.[root.multiProfile ?? 'intraday']?.structure,
    (root.multiProfile ?? 'intraday') === 'intraday' ? 'H4' : 'H1', trigger]
    .find(key => key && archive.series[key] && dataStatus(archive, key, now).status === 'ready');
  const fallback = !radar && structuralFrame ? marketContext(archive.series[structuralFrame].intelligence, { asOf: now }) : null;
  const position = root.positions[id];
  const mark = root.signals.findLast(mark => mark.instrument === id);
  const decision = isPriceStudy(root.decisionMode) ? null : experimental || momentum ? root.decisions?.[id] ?? (momentum ? radar : null) : root.baselineScan?.[seriesKey(id, frame)];
  const decisionCurrent = decision && data?.lastCloseAt === decision.candleCloseAt ? decision : null;
  const study = isPriceStudy(root.decisionMode);
  const compatible = study ? [] : radar?.strategies.filter(row => row.compatible).map(row => strategyLabel(row.id, row.name)) ?? [];
  if (momentum && data?.status === 'ready') compatible.unshift(strategyLabel(root.decisionMode));
  if (!study && !experimental && !momentum && data?.status === 'ready') compatible.unshift(strategyLabel(root.decisionMode ?? 'baseline'));
  const markCurrent = mark && (position?.id === mark.positionId ||
    mark.type === 'CLOSE' && mark.frame === trigger && mark.candleCloseAt === data?.lastCloseAt);
  const price = data?.lastPrice ?? display?.c ?? null;
  const latest = data?.lastCloseAt ?? display?.sourceAt ?? display?.t ?? null;
  return { instrument, price, priceAt: latest, displayOnly: data?.lastPrice == null && Boolean(display), dataStatus: data?.status ?? 'missing', freshness: data?.message ?? 'In attesa di dati',
    ageMs: latest == null ? null : Math.max(0, now - latest), direction: radar?.direction ?? fallback?.structure.external.direction ?? null, regime: radar?.regime ?? fallback?.regime ?? null,
    compatible, trace: radar?.strategies ?? [],
    candidates: radar?.candidates ?? [], analyticalSetup: radar?.state === 'confirmed' ? radar.setup : null, trigger: radarFrame,
    next: expectedTrigger(instrument, radarFrame, radarData?.lastCloseAt, now),
    state: markCurrent ? mark.type : study ? 'WAIT' : (radar?.state === 'forming' || !data || data.status === 'warming' || data.status === 'missing' || !root.config.enabled || !entryAllowed) ? 'WAIT' : 'NO TRADE',
    score: markCurrent && mark.score != null ? mark.score : decisionCurrent?.setup?.score ?? decisionCurrent?.score ?? radar?.setup?.score ?? null,
    reason: study && !position ? 'Modulo di sola analisi · regole operative da validare' : data?.status !== 'ready' ? data?.message ?? 'Feed in attesa' : position?.capitalReason ??
      (!root.config.enabled && !position ? 'Nuovi ingressi OFF' :
        !entryAllowed && !position ? 'Solo monitoraggio · ingressi scanner disattivati' :
          decisionCurrent?.reason ?? radar?.reason ?? 'In attesa di un nuovo trigger'),
    position, lastSignal: mark ?? null };
}
