const BLS = 'https://www.bls.gov/schedule/news_release/bls.ics';
const treasuryUrl = year => 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/' +
  year + '/all?type=daily_treasury_yield_curve&field_tdr_date_value=' + year + '&page&_format=csv';
const SERIES=Object.freeze({
  CUSR0000SA0:'CPI USA · indice destagionalizzato', CES0000000001:'Occupazione non agricola USA · migliaia',
  LNS14000000:'Disoccupazione USA · percentuale', WPUFD4:'PPI final demand USA · indice'
});
const BLS_SERIES='https://api.bls.gov/publicAPI/v1/timeseries/data/';
const hour = 3_600_000, day = 24 * hour;
const eastern = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York', dateStyle: 'short', timeStyle: 'medium' });

function eventTime(value, zone) {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(value ?? '');
  if (!match) return NaN;
  const [,y,m,d,h,mi,s,z] = match;
  const iso = y + '-' + m + '-' + d + 'T' + h + ':' + mi + ':' + s;
  const utc = Date.parse(iso + 'Z');
  if (!Number.isFinite(utc) || new Date(utc).toISOString().slice(0,19) !== iso) return NaN;
  if (z) return utc;
  if (!['US-Eastern','America/New_York'].includes(zone)) return NaN;
  const candidates = [utc + 4 * hour, utc + 5 * hour].filter(t => eastern.format(t) === iso.replace('T',' '));
  return candidates.length === 1 ? candidates[0] : NaN;
}

export function parseReleaseSchedule(text, knownAt) {
  if (!text.startsWith('BEGIN:VCALENDAR')) throw Error('BLS non ha restituito un calendario iCalendar');
  const events = new Map();
  for (const match of text.replace(/\r?\n[ \t]/g, '').matchAll(/BEGIN:VEVENT\r?\n([\s\S]*?)END:VEVENT/g)) {
    const row = match[1];
    if (/^STATUS:CANCELLED\s*$/mi.test(row)) continue;
    const [,zone,value] = /^DTSTART(?:;TZID=([^:\r\n]+))?:([^\r\n]+)/m.exec(row) ?? [];
    const scheduledAt = eventTime(value,zone);
    const id = /^UID:([^\r\n]+)/m.exec(row)?.[1];
    const name = /^SUMMARY:([^\r\n]+)/m.exec(row)?.[1].replace(/\\([,;\\])/g,'$1');
    if (!id || !name || !Number.isFinite(scheduledAt)) continue;
    const importance = /^(Consumer Price Index|Producer Price Index|The Employment Situation)\b/i.test(name) ? 'high' : 'medium';
    if (scheduledAt >= knownAt - day && scheduledAt < knownAt + 60 * day) {
      events.set(id,{id,name,scheduledAt,knownAt,country:'USA',currency:'USD',importance,releases:[]});
    }
  }
  if (!events.size) throw Error('Nessuna pubblicazione BLS verificabile nella finestra');
  return [...events.values()].sort((a,b)=>a.scheduledAt-b.scheduledAt);
}

export function parseTreasury(text, knownAt) {
  const lines = text.trim().split(/\r?\n/);
  const fields = lines.shift()?.replaceAll('"','').split(',');
  const two = fields.indexOf('2 Yr'), ten = fields.indexOf('10 Yr');
  if (fields[0] !== 'Date' || two < 0 || ten < 0) throw Error('Intestazione Treasury non valida');
  const rows = new Map();
  for (const line of lines) {
    const values = line.replaceAll('"','').split(',');
    const [,m,d,y] = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(values[0]) ?? [];
    if (!y || !values[two]?.trim() || !values[ten]?.trim()) continue;
    const date = y + '-' + m + '-' + d;
    const t = Date.parse(date + 'T00:00:00Z'), y2 = Number(values[two]), y10 = Number(values[ten]);
    if (Number.isFinite(t) && t <= knownAt && new Date(t).toISOString().startsWith(date) && Number.isFinite(y2) && Number.isFinite(y10)) {
      rows.set(date,{date,knownAt,y2,y10});
    }
  }
  if (!rows.size) throw Error('Rendimenti Treasury assenti');
  return [...rows.values()].sort((a,b)=>b.date.localeCompare(a.date)).slice(0,20);
}

export function parseBlsSeries(text,id,knownAt) {
  const result=JSON.parse(text);
  const series=result.Results?.series?.find(row=>row.seriesID===id);
  if(result.status!=='REQUEST_SUCCEEDED'||!Array.isArray(series?.data)||!Object.hasOwn(SERIES,id))throw Error('Serie BLS indisponibile');
  const rows=series.data.filter(row=>/^M(0[1-9]|1[0-2])$/.test(row.period)&&/^20\d{2}$/.test(row.year)&&
    typeof row.value==='string'&&row.value.trim()&&Number.isFinite(Number(row.value)))
    .map(row=>({period:row.year+'-'+row.period.slice(1),value:Number(row.value)}))
    .filter(row=>row.period<=new Date(knownAt).toISOString().slice(0,7))
    .sort((a,b)=>b.period.localeCompare(a.period)).slice(0,2);
  if(!rows.length)throw Error('Valori mensili BLS assenti');
  return {id,name:SERIES[id],url:BLS_SERIES+id,knownAt,rows};
}
export function macroFeed(fetcher = fetch, clock = Date.now, {observations=true}={}) {
  let cached, inFlight, monthly;
  return async () => {
    if (cached?.expiresAt > clock()) return cached;
    if (inFlight) return inFlight;
    const read = async url => {
      const response = await fetcher(url,{signal:AbortSignal.timeout(7000),redirect:'error'});
      if (!response.ok) throw Error('HTTP ' + response.status);
      const body = await response.text();
      if (body.length > 2_000_000) throw Error('Risposta troppo estesa');
      return body;
    };
    inFlight = (async () => {
      const started = clock(), year = new Date(started).getUTCFullYear();
      const monthlies = !observations || monthly?.until > started ? null : Promise.allSettled(
        Object.keys(SERIES).map(id=>read(BLS_SERIES+id).then(body=>parseBlsSeries(body,id,clock())))
      );
      const results = await Promise.allSettled([
        read(BLS).then(body=>parseReleaseSchedule(body,clock())),
        read(treasuryUrl(year)).then(body=>parseTreasury(body,clock()))
      ]);
      if(monthlies) {
        const rows=(await monthlies).flatMap(row=>row.status==='fulfilled'?[row.value]:[]);
        monthly={status:rows.length===4?'ready':rows.length?'partial':'unavailable',rows,
          until:clock()+(rows.length===4?6*hour:10*60_000)};
      }
      const fetchedAt = clock(), expiresAt = fetchedAt + (results.every(r=>r.status==='fulfilled') ? 10 : 1) * 60_000;
      const source = (result,url,key) => result.status==='fulfilled' ? {status:'ready',url,[key]:result.value} :
        {status:'unavailable',url,[key]:[]};
      cached = {fetchedAt,expiresAt,calendar:source(results[0],BLS,'events'),treasury:source(results[1],treasuryUrl(year),'rows'),
        indicators:monthly??{status:'unavailable',rows:[]}};
      return cached;
    })().finally(()=>{inFlight=null;});
    return inFlight;
  };
}
