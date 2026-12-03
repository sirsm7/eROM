const CACHE_NAME = 'erom-ag-v20';

function hasValidAssetMime(pathname, response) {
  if (!response) return false;
  const cleanPath = String(pathname || '').split('?')[0].toLowerCase();
  const contentType = String(response.headers.get('Content-Type') || '').toLowerCase();

  if (cleanPath.endsWith('.js')) {
    return contentType.includes('javascript');
  }
  if (cleanPath.endsWith('.css')) {
    return contentType.includes('text/css');
  }
  if (cleanPath.endsWith('.json')) {
    return contentType.includes('application/json') || contentType.includes('manifest+json');
  }
  return true;
}

const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './assets/css/style.css?v=20261117',
  './assets/js/app.js?v=20261203',
  './assets/js/modules/ui-modal.js',
  './assets/js/modules/auth-session.js',
  './assets/js/modules/booking-calendar.js',
  './assets/js/modules/overview-mybookings.js',
  './assets/js/modules/admin-panel.js',
  './assets/img/logo-kpm.png',
  './config.js?v=20261113',
  './idb-cache.js',
  './realtime.js',
  './migration.js',
  './manifest.json'
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return Promise.all(
        ASSETS_TO_CACHE.map((assetUrl) => {
          const freshRequest = new Request(assetUrl, { cache: 'reload' });
          return fetch(freshRequest).then((response) => {
            if (!response || response.status !== 200 || !hasValidAssetMime(assetUrl, response)) {
              throw new Error(`Failed to precache asset: ${assetUrl}`);
            }
            return cache.put(assetUrl, response);
          });
        })
      );
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keyList) => {
        return Promise.all(
          keyList.map((key) => {
            if (key !== CACHE_NAME) {
              return caches.delete(key);
            }
            return Promise.resolve();
          })
        );
      })
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') {
    return;
  }

  const url = new URL(event.request.url);

  if (url.origin !== self.location.origin) {
    return;
  }

  if (url.pathname.startsWith('/api/') || url.pathname.endsWith('/sw.js')) {
    return;
  }

  event.respondWith(
    fetch(event.request)
      .then((networkResponse) => {
        if (networkResponse && networkResponse.status === 200 && !hasValidAssetMime(url.pathname, networkResponse)) {
          caches
            .open(CACHE_NAME)
            .then((cache) => cache.delete(event.request))
            .catch(() => {});
          return new Response('Invalid MIME type for asset', {
            status: 502,
            statusText: 'Bad Gateway',
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              'Cache-Control': 'no-store'
            }
          });
        }

        const cacheControl = networkResponse.headers.get('Cache-Control') || '';
        const shouldCache =
          networkResponse &&
          networkResponse.status === 200 &&
          networkResponse.type === 'basic' &&
          hasValidAssetMime(url.pathname, networkResponse) &&
          !cacheControl.toLowerCase().includes('no-store');

        if (shouldCache) {
          const responseClone = networkResponse.clone();
          caches
            .open(CACHE_NAME)
            .then((cache) => {
              return cache.put(event.request, responseClone);
            })
            .catch(() => {});
        }
        return networkResponse;
      })
      .catch(async () => {
        const cachedResponse = await caches.match(event.request);
        if (cachedResponse && hasValidAssetMime(url.pathname, cachedResponse)) {
          return cachedResponse;
        }
        if (cachedResponse) {
          caches
            .open(CACHE_NAME)
            .then((cache) => cache.delete(event.request))
            .catch(() => {});
        }
        if (event.request.mode === 'navigate') {
          const fallbackResponse = await caches.match('./index.html');
          if (fallbackResponse) {
            return fallbackResponse;
          }
        }
        return new Response('Offline', {
          status: 503,
          statusText: 'Service Unavailable',
          headers: {
            'Content-Type': 'text/plain; charset=utf-8'
          }
        });
      })
  );
});