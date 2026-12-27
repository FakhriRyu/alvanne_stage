const CACHE_NAME = 'alvvane-virtual-stage-v1';

const MIME_MAP: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  js: 'application/javascript; charset=utf-8',
  mjs: 'application/javascript; charset=utf-8',
  cjs: 'application/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  aac: 'audio/aac',
  mp4: 'video/mp4',
  webm: 'video/webm',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
  hdr: 'application/octet-stream',
  exr: 'application/octet-stream',
  wasm: 'application/wasm',
};

export function guessMimeType(path: string): string {
  const clean = path.split('?')[0].split('#')[0];
  const ext = clean.split('.').pop()?.toLowerCase() ?? '';
  return MIME_MAP[ext] ?? 'application/octet-stream';
}

let swReadyPromise: Promise<boolean> | null = null;

/**
 * Registers /sw.js and ensures it actively controls the current page
 * so iframe requests to /virtual-stage/* work on same-origin.
 */
export async function ensureVirtualStageServiceWorker(): Promise<boolean> {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return false;
  }

  if (!swReadyPromise) {
    swReadyPromise = (async () => {
      try {
        const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        await navigator.serviceWorker.ready;

        if (!navigator.serviceWorker.controller) {
          // Wait briefly for clients.claim() from activate
          await new Promise<void>((resolve) => {
            const timeout = setTimeout(resolve, 1200);
            const onCtrl = () => {
              clearTimeout(timeout);
              navigator.serviceWorker.removeEventListener('controllerchange', onCtrl);
              resolve();
            };
            navigator.serviceWorker.addEventListener('controllerchange', onCtrl);
            if (reg.active) {
              // Already active; controllerchange may fire immediately
            }
          });
        }
        return Boolean(navigator.serviceWorker.controller);
      } catch (err) {
        console.warn('[VirtualStage] SW registration failed:', err);
        return false;
      }
    })();
  }

  return swReadyPromise;
}

/**
 * Normalizes a relative file path (removes leading ./ or / and collapses slashes).
 */
export function normalizeRelativePath(raw: string): string {
  return raw
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/\/{2,}/g, '/');
}

/**
 * Injects an ultra-lightweight runtime error listener into index.html
 * so uncaught errors inside the iframe are reported directly to Alvvane Stage
 * for the "Copy Error untuk Antigravity" helper.
 */
function injectErrorBridge(htmlText: string, sessionId: string): string {
  const bridgeScript = `<script data-alvvane-bridge="1">
(function(){
  if (window.__alvvaneBridgeInstalled) return;
  window.__alvvaneBridgeInstalled = true;
  var sid = ${JSON.stringify(sessionId)};
  function emit(type, payload){
    try {
      window.parent && window.parent.postMessage({
        __alvvaneStageError: true,
        sessionId: sid,
        type: type,
        message: String(payload.message || 'Unknown error'),
        source: payload.source || '',
        line: payload.line || 0,
        col: payload.col || 0,
        stack: payload.stack || ''
      }, window.location.origin);
    } catch(e) {}
  }
  window.addEventListener('error', function(ev){
    emit('error', {
      message: ev.message || (ev.error && ev.error.message) || 'Script error',
      source: ev.filename || '',
      line: ev.lineno || 0,
      col: ev.colno || 0,
      stack: (ev.error && ev.error.stack) || ''
    });
  });
  window.addEventListener('unhandledrejection', function(ev){
    var r = ev.reason;
    emit('unhandledrejection', {
      message: (r && r.message) ? r.message : String(r || 'Unhandled promise rejection'),
      stack: (r && r.stack) ? r.stack : ''
    });
  });
  var origErr = console.error;
  console.error = function(){
    try {
      var msg = Array.prototype.map.call(arguments, function(a){
        return (a && a.stack) ? a.stack : (typeof a === 'object' ? JSON.stringify(a) : String(a));
      }).join(' ');
      emit('console', { message: msg });
    } catch(e) {}
    return origErr.apply(console, arguments);
  };

  // Safari/WebKit OfflineAudioContext anti-crackle guard:
  // Prevent NaN/Infinity blasts when exponentialRampToValueAtTime receives <= 0
  // or non-finite values during offline BGM/SFX synthesis.
  try {
    if (window.AudioParam && window.AudioParam.prototype) {
      var origExp = window.AudioParam.prototype.exponentialRampToValueAtTime;
      if (typeof origExp === 'function') {
        window.AudioParam.prototype.exponentialRampToValueAtTime = function(val, endTime) {
          var safeVal = Number.isFinite(val) ? val : 0.0001;
          if (safeVal === 0) safeVal = 0.0001;
          if (safeVal < 0 && safeVal > -0.0001) safeVal = -0.0001;
          var safeTime = Number.isFinite(endTime) ? Math.max(0, endTime) : 0;
          return origExp.call(this, safeVal, safeTime);
        };
      }
      var origSet = window.AudioParam.prototype.setValueAtTime;
      if (typeof origSet === 'function') {
        window.AudioParam.prototype.setValueAtTime = function(val, startTime) {
          var safeVal = Number.isFinite(val) ? val : 0;
          var safeTime = Number.isFinite(startTime) ? Math.max(0, startTime) : 0;
          return origSet.call(this, safeVal, safeTime);
        };
      }
      var origTarget = window.AudioParam.prototype.setTargetAtTime;
      if (typeof origTarget === 'function') {
        window.AudioParam.prototype.setTargetAtTime = function(val, startTime, tc) {
          var safeVal = Number.isFinite(val) ? val : 0;
          var safeTime = Number.isFinite(startTime) ? Math.max(0, startTime) : 0;
          var safeTc = Number.isFinite(tc) && tc > 0.0005 ? tc : 0.001;
          return origTarget.call(this, safeVal, safeTime, safeTc);
        };
      }
    }

    // Safari/WebKit OfflineAudioContext BiquadFilterNode anti-bypass / anti-blowup guard:
    // Commits static .frequency.value / .Q.value via setValueAtTime(..., 0) on connect()
    // and clamps safely below Nyquist so white-noise shakers/hi-hats never explode.
    var OffCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (OffCtx && OffCtx.prototype && typeof OffCtx.prototype.createBiquadFilter === 'function') {
      var origCreateFilter = OffCtx.prototype.createBiquadFilter;
      OffCtx.prototype.createBiquadFilter = function() {
        var filter = origCreateFilter.apply(this, arguments);
        var sr = this.sampleRate || 48000;
        var maxFreq = Math.min(20000, sr * 0.45);
        var origConnect = filter.connect;
        var committed = false;
        filter.connect = function() {
          if (!committed) {
            committed = true;
            try {
              var fVal = filter.frequency.value;
              if (Number.isFinite(fVal)) {
                filter.frequency.setValueAtTime(Math.max(20, Math.min(maxFreq, fVal)), 0);
              }
              var qVal = filter.Q.value;
              if (Number.isFinite(qVal)) {
                filter.Q.setValueAtTime(Math.max(0.001, Math.min(12, qVal)), 0);
              }
            } catch(e) {}
          }
          return origConnect.apply(this, arguments);
        };
        return filter;
      };
    }
  } catch(e) {}
})();
</script>`;

  if (/<head(\s[^>]*)?>/i.test(htmlText)) {
    return htmlText.replace(/<head(\s[^>]*)?>/i, (m) => `${m}\n${bridgeScript}`);
  }
  return `${bridgeScript}\n${htmlText}`;
}

