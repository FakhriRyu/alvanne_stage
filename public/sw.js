const CACHE_NAME = 'alvvane-virtual-stage-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith('/virtual-stage/')) {
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);

      // Strip query string when matching cached virtual files (allows cache-busting ?v=...)
      const cleanUrl = `${url.origin}${url.pathname}`;
      let response = await cache.match(cleanUrl);

      if (!response && url.pathname.endsWith('/')) {
        response = await cache.match(`${cleanUrl}index.html`);
      }

      if (!response) {
        return new Response(`Virtual stage asset not found: ${url.pathname}`, {
          status: 404,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }

      // Support HTTP Range requests for HTMLMediaElement audio/video seeking (crucial for Safari iOS)
      const rangeHeader = event.request.headers.get('range');
      if (rangeHeader) {
        const buf = await response.arrayBuffer();
        const total = buf.byteLength;
        const match = /bytes=(\d*)-(\d*)/.exec(rangeHeader);
        if (match) {
          const start = match[1] ? parseInt(match[1], 10) : 0;
          const end = match[2] ? Math.min(total - 1, parseInt(match[2], 10)) : total - 1;
          const chunk = buf.slice(start, end + 1);
          const headers = new Headers(response.headers);
          headers.set('Content-Range', `bytes ${start}-${end}/${total}`);
          headers.set('Content-Length', String(chunk.byteLength));
          headers.set('Accept-Ranges', 'bytes');
          return new Response(chunk, {
            status: 206,
            statusText: 'Partial Content',
            headers,
          });
        }
      }

      return response;
    })()
  );
});
