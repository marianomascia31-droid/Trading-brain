import { ema } from './indicators.js';
import { GRACE } from './market.js';

export function chartBars(history, provisional, display = [], requestedAt = 0) {
  const identity = bar => bar.sourceAt ?? bar.t;
  const bars = new Map(history.slice(-300).map(bar => [identity(bar), bar]));
  if (provisional) bars.set(identity(provisional), { ...provisional, provisional: true });
  for (const bar of display) {
    const key = identity(bar);
    if (!bars.has(key) || bar.displayOnly) {
      bars.set(key, { ...bar, displayOnly: true, provisional: bar.end + GRACE > requestedAt });
    }
  }
  return [...bars.values()].sort((a, b) => a.t - b.t).slice(-300);
}

export function createChart(canvas, wrap) {
  const cx = canvas.getContext('2d');
  const annotations = new Map();
  let view, geometry, tool = '', draft;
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
    const count = W < 500 ? 46 : 70;
    const start = Math.max(0, bars.length - count);
    const visible = bars.slice(start), plot = W - 65, bottom = H - 22, top = 52;
    const step = plot / count;
    const offset = count - visible.length;
    const values = visible.flatMap(bar => [bar.h, bar.l]);
    if (position?.entry) values.push(position.entry.price, position.stop, position.target);
    let hi = Math.max(...values), lo = Math.min(...values);
    const pad = Math.max((hi - lo) * 0.1, Math.abs(hi) * 0.0001);
    hi += pad;
    lo -= pad;
    const X = index => (index - start + offset + 0.5) * step;
    const Y = price => top + (hi - price) / (hi - lo) * (bottom - top);
    geometry = { X, Y, start, step, offset, top, bottom, hi, lo, plot };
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
    for (const [period, fill] of [[20, '#f0a020'], [50, '#9a7cf0']]) {
      const eligible = bars.map((bar, i) => ({ bar, i })).filter(({ bar }) => !bar.provisional && !bar.displayOnly);
      const values = ema(eligible.map(({ bar }) => bar.c), period);
      cx.beginPath();
      let previousIndex = -2;
      for (const [j, { i }] of eligible.entries()) {
        if (i < start) continue;
        if (i !== previousIndex + 1) cx.moveTo(X(i), Y(values[j]));
        else cx.lineTo(X(i), Y(values[j]));
        previousIndex = i;
      }
      cx.strokeStyle = fill;
      cx.stroke();
    }
    if (position?.entry) {
      for (const [price, fill, text] of [
        [position.entry.price, muted, 'Entrata'], [position.stop, down, 'Stop'], [position.target, up, 'Target']
      ]) {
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
          if (index < start) continue;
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
      if (i < start) continue;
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
    for (const annotation of [...(annotations.get(key) ?? []), ...(draft ? [draft] : [])]) {
      const x = X(atIndex(annotation.a.at));
      if (annotation.b) line(x, Y(annotation.a.price), X(atIndex(annotation.b.at)), Y(annotation.b.price), '#d946ef');
      else {
        cx.fillStyle = '#d946ef';
        cx.beginPath();
        cx.arc(x, Y(annotation.a.price), 4, 0, 2 * Math.PI);
        cx.fill();
      }
    }
  }

  function line(x1, y1, x2, y2, fill) {
    cx.strokeStyle = fill;
    cx.beginPath();
    cx.moveTo(x1, y1);
    cx.lineTo(x2, y2);
    cx.stroke();
  }
  function atIndex(timestamp) {
    return view.bars.findIndex(bar => bar.t === timestamp);
  }
  function point(event) {
    const bounds = canvas.getBoundingClientRect();
    const x = event.clientX - bounds.left, y = event.clientY - bounds.top;
    const { start, offset, step, top, bottom, hi, lo, plot } = geometry;
    const bar = view.bars[start + Math.floor(x / step) - offset];
    if (!bar || x >= plot || y < top || y > bottom) return null;
    return { at: bar.t, price: hi - (y - top) / (bottom - top) * (hi - lo) };
  }
  function save(annotation) {
    const list = annotations.get(view.key) ?? [];
    list.push(annotation);
    annotations.set(view.key, list);
  }
  canvas.onpointerdown = event => {
    if (!tool || !geometry) return;
    const value = point(event);
    if (!value) return;
    if (tool === 'dot') save({ a: value });
    else {
      draft = { a: value, b: value };
      canvas.setPointerCapture(event.pointerId);
    }
    draw();
  };
  canvas.onpointermove = event => {
    if (!draft || !geometry) return;
    draft.b = point(event) ?? draft.b;
    draw();
  };
  canvas.onpointerup = () => {
    if (draft) save(draft);
    draft = null;
    draw();
  };
  canvas.onpointercancel = () => { draft = null; draw(); };
  new ResizeObserver(draw).observe(wrap);
  matchMedia('(prefers-color-scheme:dark)').addEventListener('change', draw);
  return {
    render(next) {
      if (next.key !== view?.key) draft = null;
      view = next;
      draw();
    },
    setTool(value) {
      tool = value;
      draft = null;
      canvas.style.touchAction = tool ? 'none' : 'pan-y';
    },
    clear() {
      if (view) annotations.delete(view.key);
      draft = null;
      draw();
    }
  };
}
