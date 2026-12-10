import { compareReturns, importedCalendarAt, macroAssessment } from '../institutional/inputs.js';
import { GRACE } from '../market.js';

export const intelligenceModes = Object.freeze({technical:'Solo tecnica',macro:'Tecnica + macro',intermarket:'Tecnica + intermarket',full:'Intelligence completa'});
function known(rows=[],at) {
  let lo=0, hi=rows.length;
  while(lo<hi) {
    const mid=(lo+hi)>>1;
    if(rows[mid].end<=at)lo=mid+1; else hi=mid;
  }
  return rows.slice(Math.max(0,lo-180),lo).filter(bar=>!bar.displayOnly && !bar.provisional &&
    Number.isFinite(bar.c) && Number.isFinite(bar.end) && Math.max(bar.end+GRACE,bar.availableAt??0)<=at);
}

export function intermarketContext(primary, references, at, maxAge = 30 * 60_000) {
  const clean = known(primary,at);
  const markets = Object.entries(references ?? {}).map(([symbol, rows])=>{
    const guide = known(rows,at), lastAt = guide.at(-1)?.end;
    const series = [15,30,60].map(window=>({window,...compareReturns(clean,guide,at,{window,minimum:10})}));
    const [short,,long] = series;
    const unstable = short.status==='ready' && long.status==='ready' && Math.abs(short.correlation - long.correlation) >= .5;
    const ready = at - (lastAt ?? -Infinity) <= maxAge && at - (clean.at(-1)?.end ?? -Infinity) <= maxAge &&
      long.status==='ready' && guide.at(-1)?.end === clean.at(-1)?.end;
    return {symbol,lastAt,series,unstable,ready,
      relativeStrength:ready && long.latestReturns ? long.latestReturns[0]-long.latestReturns[1] : null};
  });
  const ready = markets.filter(row=>row.ready);
  const indices = ready.filter(row=>['USA500','US100','US30','GER40','SPY','QQQ'].includes(row.symbol));
  const outcomes = indices.map(row=>Math.sign(row.series.at(-1).latestReturns?.[1] ?? 0));
  const risk = outcomes.length < 2 ? 'indeterminato' : outcomes.every(n=>n>0) ? 'risk-on' :
    outcomes.every(n=>n<0) ? 'risk-off' : 'misto';
  return {status:ready.length ? 'ready' : 'unavailable',markets,risk,
    score:ready.length ? Math.round(100 * ready.filter(row=>!row.unstable).length/ready.length) : null};
}

export function intelligenceAssessment({mode='technical', historicalCalendar, live, primary, references, instrument, at, score, regime,
  before=15, after=15, requireData=false}={}) {
  if (!Object.hasOwn(intelligenceModes,mode)) throw RangeError('Modalità intelligence non valida');
  const useMacro = ['macro','full'].includes(mode), useIntermarket = ['intermarket','full'].includes(mode);
  const currencies = instrument==='GER40' ? ['USD','EUR'] : ['USD'];
  const liveKnown = live && live.fetchedAt <= at && live.expiresAt >= at ? live : null;
  let macro = importedCalendarAt(historicalCalendar,at);
  if (macro.status!=='ready' && liveKnown?.calendar?.status==='ready' && !currencies.includes('EUR')) {
    macro = {status:'ready',events:liveKnown.calendar.events,source:'BLS'};
  }
  const calendar = useMacro ? macroAssessment(macro,at,{currencies,before,after,required:requireData}) : null;
  const intermarket = useIntermarket ? intermarketContext(primary,references,at) : null;
  const blocked = Boolean(calendar?.blocked || useIntermarket && requireData && (intermarket.status!=='ready' || intermarket.score===0));
  const degraded = Boolean(useMacro && !calendar.available || useIntermarket && intermarket.status!=='ready');
  return {mode,blocked,degraded,calendar,intermarket,
    reason:calendar?.blocked ? calendar.reason : blocked ? 'Serie intermarket sincrone o stabili essenziali assenti' :
      degraded ? 'Contesto opzionale parziale o obsoleto' : 'Contesto utilizzabile',
    scores:{technical:score??null,macro:calendar?.available ? calendar.blocked ? 0 : 100 : null,
      intermarket:intermarket?.score??null,regime:regime==='unknown'||!regime ? null : regime==='range' ? 50 : 100,
      decision:blocked ? 0 : score??null}};
}
