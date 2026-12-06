// Cross-origin isolation for the game, on demand. A firmware that flies in the game is WebAssembly on threads,
// which a browser allows only in a cross-origin isolated page, and GitHub Pages cannot send the headers that
// turn it on. This service worker is registered for the fw/ folder only, which holds no files: it serves fw/X
// from X with the isolation headers added. So the game opened under fw/ (every page, worker and module it loads
// by a relative address) is isolated, and the game opened as usual is untouched by this worker.
const scope = new URL('fw/', self.location).href, root = new URL('./', self.location).href;
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const request = event.request;
  if (!request.url.startsWith(scope) || request.method !== 'GET') return;
  if (request.cache === 'only-if-cached' && request.mode !== 'same-origin') return;
  const target = root + request.url.slice(scope.length);
  event.respondWith(fetch(target, {headers: request.headers, credentials: 'same-origin', cache: request.cache === 'only-if-cached' ? 'default' : request.cache,
    integrity: request.integrity, signal: request.signal}).then(response => {
    const headers = new Headers(response.headers);
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
    headers.set('Cross-Origin-Resource-Policy', 'same-origin');
    return new Response(response.body, {status: response.status, statusText: response.statusText, headers});
  }));
});