export interface VirtualFileEntry {
  path: string;
  data: Uint8Array | ArrayBuffer | string;
  mimeType?: string;
}

/**
 * Writes a full scene file bundle into Cache API under /virtual-stage/<sessionId>/.
 * Cleans old virtual sessions to keep Safari iOS storage lean.
 */
export async function mountVirtualStage(
  sessionId: string,
  entries: VirtualFileEntry[]
): Promise<string> {
  const ok = await ensureVirtualStageServiceWorker();
  if (!ok) {
    throw new Error(
      'Service Worker belum aktif di browser ini. Coba muat ulang halaman (Refresh) sekali.'
    );
  }

  const cache = await caches.open(CACHE_NAME);

  // Clean up previous virtual sessions so Safari storage stays small
  const existingKeys = await cache.keys();
  await Promise.all(
    existingKeys.map((req) => {
      const u = new URL(req.url);
      if (
        u.pathname.startsWith('/virtual-stage/') &&
        !u.pathname.startsWith(`/virtual-stage/${sessionId}/`)
      ) {
        return cache.delete(req);
      }
      return Promise.resolve(false);
    })
  );

  const origin = window.location.origin;

  for (const entry of entries) {
    const rel = normalizeRelativePath(entry.path);
    if (!rel) continue;

    const mime = entry.mimeType ?? guessMimeType(rel);
    let body: BodyInit;

    if (rel.toLowerCase() === 'index.html') {
      const htmlStr =
        typeof entry.data === 'string'
          ? entry.data
          : new TextDecoder().decode(
              entry.data instanceof Uint8Array
                ? entry.data
                : new Uint8Array(entry.data)
            );
      body = injectErrorBridge(htmlStr, sessionId);
    } else if (typeof entry.data === 'string') {
      body = entry.data;
    } else if (entry.data instanceof Uint8Array) {
      // Copy into a clean ArrayBuffer slice so Blob/Response never sees a SharedArrayBuffer
      const copy = new Uint8Array(entry.data.byteLength);
      copy.set(entry.data);
      body = copy.buffer;
    } else {
      body = entry.data;
    }

    const url = `${origin}/virtual-stage/${sessionId}/${rel}`;
    const res = new Response(body, {
      status: 200,
      headers: {
        'Content-Type': mime,
        'Cache-Control': 'no-store',
        'Accept-Ranges': 'bytes',
      },
    });
    await cache.put(url, res);
  }

  return `/virtual-stage/${sessionId}/index.html?t=${Date.now()}`;
}
