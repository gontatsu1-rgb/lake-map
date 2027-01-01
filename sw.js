// アプリ本体だけを保存する。地図タイルは app.js が IndexedDB に保存する。
// ファイルを更新したら VERSION を上げること。
const VERSION = 'shell-v17';
const FILES = ['./', './index.html', './style.css', './app.js', './lakes.js', './cov.js', './fine.js', './sea.js', './config.js', './sync.js', './overlay.js', './road.js', './field.js', './flow.js', './weather.js', './vendor/qrcode.js', './manifest.webmanifest',
  './icon-180.png', './icon-192.png', './icon-512.png', './vendor/leaflet.js', './vendor/leaflet.css'];
self.addEventListener('install', e => e.waitUntil(
  caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('shell-') && k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request)));
});
