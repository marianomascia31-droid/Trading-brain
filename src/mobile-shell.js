const PRIMARY = ['home', 'scanner', 'chart', 'signals', 'more'];
const OTHER = ['intelligence-menu', 'strategy-menu', 'operation-menu', 'system-menu',
  'connection', 'macro', 'research', 'catalog', 'profiles', 'execution', 'capital',
  'notifications', 'diagnostics', 'settings', 'replay', 'backtest'];
export const mobileRoutes = Object.freeze([...PRIMARY, ...OTHER, 'analysis', 'decisions']);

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
      const active = routeName(button.dataset.mode) === root;
      button.classList.toggle('on', active);
      button.setAttribute('aria-pressed', String(active));
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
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
    if (!$('dd').hidden) {
      $('dd').hidden = true;
      $('menu').setAttribute('aria-expanded', 'false');
      $('menu').focus();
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
    if (button.dataset.route) navigate(button.dataset.route);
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
  $('app-back').onclick = back;
  full.onclick = () => expand(!expanded);
  browser.tradingBrainBack = back;
  browser.addEventListener('trading-brain-route', event => navigate(event.detail));
  return { navigate, start: () => apply('home', 0, 'home') };
}
