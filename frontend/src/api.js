export function apiOrigin(value) {
  if (!value?.trim()) return '';
  const url = new URL(value.trim());
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (local && url.protocol === 'http:')) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('VITE_API_URL must be an HTTPS origin or a local HTTP origin.');
  }
  return url.origin;
}

const base = apiOrigin(import.meta.env?.VITE_API_URL);

export function apiFetch(path, options) {
  if (!path.startsWith('/api/')) throw new Error('Invalid API path.');
  return fetch(base + path, { ...options, redirect: 'error' });
}

export function fundingSocketUrl(asset, origin = base || window.location.origin) {
  const url = new URL('/api/funding/stream', origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('asset', asset);
  return url;
}
