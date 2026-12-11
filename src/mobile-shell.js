import { defaultShortcuts, drawerGroups, normalizeShortcuts, shortcuts } from './mobile-preferences.js';

const PRIMARY = [...defaultShortcuts, 'more'];
const OTHER = ['intelligence-menu', 'strategy-menu', 'operation-menu', 'system-menu',
  'connection', 'macro', 'research', 'catalog', 'profiles', 'execution', 'capital',
  'notifications', 'diagnostics', 'settings', 'replay', 'backtest', 'terminal', 'scanner'];
export const mobileRoutes = Object.freeze([...new Set([...PRIMARY, ...OTHER, 'analysis', 'decisions'])]);

export function routeName(value) {
  if (value === 'live') return 'chart';
  return mobileRoutes.includes(value) ? value : 'home';
}

export function primaryRoute(value, previous) {
  const route = routeName(value);
  if (PRIMARY.includes(route)) return route;
  if (route === 'analysis' || route === 'decisions') {
    return ['chart', 'signals'].includes(previous) ? previous : 'more';
  }
  return 'more';
}

export function brokerConnectionMessage(status, savedAccount) {
  if (status.needsAuthorization) return 'Sessione scaduta · ricollega il conto cTrader';
  if (!status.connected && status.error) return status.error;
  if (status.connected && status.selected) {
    if (status.tradingAuthorized) return 'Conto Pepperstone demo · permesso trading verificato';
    return status.selected === savedAccount ? 'Conto demo salvato ripristinato · sola lettura' :
      'Sessione demo attiva · sola lettura';
  }
  if (status.connected) return 'Accesso cTrader disponibile · seleziona il conto demo';
  if (status.authorized || status.phase === 'vault') return 'Verifica della sessione o riconnessione in corso';
  return status.configured ? 'cTrader da collegare' : 'Gateway cTrader da verificare';
}

