"""Normalizza l'export Trading Brain senza modificare le candele del provider."""
import csv, json, sys, datetime, subprocess, hashlib
from pathlib import Path
if len(sys.argv)!=4 or sys.argv[3] not in ('development','prospective'):
    sys.exit('Uso: python scripts/compare408.py storico.csv calendario.json development|prospective')
data=Path(sys.argv[1])
calendar=json.loads(Path(sys.argv[2]).read_text())
rows={key:[] for key in ['H1','M15','M5']}
def utc(value):
    dt=datetime.datetime.fromisoformat(value.replace('Z','+00:00'))
    if dt.tzinfo is None: raise ValueError('Manca il fuso orario')
    return int(dt.timestamp()*1000)
dev=sys.argv[3]=='development'
start=utc('2026-11-29T23:00:00Z' if dev else '2027-01-01T00:00:00Z')
with data.open(encoding='utf-8-sig') as file:
    for r in csv.DictReader(file):
        f=r['timeframe']
        if f not in rows or r['record'] not in ['input','exclusion'] or not r['open']: continue
        if not (r['source'].startswith('cTrader') and r['origin']=='native' and r['symbol']=='XAU/USD'):
            raise ValueError('Richiesti dati nativi cTrader XAU/USD')
        t,end=utc(r['timestamp']),utc(r['end_utc'])
        if not dev and t<start: raise ValueError('Campione precedente al periodo prospettico')
        bar=dict(t=t,end=end,availableAt=utc(r['available_at']) if r['available_at'] else end+60000,
                 sourceAt=utc(r['provider_timestamp']) if r['provider_timestamp'] else None,
                 volume=float(r['volume'] or 0),o=float(r['open']),h=float(r['high']),l=float(r['low']),c=float(r['close']))
        rows[f].append(bar)
for bars in rows.values():
    if not bars: raise ValueError('Timeframe assente')
    bars.sort(key=lambda b:b['t'])
    if len(set(b['t'] for b in bars))!=len(bars): raise ValueError('Timestamp duplicato')
payload=dict(rows=rows,calendar=calendar,start=start,sample=sys.argv[3],sha256=hashlib.sha256(data.read_bytes()).hexdigest())
subprocess.run(['node',str(Path(__file__).with_suffix('.mjs'))],input=json.dumps(payload),text=True,check=True)
