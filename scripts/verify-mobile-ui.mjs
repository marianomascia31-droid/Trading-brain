import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';

import { createBrokerServer, readSettings } from '../broker/server.js';

const terminalOnly = process.env.TERMINAL_ONLY === '1';
const collaudoOnly = process.env.COLLAUDO_ONLY === '1';
const realNow = Date.now.bind(Date);
let testOffset = 0, terminalBid = 2300.5;
if (terminalOnly) Date.now = () => realNow() + testOffset;
const output = fileURLToPath(new URL('../artifacts/android-ui-404/', import.meta.url));
await mkdir(output, { recursive: true });
const port = Number(process.env.TB_TEST_PORT ?? 28772);
const origin = 'http://127.0.0.1:' + port;
const settings = readSettings({ CTRADER_APP_ORIGIN: origin, CTRADER_CLIENT_ID:'fixture',CTRADER_CLIENT_SECRET:'fixture-private',CTRADER_DEMO_ACCOUNTS:'101' });
let calendarReady = true, fxPages = 0;
let selected = null, historyCalls = 0, releaseM15, m15Pending = false, outage = false;
const m15Gate = new Promise(resolve => { releaseM15 = resolve; });
const sizes = {M1:60000,M5:300000,M15:900000,H1:3600000,H4:14400000,D1:86400000};
const spec = {quoteCurrency:'USD',commission:{type:'USD_PER_LOT',rawRate:300000000,minRaw:0},digits:2,contractSize:100,minLot:0.01,lotStep:0.01,tickSize:0.01,accountLeverage:20,calendar:{zone:'UTC',schedule:[{from:0,to:604800}],holidays:[]}};
const server = createBrokerServer(settings, {
  fetcher: () => Response.json({accessToken:'fixture-token', refreshToken:'fixture-refresh',expiresIn:1000}),
  sessionFactory: () => ({
    async select(id) { selected = id; },
    status() {
      const now = Date.now();
      if (outage) return { connected: false, selected, error: 'Interruzione demo di prova' };
      return { connected:true, selected, accounts:[{id:101,broker:'Demo fixture'}], symbols:selected ? {'XAU/USD':calendarReady ? spec : { ...spec, calendar: null,
          calendarInfo: { status: 'invalid', detail: 'Fuso delle sessioni non riconosciuto' } }} : {},
        fx:{USD:{rate:0.87,at:now,pair:'EURUSD'}}, historyBudget: { usedMinute: historyCalls, pending: 1, spacingMs: 250 }, quotes:selected ? {'XAU/USD':{bid:terminalOnly?terminalBid:2300.01,ask:terminalOnly?terminalBid+.2:2300.21,spread:0.20,latencyMs:5,at:now}} : {}, account:selected ? {balance:1000,equity:999,currency:'EUR'} : null };
    },
    async history(symbol,frame,before,from,limit,account) {
      if (frame === 'M15' && !m15Pending) { m15Pending = true; await m15Gate; }
      assert.equal(symbol,'XAU/USD'); assert.equal(account,101);
      historyCalls++;
      const step = sizes[frame];
      const last = Math.floor((before-1)/step)*step;
      return {more: from != null && last-(Math.min(1499,limit)-1)*step > from, bars:Array.from({length:Math.min(1499,limit)},(_,i)=> {
        const t=last-(Math.min(1499,limit)-1-i)*step;
        const level=(process.env.PRESETS_ONLY || terminalOnly) ? 2300 : 2300+Math.sin(t/step/13)*14+Math.cos(t/step/4)*4;
        const o=(process.env.PRESETS_ONLY || terminalOnly) ? 2300 : level+Math.sin(t/step)*1.5;
        const c=(process.env.PRESETS_ONLY || terminalOnly) ? 2300.5 : level-Math.cos(t/step)*1.3;
        return {t,sourceAt:t,end:t+step,o,h:Math.max(o,c)+.8,l:Math.min(o,c)-.8,c};
      }).filter(bar=>from == null || bar.t>=from)};
    },
    portfolio(account) {
      assert.equal(account, 101);
      return { positions: [], orders: [], exits: [], usedMargin: 0, at: Date.now(), currency: 'EUR' };
    },
    specification() { return spec; },
    async conversionHistory(currency,before,from,limit,account) {
      assert.equal(currency,'USD'); assert.equal(account,101);
      const step=sizes.D1;
      const bars=[];
      for(let t=Math.ceil(from/step)*step;t<before;t+=step) bars.push({t,sourceAt:t,end:t+step,o:1.15,h:1.16,l:1.14,c:1.15});
      fxPages++;
      if (fxPages === 2) {
        await wait(1250);
        const t = before;
        const repeated = {t,sourceAt:t,end:t+step,o:1.15,h:1.16,l:1.14,c:1.15};
        return {bars:[repeated,repeated],hasMore:true,pair:'EURUSD',inverse:true,calendar:spec.calendar};
      }
      return {bars:bars.slice(-3).reverse(),more:bars.length>3,pair:'EURUSD',inverse:true,calendar:spec.calendar};
    }, close() {}
  })
});
server.listen(port,'127.0.0.1');
await new Promise(r=>server.once('listening',r));
const oauth = await fetch(origin+'/api/broker/connect',{method:'POST',headers:{Origin:origin}});
const link = new URL((await oauth.json()).authorize);
const oauthCookie = oauth.headers.getSetCookie()[0].split(';')[0];
const callback = await fetch(origin+'/api/broker/callback?code=fixture&state='+link.searchParams.get('state'),{
   redirect:'manual',headers:{Cookie:oauthCookie}
});
assert.equal(callback.headers.get('location'),'/?broker=connected');
const credential = callback.headers.getSetCookie().find(s=>s.startsWith('tb_broker=')).split(';')[0].split('=')[1];