export function createMobileShell({ document: page, browser, show }) {
  const $ = id => page.getElementById(id);
  const nav = $('app-mode');
  const full = $('chart-full');
  const drawer = $('main-drawer');
  const pref = $('shortcut-settings');
  const settingsKey = 'trading-brain-mobile-shortcuts-v403';
  const create = (tag, text) => Object.assign(page.createElement(tag), { textContent: text });
  const button = text => Object.assign(create('button', text), { type: 'button' });
  let tabs;
  try { tabs = normalizeShortcuts(JSON.parse(browser.localStorage.getItem(settingsKey))); }
  catch { tabs = [...defaultShortcuts]; }
  for (const [label, rows] of drawerGroups) {
    const group = create('details', '');
    group.append(create('summary', label));
    for (const [title, route, target] of rows) {
      const row = button(title);
      row.dataset.route = route;
      if (target) row.dataset.target = target;
      group.append(row);
    }
    $('drawer-groups').append(group);
  }
  for (const [route, [label]] of Object.entries(shortcuts)) {
    const toggle = Object.assign(page.createElement('input'), { type: 'checkbox', value: route, checked: tabs.includes(route) });
    const row = create('label', '');
    row.append(toggle, label);
    pref.append(row);
  }
  function drawTabs() {
    nav.style.setProperty('--tab-count', tabs.length);
    nav.replaceChildren(...tabs.map(route => {
      const [title, path] = shortcuts[route];
      const entry = button('');
      entry.dataset.mode = route;
      const svg = page.createElementNS('http://www.w3.org/2000/svg', 'svg');
      for (const [key, val] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
        'stroke-width': '1.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(key, val);
      const shape = page.createElementNS(svg.namespaceURI, 'path');
      shape.setAttribute('d', path);
      svg.append(shape);
      entry.append(svg, create('span', title));
      return entry;
    }));
  }
  drawTabs();
  let current = 'home', origin = 'home', depth = 0, expanded = false;

  function expand(value) {
    expanded = value;
    page.body.classList.toggle('chart-expanded', value);
    full.setAttribute('aria-pressed', String(value));
    full.setAttribute('aria-label', value ? 'Esci da schermo intero' : 'Attiva schermo intero');
    full.querySelector('span').textContent = value ? 'Esci da schermo intero' : 'Espandi';
  }

  function apply(route, level, root, focus = false) {
    const changed = route !== current;
    if (expanded && route !== 'chart') expand(false);
    current = route;
    depth = level;
    origin = root;
    $('app-back').hidden = depth === 0;
    for (const button of nav.querySelectorAll('[data-mode]')) {
      const active = button.dataset.mode === (tabs.includes(route) ? route : root);
      button.classList.toggle('on', active);
      button.setAttribute('aria-pressed', String(active));
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    for (const row of drawer.querySelectorAll('[data-route]')) {
      if (row.dataset.route === route && !row.dataset.target) row.setAttribute('aria-current', 'page');
      else row.removeAttribute('aria-current');
    }
    show(route);
    if (changed && focus) {
      const surface = route === 'chart' ? $('menu') : route === 'replay' || route === 'backtest' ?
        $('sim-screen-title') : $('view-' + route)?.querySelector('h1');
      if (surface && surface.tagName !== 'BUTTON') surface.tabIndex = -1;
      surface?.focus({ preventScroll: true });
    }
  }

  function navigate(value, focus = true) {
    const route = routeName(value);
    if (route === current) return;
    const root = primaryRoute(route, origin);
    const step = depth + 1;
    browser.history.pushState({ tbRoute: route, tbDepth: step, tbRoot: root }, '');
    apply(route, step, root, focus);
  }

  function back() {
    const dialogs = [...page.querySelectorAll('dialog[open]')];
    if (dialogs.length) {
      const active = dialogs.find(dialog => dialog.contains(page.activeElement)) ?? dialogs.at(-1);
      active.close();
      return true;
    }
    if (expanded) { expand(false); return true; }
    if (!depth) return false;
    browser.history.back();
    return true;
  }

  browser.history.replaceState({ tbRoute: 'home', tbDepth: 0, tbRoot: 'home' }, '');
  browser.addEventListener('popstate', ({ state }) => {
    apply(routeName(state?.tbRoute), state?.tbDepth ?? 0, primaryRoute(state?.tbRoute, state?.tbRoot), true);
  });
  page.addEventListener('keydown', event => {
    if (event.key === 'Escape' && expanded && !page.querySelector('dialog[open]')) {
      expand(false);
      event.preventDefault();
    }
  });
  page.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.route) {
      if (button.closest('dialog')?.open) button.closest('dialog').close();
      navigate(button.dataset.route);
      if (button.dataset.target) {
        const target = $(button.dataset.target);
        if (target && !target.hidden) {
          if (target.tagName === 'DETAILS') target.open = true;
          target.scrollIntoView({ block: 'nearest' });
          target.focus({ preventScroll: true });
        }
      }
    }
    else if (button.dataset.mode && nav.contains(button)) navigate(button.dataset.mode);
    else if (button.dataset.sheet) $(button.dataset.sheet)?.showModal();
    else if (button.hasAttribute('data-close-sheet')) button.closest('dialog')?.close();
    else if (button.dataset.proxy) $('tools').querySelector('[data-t="' + button.dataset.proxy + '"]')?.click();
    else if (button.dataset.click) $(button.dataset.click)?.click();
  });
  for (const dialog of page.querySelectorAll('.mobile-sheet')) dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  });
  $('app-menu').onclick = () => {
    drawer.querySelector('[aria-current]')?.closest('details')?.setAttribute('open', '');
    drawer.showModal();
  };
  pref.onchange = event => {
    const checked = [...pref.querySelectorAll('input:checked')].map(input => input.value);
    if (!checked.length || checked.length > 5) {
      event.target.checked = tabs.includes(event.target.value);
      $('shortcut-feedback').textContent = 'Scegli da uno a cinque accessi rapidi.';
      return;
    }
    tabs = [...tabs.filter(route => checked.includes(route)), ...checked.filter(route => !tabs.includes(route))];
    try { browser.localStorage.setItem(settingsKey, JSON.stringify(tabs)); } catch {}
    $('shortcut-feedback').textContent = 'Accessi rapidi aggiornati.';
    drawTabs();
    apply(current, depth, origin);
  };
  $('app-back').onclick = back;
  full.onclick = () => expand(!expanded);
  browser.tradingBrainBack = back;
  browser.addEventListener('trading-brain-route', event => navigate(event.detail));
  return { navigate, start: () => apply('home', 0, 'home') };
}
