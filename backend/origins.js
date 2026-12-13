export function originPolicy(value, apiOnly = false) {
  const allowed = new Set();
  for (const item of (value ?? '').split(',').map(s => s.trim()).filter(Boolean)) {
    const url = new URL(item);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (!(url.protocol === 'https:' || (local && url.protocol === 'http:')) ||
        url.hostname.includes('*') || url.username || url.password || url.pathname !== '/' ||
        url.search || url.hash) throw new Error('Invalid frontend origin.');
    allowed.add(url.origin);
  }
  if (apiOnly && !allowed.size) throw new Error('Set KREVFI_ALLOWED_ORIGINS for the API server.');

  function accepts(request) {
    const { origin, host } = request.headers;
    if (!origin || origin === 'null') return false;
    if (allowed.has(origin)) return true;
    if (apiOnly || !host) return false;
    return origin === 'https://' + host || origin === 'http://' + host;
  }

  function handle(request, response) {
    response.setHeader('Vary', 'Origin');
    const origin = request.headers.origin;
    const preflight = request.method === 'OPTIONS';
    if ((origin !== undefined || preflight) && !accepts(request)) {
      response.writeHead(403).end();
      return true;
    }
    if (origin) response.setHeader('Access-Control-Allow-Origin', origin);
    if (!preflight) return false;
    if (!['GET', 'POST'].includes(request.headers['access-control-request-method'])) {
      response.writeHead(405).end();
      return true;
    }
    response.writeHead(204, {
      'Access-Control-Allow-Methods': 'GET, POST',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '600',
    }).end();
    return true;
  }
  return { accepts, handle };
}
