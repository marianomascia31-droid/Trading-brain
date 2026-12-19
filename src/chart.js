import { CHART_LIMIT, moveViewport, visibleCandles } from './chart-viewport.js';
import { ema } from './indicators.js';
import { GRACE } from './market.js';

export function chartBars(history, provisional, display = [], requestedAt = 0) {
  const identity = bar => bar.sourceAt ?? bar.t;
  const bars = new Map(history.slice(-CHART_LIMIT).map(bar => [identity(bar), bar]));
  if (provisional) bars.set(identity(provisional), { ...provisional, provisional: true });
  for (const bar of display) {
    const key = identity(bar);
    if (!bars.has(key) || bar.displayOnly) {
      bars.set(key, { ...bar, displayOnly: true, provisional: bar.end + GRACE > requestedAt });
    }
  }
  return [...bars.values()].sort((a, b) => a.t - b.t).slice(-CHART_LIMIT);
}

export function createChart(canvas, wrap) {
  const cx = canvas.getContext('2d');
  const annotations = new Map();
  const pointers = new Map();
  let view, geometry, tool = '', draft, crosshair, viewport, drag, pinch, paint = 0, averages = [], indices;
  const schedule = () => { if (!paint) paint = requestAnimationFrame(() => { paint = 0; draw(); }); };
  const color = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  function label(x, y, text, fill) {
    cx.font = 'bold 11px system-ui, sans-serif';
    const width = cx.measureText(text).width + 10;
    cx.fillStyle = fill;
    cx.fillRect(x - width / 2, y - 8, width, 16);
    cx.fillStyle = '#fff';
    cx.textAlign = 'center';
    cx.fillText(text, x, y);
  }

  function draw() {
    const W = wrap.clientWidth, H = wrap.clientHeight, ratio = Math.min(3, devicePixelRatio || 1);
    canvas.width = W * ratio;
    canvas.height = H * ratio;
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    cx.setTransform(ratio, 0, 0, ratio, 0, 0);
    geometry = null;
    if (!view?.bars.length || W < 90 || H < 100) return;

    const { bars, position, marks, format, key } = view;
    viewport ??= { count: W < 500 ? 46 : 70, rightAt: null };
    const { start, end, count, offset } = visibleCandles(bars, viewport.count, viewport.rightAt);
    const visible = bars.slice(start, end), plot = W - 65, bottom = H - 24, top = 16;
    const step = plot / count;
    const values = visible.flatMap(bar => [bar.h, bar.l]);
    const showPosition = position?.entry && end === bars.length;
    if (showPosition) values.push(...[position.entry.price, position.stop, position.target].filter(Number.isFinite));
    let hi = Math.max(...values), lo = Math.min(...values);
    const pad = Math.max((hi - lo) * 0.1, Math.abs(hi) * 0.0001);
    hi += pad;
    lo -= pad;
    const X = index => (index - start + offset + 0.5) * step;
    const Y = price => top + (hi - price) / (hi - lo) * (bottom - top);
    geometry = { X, Y, start, end, step, offset, top, bottom, hi, lo, plot };
    const muted = color('--mu'), up = color('--up'), down = color('--dn'), close = color('--cl');
    cx.font = '11px system-ui, sans-serif';
    cx.textBaseline = 'middle';
    cx.textAlign = 'left';
    for (let i = 0; i <= 5; i++) {
      const price = lo + (hi - lo) * i / 5, y = Y(price);
      line(0, y, plot, y, color('--gr'));
      cx.fillStyle = muted;
      cx.fillText(format(price), plot + 4, y);
    }
    const last = visible.at(-1);
    cx.fillText(new Date(last.t).toLocaleString('it-IT', {
      day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
    }), 5, bottom + 12);
    visible.forEach((bar, i) => {
      const x = X(start + i), fill = bar.c >= bar.o ? up : down;
      cx.globalAlpha = bar.provisional || bar.displayOnly ? 0.55 : 1;
      line(x, Y(bar.h), x, Y(bar.l), fill);
      cx.fillStyle = fill;
      cx.fillRect(x - step * 0.32, Y(Math.max(bar.o, bar.c)), step * 0.64,
        Math.max(1, Math.abs(Y(bar.o) - Y(bar.c))));
      cx.globalAlpha = 1;
    });
    for (const [fill, eligible, values] of averages) {
      cx.beginPath();
      let previousIndex = -2;
      for (const [j, { i }] of eligible.entries()) {
        if (i < start || i >= end) continue;
        if (i !== previousIndex + 1) cx.moveTo(X(i), Y(values[j]));
        else cx.lineTo(X(i), Y(values[j]));
        previousIndex = i;
      }
      cx.strokeStyle = fill;
      cx.stroke();
    }
    if (showPosition) {
      for (const [price, fill, text] of [
        [position.entry.price, muted, 'Entrata'], [position.stop, down, 'Stop'], [position.target, up, 'Target']
      ]) {
        if (!Number.isFinite(price)) continue;
        const y = Y(price);
        cx.setLineDash([5, 4]);
        line(0, y, plot, y, fill);
        cx.setLineDash([]);
        label(34, y, text, fill);
      }
    }
    const { context, layers } = view;
    if (context) {
      if (layers.levels) {
        for (const level of [...context.levels.supports.slice(0, 2), ...context.levels.resistances.slice(0, 2)]) {
          if (level.price < lo || level.price > hi) continue;
          const y = Y(level.price), fill = level.type === 'support' ? up : down;
          cx.setLineDash([2, 4]);
          line(plot * 0.6, y, plot, y, fill);
          cx.setLineDash([]);
          label(plot - 8, y, level.type === 'support' ? 'S' : 'R', fill);
        }
      }
      for (const scale of [context.structure.internal, context.structure.external]) {
        const events = [
          ...(layers.structure ? scale.swings : []), ...scale.breaks.filter(event => layers[event.type])
        ];
        for (const event of events) {
          const index = atIndex(event.candleAt);
          if (index < start || index >= end) continue;
          const x = Math.max(20, Math.min(plot - 20, X(index)));
          const y = Math.max(top, Math.min(bottom, Y(event.price)));
          const fill = event.scope === 'external' ? '#7250b5' : '#596373';
          label(x, y, (event.classification ?? event.type) + (event.scope === 'external' ? '·E' : '·I'), fill);
        }
      }
    }
    for (const level of view.studyLines ?? []) {
      if (level.price < lo || level.price > hi || level.from > last.end + GRACE || level.until <= visible[0].t) continue;
      const index = visible.findIndex(bar => bar.end > level.from);
      const left = index < 0 ? visible.length - 1 : index;
      const right = level.until ? visible.findLastIndex(bar => bar.t < level.until) : visible.length - 1;
      if (left < 0 || right < left) continue;
      const from = Math.max(0, X(start + left) - step / 2);
      const to = Math.min(plot, X(start + right) + step / 2);
      const y = Y(level.price), fill = '#7862ae';
      cx.setLineDash([4, 3]);
      line(from, y, to, y, fill);
      cx.setLineDash([]);
      label(Math.min(plot - 40, Math.max(40, to - 38)), y, level.title, fill);
    }
    for (const mark of marks) {
      const i = bars.findIndex(bar => mark.frame === view.frame ? bar.t === mark.candleAt :
        bar.t < mark.candleCloseAt && mark.candleCloseAt <= bar.end);
      if (i < start || i >= end) continue;
      const bar = bars[i], buy = mark.type === 'BUY';
      const x = X(i), y = buy ? Y(bar.l) + 3 : Y(bar.h) - 3;
      const fill = buy ? up : mark.type === 'SELL' ? down : close;
      const foot = y + (buy ? 9 : -9);
      cx.fillStyle = fill;
      cx.beginPath();
      cx.moveTo(x, y);
      cx.lineTo(x - 5, foot);
      cx.lineTo(x + 5, foot);
      cx.closePath();
      cx.fill();
      label(Math.max(24, Math.min(plot - 24, x)), Math.max(top, Math.min(bottom, foot + (buy ? 10 : -10))), mark.type, fill);
    }
    cx.save();
    cx.beginPath();
    cx.rect(0, top, plot, bottom - top);
    cx.clip();
    for (const annotation of [...(annotations.get(key) ?? []), ...(draft ? [draft] : [])]) {
      if (annotation.level) { line(0, Y(annotation.a.price), plot, Y(annotation.a.price), '#d946ef'); continue; }
      const a = atIndex(annotation.a.at);
      const b = annotation.b ? atIndex(annotation.b.at) : -1;
      if (a < 0 || annotation.b && b < 0) continue;
      const x = X(a);
      if (annotation.b) line(x, Y(annotation.a.price), X(b), Y(annotation.b.price), '#d946ef');
      else {
        cx.fillStyle = '#d946ef';
        cx.beginPath();
        cx.arc(x, Y(annotation.a.price), 4, 0, 2 * Math.PI);
        cx.fill();
      }
    }
    cx.restore();
    const cursor = crosshair && atIndex(crosshair.at);
    if (crosshair && cursor >= start && cursor < end) {
      const x = X(cursor), y = Math.max(top, Math.min(bottom, Y(crosshair.price)));
      cx.setLineDash([3, 3]);
      line(x, top, x, bottom, muted);
      line(0, y, plot, y, muted);
      cx.setLineDash([]);
      label(plot - 34, y, format(crosshair.price), '#49566a');
    }
  }

  function line(x1, y1, x2, y2, fill) {
    cx.strokeStyle = fill;
    cx.beginPath();
    cx.moveTo(x1, y1);
    cx.lineTo(x2, y2);
    cx.stroke();
  }
  function atIndex(timestamp) { return indices?.get(timestamp) ?? -1; }
  function pointer(event) {
    const bounds = canvas.getBoundingClientRect();
    return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
  }
  function point(event) {
    const { x, y } = pointer(event), { start, end, offset, step, top, bottom, hi, lo, plot } = geometry;
    const index = start + Math.floor(x / step) - offset;
    const bar = view.bars[index];
    if (!bar || index < start || index >= end || x < 0 || x >= plot || y < top || y > bottom) return null;
    return { at: bar.t, price: hi - (y - top) / (bottom - top) * (hi - lo) };
  }
  function save(annotation) {
    const list = annotations.get(view.key) ?? [];
    annotations.set(view.key, [...list, annotation].slice(-150));
  }
  const cursorOutput = wrap.parentElement.querySelector('[data-chart-cursor]');
  function setCrosshair(value) {
    crosshair = value;
    const bar = value && view.bars[atIndex(value.at)];
    if (cursorOutput) cursorOutput.textContent = bar ?
      new Date(bar.t).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' }) +
      ['o', 'h', 'l', 'c'].map(key => ' · ' + key.toUpperCase() + ' ' + view.format(bar[key])).join('') +
      (bar.provisional ? ' · provvisoria' : bar.displayOnly ? ' · solo grafico' : '') : '';
    schedule();
  }
  function move(options, from = viewport) {
    if (!view?.bars.length || !from) return;
    viewport = moveViewport(view.bars, from, options);
    schedule();
  }
  const distance = () => {
    const [a, b] = pointers.values();
    return Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
  };
  canvas.style.touchAction = 'none';
  canvas.onpointerdown = event => {
    if (!geometry || event.button > 0) return;
    const value = point(event);
    if (tool && tool !== 'crosshair' && !value) return;
    canvas.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, pointer(event));
    if (pointers.size === 2) {
      pinch = { distance: distance(), origin: viewport };
      drag = draft = null;
    } else if (pointers.size === 1) {
      const { x } = pointer(event);
      if (tool === 'dot' || tool === 'level') save({ a: value, level: tool === 'level' });
      else if (tool === 'line') draft = { a: value, b: value };
      else if (tool === 'crosshair') setCrosshair(value);
      else drag = { x, step: geometry.step, origin: viewport };
    }
    schedule();
  };
  canvas.onpointermove = event => {
    if (!geometry) return;
    const value = point(event);
    if (pointers.has(event.pointerId)) pointers.set(event.pointerId, pointer(event));
    if (pinch && pointers.size === 2) {
      const centre = [...pointers.values()].reduce((sum, item) => sum + item.x, 0) / 2;
      move({ scale: pinch.distance / distance(), anchor: centre / geometry.plot }, pinch.origin);
    } else if (draft) { draft.b = value ?? draft.b; schedule(); }
    else if (drag) move({ shift: (drag.x - pointer(event).x) / drag.step }, drag.origin);
    else if (tool === 'crosshair' || !tool && event.pointerType === 'mouse') setCrosshair(value);
  };
  function finishGesture(event, commit) {
    if (!pointers.has(event.pointerId)) return;
    pointers.delete(event.pointerId);
    if (commit && draft && pointers.size === 0) save(draft);
    if (commit && drag && Math.abs(drag.x - pointer(event).x) < 4 && geometry) setCrosshair(point(event));
    draft = drag = pinch = null;
    schedule();
  }
  canvas.onpointerup = event => finishGesture(event, true);
  canvas.onpointercancel = event => finishGesture(event, false);
  canvas.onlostpointercapture = event => finishGesture(event, false);
  canvas.addEventListener('wheel', event => {
    if (!geometry) return;
    event.preventDefault();
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY) || event.shiftKey) move({ shift: (event.deltaX || event.deltaY) / geometry.step });
    else move({ scale: event.deltaY < 0 ? 0.8 : 1.25, anchor: pointer(event).x / geometry.plot });
  }, { passive: false });
  const commands = {
    in: () => move({ scale: 0.8, anchor: 1 }),
    out: () => move({ scale: 1.25, anchor: 1 }),
    left: () => move({ shift: -Math.max(1, Math.round(viewport?.count / 4)) }),
    right: () => move({ shift: Math.max(1, Math.round(viewport?.count / 4)) }),
    latest: () => { if (viewport) viewport = { ...viewport, rightAt: null }; setCrosshair(null); },
    undo: () => { if (view) annotations.get(view.key)?.pop(); schedule(); }
  };
  canvas.onkeydown = event => {
    const action = { '+': 'in', '-': 'out', ArrowLeft: 'left', ArrowRight: 'right', End: 'latest' }[event.key];
    if (action) { event.preventDefault(); commands[action](); }
  };
  (wrap.id==='wrap' ? document.querySelector('#drawing-sheet [data-chart-nav]') : wrap.parentElement.querySelector('[data-chart-nav]'))?.addEventListener('click', event => {
    const command = event.target.closest('button')?.dataset.chart;
    commands[command]?.();
  });

  new ResizeObserver(schedule).observe(wrap);
  matchMedia('(prefers-color-scheme:dark)').addEventListener('change', schedule);
  return {
    render(next) {
      if (next.key !== view?.key || (view?.bars.length && !next.bars.length)) {
        draft = crosshair = drag = pinch = viewport = null;
        pointers.clear();
        if (cursorOutput) cursorOutput.textContent = '';
      }
      view = next;
      indices = new Map(view.bars.map((bar, i) => [bar.t, i]));
      const eligible = view.bars.map((bar, i) => ({ bar, i })).filter(({ bar }) => !bar.provisional && !bar.displayOnly);
      const closes = eligible.map(({ bar }) => bar.c);
      averages = [[20, '#f0a020'], [50, '#9a7cf0']].map(([period, color]) => [color, eligible, ema(closes, period)]);
      schedule();
    },
    setTool(value) { tool = value; draft = null; },
    clear() {
      if (view) annotations.delete(view.key);
      draft = null;
      schedule();
    }
  };
}