const path = await mkdtemp(join(tmpdir(), 'tb31-chromium-'));
const chrome = spawn('chromium', [
  '--headless', '--ignore-certificate-errors', '--disable-gpu', '--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking',
  '--user-data-dir=' + path, '--remote-debugging-port=0', 'about:blank'
], { stdio: ['ignore', 'ignore', 'ignore'] });
let ws;
try {
  let tab;
  for (let i = 0; i < 80 && !tab; i++) {
    await wait(100);
    try {
      const port = (await readFile(join(path, 'DevToolsActivePort'), 'utf8')).split('\n')[0];
      tab = (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json())[0];
    } catch {}
  }
  assert.ok(tab, 'Chromium debugging endpoint');
  ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise(resolve => ws.addEventListener('open', resolve, { once: true }));
  const pending = new Map(), exceptions = [];
  let serial = 0;
  ws.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === 'Runtime.exceptionThrown') {
      exceptions.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    }
    const handler = pending.get(message.id);
    if (handler) {
      pending.delete(message.id);
      if (message.error) handler.reject(message.error);
      else handler.resolve(message.result);
    }
  });
  function cmd(method, params = {}) {
    const id = ++serial;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await cmd('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }
  async function until(expression) {
    for (let i = 0; i < 3300; i++) {
      assert.deepEqual(exceptions, []);
      if (await evaluate(expression)) return;
      await wait(100);
    }
    throw new Error('Condition failed: ' + expression + ' · ' + await evaluate("document.body.innerText"));
  }
  await cmd('Runtime.enable');
  await cmd('Page.enable');
  if (terminalOnly) await cmd('Page.addScriptToEvaluateOnNewDocument', { source: "window.testOffset = 0; const realClock = Date.now.bind(Date); Date.now = () => realClock() + window.testOffset;" });
  await cmd('Emulation.setDeviceMetricsOverride', { mobile: true, width: 390, height: 844, deviceScaleFactor: 2 });
  await cmd('Network.enable');
  await cmd('Network.setCookie',{url:origin,name:'tb_broker',value:credential,httpOnly:true,sameSite:'Lax',path:'/'});
  await cmd('Page.navigate', { url: origin+'/' });
  await until("typeof window.tradingBrainBack === 'function' && !document.getElementById('view-home').hidden");
  const screenshot=async (name)=> {
    const {data}=await cmd('Page.captureScreenshot',{format:'png'});
    await writeFile(join(output,name+'.png'),Buffer.from(data,'base64'));
  };
  const walk=async route=> {
    await evaluate("window.dispatchEvent(new CustomEvent('trading-brain-route',{detail:"+JSON.stringify(route)+"}))");
    const id=['backtest','replay'].includes(route)?'simulation':route==='chart'?'live-workspace':'view-'+route;
    await until("!document.getElementById("+JSON.stringify(id)+").hidden");
  };
  if(!process.env.PRESETS_ONLY) await screenshot('01-dashboard-390');
  await walk('connection');
  await until("!!navigator.serviceWorker.controller");
  calendarReady = true;
  releaseM15();
  await until("document.getElementById('broker-account').options.length===2");
  await evaluate("document.getElementById('broker-account').value='101';document.getElementById('broker-account').dispatchEvent(new Event('change'))");
  await until("document.getElementById('broker-state').textContent.includes('sola lettura')");
  await evaluate("document.getElementById('broker-source').value='ctrader';document.getElementById('broker-source').dispatchEvent(new Event('change'))");
  await until("document.getElementById('app-connection').textContent.includes('cTrader')");

  if (collaudoOnly) {
    await walk('home');
    await until("document.getElementById('demo-facts').textContent.includes('Equity')");
    await evaluate(`(() => {
      const fetchBroker = window.fetch;
      const id = 'collaudo-fixture-405';
      window.writes = 0;
      window.fetch = async (path,options) => {
        const action = String(path).split('/api/broker/demo-')[1];
        if (!action) return fetchBroker(path,options);
        const data = options?.body ? JSON.parse(options.body) : {};
        if (action==='control') return Response.json({configured:true,permitted:true,account:101,orders:[]});
        if (action==='collaudo-preview') return Response.json({id,symbol:data.symbol,side:data.side,
          volumeUnits:1,reference:2300,stop:2299,target:2301,margin:15,cash:2,expiresAt:Date.now()+60000});
        if (action==='order' && data.confirmCollaudo===true && data.id===id) { window.writes++; return Response.json({status:'accepted'}); }
        if (action==='collaudo-close' && data.confirmClose===true && data.id===id) { window.writes++; return Response.json({status:'accepted'}); }
        if (action==='collaudo-result') return Response.json(window.writes===2 ?
          {state:'closed',positionId:555,net:.55,gross:1.2,swap:-.1,commission:.5,conversionFee:.05,opening:{status:'accepted'}} :
          {state:'open',positionId:555,volumeUnits:1,entry:2300,stop:2299,target:2301,opening:{status:'accepted'}});
        throw Error('Richiesta inattesa: '+action);
      };
    })()`);
    await evaluate("document.getElementById('demo-collaudo').click()");
    await until("document.getElementById('demo-collaudo-status').textContent.includes('verificato')");
    await evaluate("const form=document.getElementById('demo-collaudo-form'); form.elements.side.value='BUY'; form.requestSubmit()");
    await until("document.getElementById('demo-collaudo-status').textContent.includes('margine')");
    await evaluate("document.querySelector('#demo-collaudo-actions button').click()");
    assert.equal(await evaluate('window.writes'),0);
    await evaluate("document.getElementById('demo-confirm-yes').click()");
    await until("document.getElementById('demo-collaudo-status').textContent.includes('Posizione broker 555')");
    await evaluate("[...document.querySelectorAll('#demo-collaudo-actions button')].find(x=>x.textContent==='Chiudi collaudo').click()");
    assert.equal(await evaluate('window.writes'),1);
    await evaluate("document.getElementById('demo-confirm-yes').click()");
    await until("document.getElementById('demo-collaudo-status').textContent.includes('P&L netto')");
    assert.equal(await evaluate('window.writes'),2);
    assert.deepEqual(exceptions, []);
    console.log('Collaudo UI Chromium: preventivo, doppia conferma, posizione e P&L.');
  }

  if (!collaudoOnly) {
  if (!terminalOnly && !process.env.PRESETS_ONLY) {
    await walk('home');
    await until("document.getElementById('demo-facts').textContent.includes('Equity')");
    await evaluate("document.getElementById('demo-start').click()");
    await until("document.getElementById('demo-assistant').textContent.includes('solo segnali')");
    await evaluate("document.getElementById('demo-stop').click()");
    await until("document.getElementById('demo-assistant').textContent.includes('fermo')");
    await evaluate("document.getElementById('demo-mode').value='automatic';document.getElementById('demo-start').click()");
    assert.ok(await evaluate("document.getElementById('demo-confirm').open"));
    await evaluate("window.tradingBrainBack();document.getElementById('demo-mode').value='signals'");
    assert.ok(await evaluate("!document.getElementById('demo-confirm').open"));
    await screenshot('pepperstone-dashboard-390');
  }
  if (terminalOnly) {
    await evaluate(`(async () => {
      const { createBrowserPlatform } = await import('./src/platform.js');
      const { configurePaperCapital } = await import('./src/capital/paper.js');
      const storage = await createBrowserPlatform('standalone').openBrokerState(101);
      await storage.update(root => {
        configurePaperCapital(root,true,{ initial:1000, cashRisk:20, mode:'cash', marginLimitPercent:50,
          brokers:{'XAU/USD':{ leverage:20, contractSize:100, minLot:.01, lotStep:.01, tickSize:.01, quoteToEur:.87,
            commissionPerLot:3, slippageTicks:1 }} });
        root.alertPreferences = {local:false,types:['entry','buy','close','stop','target','invalidated']};
      });
      window.terminalRead = key => storage.read().then(root => key === 'position' ? root.positions['XAU/USD'] :
        key === 'trades' ? root.paperCapital.book.trades : key === 'events' ? root.liveAlerts?.events : root.series['XAU/USD|M5']?.history.length);
      return true;
    })()`);
    await walk('terminal');
    await evaluate(`document.getElementById('strategy-json').value = JSON.stringify({
      schema:'trading-brain.strategy/1',id:'ui-terminal',version:1,name:'Collaudo terminale',frame:'M5',
      entry:{buy:{op:'gt',args:[{op:'field',field:'close'},2300]},sell:false},exit:{buy:false,sell:false},
      risk:{stopAtr:2,targetR:3,minimumRR:1,targets:[.5,1],fractions:[.5,.5],breakEvenR:1}
    });document.getElementById('builder-save').click()`);
    await until("document.getElementById('builder-version').value === 'ui-terminal@1'");
    await evaluate("document.getElementById('terminal-assign').click()");
    await until("document.getElementById('terminal-assignments').textContent.includes('Collaudo terminale')");
    await evaluate("document.getElementById('terminal-mode').value='paper';document.getElementById('terminal-start').click()");
    await until("document.getElementById('terminal-status').textContent.includes('esecuzioni soltanto virtuali')");
    await until("window.terminalRead('M5').then(n => n >= 44)");
    assert.equal(await evaluate("window.terminalRead('position')"), undefined);
    await screenshot('builder-390');
    await wait(1000);
    testOffset = 360_000;
    await evaluate("window.testOffset=360000");
    await walk('scanner');
    await walk('monitor');
    await until("window.terminalRead('position').then(p=>p?.status==='open' && p?.capitalPlan?.lots > 0)");
    const trade = await evaluate("window.terminalRead('position')");
    assert.ok(trade.capitalPlan.entryPrice >= terminalBid + .2);
    assert.ok(trade.entry.at > trade.signalAt);
    await until("document.getElementById('trade-monitor').textContent.includes('Prezzo osservato')");
    await screenshot('trade-390');
    terminalBid = trade.profit.targets[0]+.05;
    await until("window.terminalRead('position').then(p=>p?.profit?.fills?.length === 1)");
    terminalBid = trade.target+.05;
    await until("window.terminalRead('trades').then(rows=>rows.length === 1 && rows[0].reason === 'TARGET' && rows[0].net > 0)");
    const alerts = await evaluate("window.terminalRead('events')");
    assert.ok(alerts.some(item => item.type === 'entry' && item.positionId === trade.id));
    assert.ok(alerts.some(item => item.type === 'target' && item.positionId === trade.id));
    await walk('journal');
    await until("document.getElementById('journal-trades').textContent.includes('XAU/USD')");
    await screenshot('risultati-390');
    await evaluate(`window.paperExport = null; window.makeUrl = URL.createObjectURL;
      URL.createObjectURL = blob => { if(blob.type.startsWith('text/csv')) window.paperExport=blob.text(); return window.makeUrl(blob); };
      HTMLAnchorElement.prototype.click = function(){};document.getElementById('journal-export').click();`);
    assert.match(await evaluate('window.paperExport'), /Paper live.*custom:ui-terminal@1/);
    await walk('terminal');
    await evaluate("document.getElementById('terminal-stop').click()");
    await until("document.getElementById('terminal-status').textContent.includes('Assistente fermo')");
    await evaluate("Array.from(document.querySelectorAll('#terminal-assignments button')).find(e=>e.textContent==='Rimuovi assegnazione').click()");
    await until("document.getElementById('terminal-assignments').textContent.includes('Nessun mercato assegnato')");
    await evaluate("document.getElementById('builder-version').value='catalogue';document.getElementById('builder-version').onchange();document.getElementById('terminal-timeframe').value='M15';document.getElementById('terminal-assign').click()");
    await until("document.getElementById('terminal-assignments').textContent.includes('Core Momentum')");
    await evaluate("document.getElementById('terminal-start').click()");
    await until("document.getElementById('terminal-status').textContent.includes('esecuzioni soltanto virtuali')");
    await wait(1500);
    testOffset=1_320_000;
    await evaluate("window.testOffset=1320000");
    await walk('scanner');
    await walk('terminal');
    await until("document.getElementById('terminal-assignments').textContent.includes('NO TRADE')");
    assert.equal(await evaluate("window.terminalRead('trades').then(rows=>rows.length)"),1);
    assert.deepEqual(exceptions, []);
    console.log('Builder → warm-up → BUY paper con quote → TP1 → TP finale → registro CSV · decisione NO TRADE del catalogo · gateway fixture.');
  } else {
  if(!process.env.PRESETS_ONLY){
    for(const width of [320,360,375,390,412,430,480,844]){
      await cmd('Emulation.setDeviceMetricsOverride',{mobile:true,width,height:width===844?390:780,deviceScaleFactor:1});
      for(const scale of width===320||width===390||width===844?[100,135]:[100]){
        await evaluate("document.documentElement.style.fontSize='"+scale+"%'");
        for(const view of ['home','scanner','chart','signals','more','intelligence-menu','strategy-menu','operation-menu','system-menu',
          'analysis','macro','research','catalog','monitor','journal','terminal','capital','execution','profiles','connection','notifications','diagnostics','settings','decisions','backtest','replay']){
          await walk(view);
          const layout=await evaluate(`JSON.stringify((()=>{
            const surface=[...document.querySelectorAll('#app-page > section, #live-workspace')].find(el=>!el.hidden);
            const buttons=[...document.querySelectorAll('#app-mode button')];
            const fits=buttons.every(button=>{const r=button.getBoundingClientRect();return r.height>=44&&r.left>=0&&r.right<=innerWidth+.8&&r.bottom<=innerHeight+.8;});
            const culprit=[...surface.querySelectorAll('*')].filter(el=>el.getClientRects().length&&el.getBoundingClientRect().right>innerWidth+2).slice(0,4)
              .map(el=>el.outerHTML.slice(0,125));
            return {root:document.documentElement.scrollWidth,surface:surface.scrollWidth,client:surface.clientWidth,inner:innerWidth,fits,count:buttons.length,culprit};
          })())`);
          const {root,surface,client,inner,fits,count}=JSON.parse(layout);
          assert.ok(count===5&&fits&&root<=inner+1&&surface<=client+1,`${width} / ${scale} / ${view} · ${layout}`);
        }
        console.log('Layout',width,scale,'schermate e 5 destinazioni visibili');
      }
    }
    await evaluate("document.documentElement.style.fontSize='100%'");
    await cmd('Emulation.setDeviceMetricsOverride',{mobile:true,width:390,height:844,deviceScaleFactor:2});
    await walk('home'); await screenshot('01-dashboard-390');
    await evaluate("document.getElementById('app-menu').click()");
    assert.ok(await evaluate("document.getElementById('main-drawer').open"));
    await screenshot('02-drawer-390');
    await evaluate("Array.from(document.querySelectorAll('#drawer-groups summary')).find(e=>e.textContent==='Strategie').click()");
    await screenshot('03-drawer-strategie-390');
    await evaluate("document.querySelector('#drawer-groups [data-route=catalog]:not([data-target])').click()");
    assert.ok(await evaluate("document.getElementById('view-catalog').hidden===false && !document.getElementById('main-drawer').open"));
    await screenshot('03-strategie-390');
    await evaluate("document.getElementById('app-menu').click(); window.tradingBrainBack()");
    assert.ok(await evaluate("!document.getElementById('main-drawer').open"));
    await walk('chart');
    await until("document.getElementById('name').textContent==='Oro' && !!document.getElementById('last').textContent");
    await until("document.getElementById('chart-empty').hidden");
    await screenshot('04-grafico-390');
    await evaluate("document.getElementById('menu').click()");
    assert.ok(await evaluate("document.getElementById('instrument-sheet').open"));
    await evaluate("document.getElementById('instrument-search').value='Oro';document.getElementById('instrument-search').dispatchEvent(new Event('input'))");
    assert.ok(await evaluate("document.querySelectorAll('#instrument-list .instrument-row').length===1"));
    await screenshot('04-selettore-strumenti-390');
    await evaluate("document.querySelector('#instrument-list .instrument-row button').click()");
    await evaluate("document.querySelector('#tfs [data-frame=M1]').click()");
    assert.ok(await evaluate("document.getElementById('sub').textContent.includes('M1 · Solo grafico')"));
    await evaluate("document.querySelector('#tfs [data-frame=M5]').click()");
    await evaluate("document.querySelector('#chart-statusbar [data-sheet=strategy-sheet]').click()");
    await screenshot('04-selettore-strategie-390');
    await evaluate("window.tradingBrainBack()");

    await evaluate("document.querySelector('[data-sheet=drawing-sheet]').click()");
    await until("document.getElementById('drawing-sheet').open");
    await screenshot('05-disegni-390');
    await evaluate("document.querySelector('[data-t=line]').click()");
    assert.ok(await evaluate("document.querySelector('[data-t=line]').classList.contains('on')"));
    await evaluate("window.tradingBrainBack()");
    assert.ok(await evaluate("!document.getElementById('drawing-sheet').open"));
    for(const action of ['in','out','left','right','undo','latest']) await evaluate("document.querySelector('#live-workspace [data-chart="+action+"]').click()");
    await evaluate("document.getElementById('chart-full').click()");
    await cmd('Emulation.setDeviceMetricsOverride',{mobile:true,width:844,height:390,deviceScaleFactor:1});
    await wait(200);
    assert.ok(await evaluate("document.getElementById('chart-full').getBoundingClientRect().bottom<=innerHeight+1"));
    await screenshot('06-grafico-orizzontale');
    assert.ok(await evaluate("document.body.classList.contains('chart-expanded') && document.getElementById('app-mode').clientHeight===0"));
    await evaluate("window.tradingBrainBack()");
    assert.ok(await evaluate("!document.body.classList.contains('chart-expanded')"));
    await cmd('Emulation.setDeviceMetricsOverride',{mobile:true,width:320,height:780,deviceScaleFactor:2});
    await walk('backtest');await screenshot('07-strategy-lab-320');
    await walk('settings');
    await evaluate("document.querySelector('#shortcut-settings [value=journal]').click();document.querySelector('#shortcut-settings [value=backtest]').click()");
    assert.ok(await evaluate("document.querySelector('#app-mode [data-mode=backtest]') && !document.querySelector('#app-mode [data-mode=journal]')"));
    await evaluate("document.querySelector('#shortcut-settings [value=backtest]').click();document.querySelector('#shortcut-settings [value=journal]').click()");
    assert.ok(await evaluate("document.querySelector('#app-mode [data-mode=journal]')"));
    await evaluate(`(async () => {
      const {createBrowserPlatform}=await import('./src/platform.js');
      const store=await createBrowserPlatform('standalone').openBrokerState(101);
      await store.update(root=>{
        root.signals.push({ id:'fixture-ui-signal', positionId:'fixture-ui-position', instrument:'XAU/USD',
          type:'BUY', direction:1, frame:'M5', score:82, reference:2300, observedAt:Date.now()-400000,
          strategyVersion:'fixture', contributions:[], reason:'Esempio del collaudo con fixture',
          manual:{ stop:2290,target:2320,ratio:2,brokerName:'XAUUSD',targets:[2310,2315,2320] }
        });
      });
      return true;
    })()`);
    await cmd('Page.reload');
    await until("typeof window.tradingBrainBack === 'function' && document.getElementById('app-connection').textContent.includes('cTrader')");

    await walk('connection');await screenshot('08-connessione-320');
    await walk('signals');
    await until("document.getElementById('professional-signals').textContent.includes('Segnale scaduto')");
    assert.ok(await evaluate("!document.getElementById('professional-signals').textContent.includes('Apri cTrader')"));
    await evaluate("document.querySelector('#professional-signals summary').click()");
    await screenshot('09-segnali-320');
    await walk('scanner');await screenshot('10-mercati-320');
    await evaluate("document.getElementById('monitor-stop').click()");
    await until("document.getElementById('monitor-state').textContent.includes('Scanner sospeso')");
    await evaluate("document.getElementById('monitor-start').click()");
    await until("!document.getElementById('monitor-stop').disabled");
    await walk('notifications');await screenshot('11-notifiche-320');
    await walk('monitor');
    await until("document.getElementById('broker-portfolio').textContent.includes('Ordini pendenti')");
    await walk('profiles');
    await evaluate("document.getElementById('profile-button').click()");
    assert.ok(await evaluate("document.getElementById('profile-settings').open"));
    await evaluate("window.tradingBrainBack()");
    await walk('capital');
    await screenshot('12-capitale-320');
    await evaluate("document.getElementById('capital-edit').click()");
    assert.ok(await evaluate("document.getElementById('paper-capital').open"));
    await evaluate("document.getElementById('paper-close').click()");
    assert.ok(await evaluate("!document.getElementById('paper-capital').open"));
    await walk('monitor');
    await evaluate("document.getElementById('monitor-ledger').click()");
    assert.ok(await evaluate("document.getElementById('ledger').open"));
    await evaluate("window.tradingBrainBack()");
    await walk('settings');
    await evaluate("document.getElementById('theme-choice').value='light';document.getElementById('theme-choice').dispatchEvent(new Event('change'))");
    assert.equal(await evaluate("localStorage.getItem('trading-brain-theme')"),'light');
    await evaluate("document.getElementById('theme-choice').value='dark';document.getElementById('theme-choice').dispatchEvent(new Event('change'))");
    console.log('Navigazione in Chromium, sottomenu, storia, disegno, zoom, schermo intero e preferenza tema');
  }
  await walk('backtest');
  await until("document.getElementById('sim-quick-connection').textContent.includes('connesso')");
  assert.equal(await evaluate("document.querySelector('#sim-manual').open"),false);
  assert.match(await evaluate("document.querySelector('#sim-quick-profile').textContent"),/1000,00/);
  const buttons = ['sim-quick-global','sim-quick-momentum','sim-quick-fusion','sim-quick-original-risk','sim-quick-original-holdout','sim-quick-optimization'];
  for (const width of [320,360,390,430]) {
    await cmd('Emulation.setDeviceMetricsOverride',{mobile:true,width,height:780,deviceScaleFactor:2});
    const layout = await evaluate(`JSON.stringify({inside:document.documentElement.scrollWidth <= innerWidth,
      buttons:[...document.querySelectorAll('#sim-presets button')].map(b=>[b.offsetHeight,b.getBoundingClientRect().right<=innerWidth]),
      form:!document.querySelector('#sim-manual').open})`);
    const { inside, buttons: layoutButtons, form } = JSON.parse(layout);
    assert.ok(inside && form && layoutButtons.length === 6 && layoutButtons.every(([h,v])=>v && h >=44 && h<100), 'Viewport '+width+': '+layout);
    console.log('Viewport',width,layout);
  }
  if(!process.env.LAYOUT_ONLY) {
  await evaluate("document.getElementById('sim-quick-global').click()");
  await until("!document.getElementById('sim-quick-consent').hidden");
  assert.match(await evaluate("document.getElementById('sim-cost-assumptions').textContent"), /commissione 3/);
  await evaluate(`window.zipCapture = null; window.makeUrl = URL.createObjectURL;
    URL.createObjectURL = blob => { if(blob.type==='application/zip') window.zipCapture=blob.arrayBuffer().then(buf=>Array.from(new Uint8Array(buf).slice(0,4))); return window.makeUrl(blob); };
    HTMLAnchorElement.prototype.click = function(){};`);
  for (const [index,id] of buttons.entries()) {
    const clock=performance.now(), beforeFx=fxPages, before=historyCalls;
    const run = index === 0 ? 'sim-accept-costs' : id;
    await evaluate("document.getElementById('" + run + "').click(); document.getElementById('" + id + "').click()");
    await until("document.getElementById('" + id + "').disabled");
    if (index===0) {
      await until("document.getElementById('sim-acquisition-label').textContent.includes('pagina 2')");
      await until("document.getElementById('sim-elapsed').textContent.includes('1 s')");
    }
    await until("!document.getElementById('" + id + "').disabled");
    const status = await evaluate("document.getElementById('simulation-status').textContent");
    assert.match(status,/Risultati pronti/);
    const scenarios = await evaluate("document.getElementById('sim-result-select').options.length");
    assert.ok(scenarios>=7);
    await evaluate("document.getElementById('sim-export-zip').click()");
    assert.deepEqual(await evaluate('window.zipCapture'),[80,75,3,4]);
    console.log(id,JSON.stringify({scenarios,fx:fxPages-beforeFx,ohlc:historyCalls-before,elapsedMs:Math.round(performance.now()-clock)}));
  }
  }
  assert.deepEqual(exceptions, []);
  console.log(process.env.LAYOUT_ONLY ? 'Collaudo visuale completato.' : 'Sei preset e relativi ZIP completati.');
  }
  }

} finally {
  server.close();
  ws?.close();
  chrome.kill();
  await wait(300);
  await rm(path, { recursive: true, force: true, maxRetries: 5 });
}
