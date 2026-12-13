export const appRoutes = { radar: '/app', trade: '/app/trade', positions: '/app/positions', maker: '/app/market-making' };
export const appNavigationEvent = 'krevfi:app-navigation';

export function resolveAppScreen(pathname) {
  const path = pathname.replace(/\/$/, '');
  return Object.keys(appRoutes).find(screen => appRoutes[screen] === path);
}

export function appScreenFromLocation() {
  const screen = resolveAppScreen(window.location.pathname);
  if (screen !== 'radar') return screen;
  const hash = window.location.hash.slice(1);
  const legacy = hash === 'position' ? 'positions' : hash;
  if (Object.hasOwn(appRoutes, legacy)) {
    window.history.replaceState(window.history.state, '', appRoutes[legacy] + window.location.search);
    return legacy;
  }
  return screen;
}

export function navigateApp(screen) {
  const path = appRoutes[screen];
  if (!path) return;
  if (window.location.pathname !== path || window.location.hash) window.history.pushState(null, '', path);
  window.dispatchEvent(new Event(appNavigationEvent));
}

export function followAppLink(event, screen) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigateApp(screen);
}
